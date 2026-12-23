'use strict';

const { watch } = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;
const TAIL_BYTES = 768 * 1024;
const MAX_TAIL_BYTES = 6 * 1024 * 1024;
const MAX_TEXT = 20000;
const MAX_TOOLS = 400;
const MAX_WATCHED = 3;

// Claude Code stores each session in <home>/.claude/projects/<folder slug>/<id>.jsonl.
// A session can move folders, so fall back to looking through every project.
async function findTranscript(home, sessionId, cwd = '') {
  if (!ID_RE.test(String(sessionId))) return null;
  const base = path.join(home, '.claude', 'projects');
  const isFile = async (dir) => {
    const file = path.join(base, dir, sessionId + '.jsonl');
    try { return (await fs.stat(file)).isFile() ? file : null; } catch { return null; }
  };
  const direct = cwd && await isFile(cwd.replace(/[^A-Za-z0-9]/g, '-'));
  if (direct) return direct;
  const dirs = await fs.readdir(base).catch(() => []);
  return (await Promise.all(dirs.map(isFile))).find(Boolean) || null;
}

function plainText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.filter((b) => b && b.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n\n');
}

// Harness records share the user role. Show only what the person typed.
function userText(content) {
  const raw = plainText(content);
  const command = /<command-name>([^<]+)<\/command-name>/.exec(raw);
  if (command) return (command[1] + ' ' + (/<command-args>([^<]*)<\/command-args>/.exec(raw)?.[1] || '')).trim();
  if (/^\s*<(local-command|task-notification)/.test(raw)) return '';
  return raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '').trim();
}

function toolSummary(input) {
  if (!input || typeof input !== 'object') return '';
  const value = ['description', 'file_path', 'command', 'pattern', 'query', 'url', 'skill', 'prompt', 'path', 'cmd']
    .map((k) => (Array.isArray(input[k]) ? input[k].join(' ') : input[k])).find((v) => typeof v === 'string' && v.trim());
  return (value || '').replace(/\s+/g, ' ').trim().slice(0, 200);
}

function parseTranscript(text, limit = 50) {
  const messages = [];
  const tools = new Map();
  for (const line of text.split('\n')) {
    if (!line.includes('"message"')) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (!rec?.message || rec.isSidechain || rec.isMeta || rec.isCompactSummary) continue;
    const ts = Date.parse(rec.timestamp) || 0;
    const { content } = rec.message;
    if (rec.type === 'user') {
      for (const block of Array.isArray(content) ? content : []) {
        const tool = block?.type === 'tool_result' && tools.get(block.tool_use_id);
        if (tool) tool.status = block.is_error ? 'error' : 'ok';
      }
      const typed = userText(content);
      if (typed) messages.push({ role: 'user', text: typed.slice(0, MAX_TEXT), ts });
    } else if (rec.type === 'assistant') {
      for (const block of Array.isArray(content) ? content : [{ type: 'text', text: content }]) {
        if (block?.type === 'text' && String(block.text || '').trim()) {
          messages.push({ role: 'assistant', text: String(block.text).slice(0, MAX_TEXT), ts });
        } else if (block?.type === 'tool_use') {
          const tool = { role: 'tool', tool: String(block.name || 'tool').slice(0, 80), text: toolSummary(block.input), status: 'running', ts };
          tools.set(block.id, tool);
          messages.push(tool);
        }
      }
    }
  }
  return lastOf(messages, limit);
}

function* records(text) {
  for (const line of text.split('\n')) {
    let rec = null;
    try { rec = JSON.parse(line); } catch { continue; }
    if (rec && typeof rec === 'object') yield rec;
  }
}

const joinText = (content) => (typeof content === 'string' ? content : (Array.isArray(content) ? content : [])
  .map((b) => (typeof b?.text === 'string' && /^(input_|output_)?text$/.test(b.type) ? b.text : '')).filter(Boolean).join('\n\n')).trim();

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

// Codex adds project instructions and context blocks as if the person typed them.
const CODEX_CONTEXT = /^\s*(# AGENTS\.md instructions|<[a-z_-]+>)/i;

function parseCodex(text, limit = 50) {
  const messages = [];
  const tools = new Map();
  for (const rec of records(text)) {
    const p = rec.payload;
    if (rec.type !== 'response_item' || !p) continue;
    const ts = Date.parse(rec.timestamp) || 0;
    if (p.type === 'message' && (p.role === 'user' || p.role === 'assistant')) {
      const said = joinText(p.role === 'user' && Array.isArray(p.content) ? p.content.filter((b) => !CODEX_CONTEXT.test(b?.text || '')) : p.content);
      if (said) messages.push({ role: p.role, text: said.slice(0, MAX_TEXT), ts });
    } else if (p.type === 'function_call' || p.type === 'custom_tool_call') {
      const input = p.type === 'function_call' ? parseJson(p.arguments) : { command: p.input };
      const tool = { role: 'tool', tool: String(p.name || 'tool').slice(0, 80), text: toolSummary(input), status: 'running', ts };
      tools.set(p.call_id, tool);
      messages.push(tool);
    } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
      const tool = tools.get(p.call_id);
      if (tool) tool.status = 'ok';
    }
  }
  return lastOf(messages, limit);
}

// Whether the last turn in a Codex file is still open, and when it changed.
function codexTurn(text) {
  let turn = {};
  for (const line of text.split('\n')) {
    if (!/"type":\s*"(task_started|task_complete|turn_aborted)"/.test(line.slice(0, 400))) continue;
    const rec = parseJson(line);
    if (rec?.type === 'event_msg') turn = { state: rec.payload.type === 'task_started' ? 'working' : 'idle', ts: Date.parse(rec.timestamp) || 0 };
  }
  return turn;
}

function parsePi(text, limit = 50) {
  const messages = [];
  const tools = new Map();
  for (const rec of records(text)) {
    const m = rec.type === 'message' && rec.message;
    if (!m) continue;
    const ts = Number(m.timestamp) || Date.parse(rec.timestamp) || 0;
    if (m.role === 'toolResult') {
      const tool = tools.get(m.toolCallId);
      if (tool) tool.status = m.isError ? 'error' : 'ok';
    } else if (m.role === 'user') {
      const said = joinText(m.content);
      if (said) messages.push({ role: 'user', text: said.slice(0, MAX_TEXT), ts });
    } else if (m.role === 'assistant') {
      if (m.errorMessage) messages.push({ role: 'assistant', text: `Error: ${m.errorMessage}`.slice(0, MAX_TEXT), ts });
      for (const block of Array.isArray(m.content) ? m.content : []) {
        if (block?.type === 'text' && String(block.text || '').trim()) messages.push({ role: 'assistant', text: block.text.slice(0, MAX_TEXT), ts });
        else if (block?.type === 'toolCall') {
          const tool = { role: 'tool', tool: String(block.name || 'tool').slice(0, 80), text: toolSummary(block.arguments), status: 'running', ts };
          tools.set(block.id, tool);
          messages.push(tool);
        }
      }
    }
  }
  return lastOf(messages, limit);
}

function piInfo(text, head = '') {
  const out = {};
  for (const rec of records(head)) {
    if (rec.type === 'session_info' && rec.name) out.title ||= String(rec.name);
    if (rec.type === 'message' && rec.message?.role === 'user') out.first ||= joinText(rec.message.content).split('\n')[0];
  }
  for (const rec of records(text)) {
    if (rec.type === 'session_info' && rec.name) out.title = String(rec.name);
    if (rec.type !== 'message' || !['user', 'assistant', 'toolResult'].includes(rec.message?.role)) continue;
    const m = rec.message;
    const calling = Array.isArray(m.content) && m.content.some((b) => b?.type === 'toolCall');
    out.state = m.role === 'assistant' && !calling ? 'idle' : 'working';
    out.ts = Number(m.timestamp) || Date.parse(rec.timestamp) || 0;
  }
  return { state: out.state, ts: out.ts, title: out.title || out.first };
}

function parseAgy(text, limit = 50) {
  const messages = [];
  for (const rec of records(text)) {
    const ts = Date.parse(rec.created_at) || 0;
    const said = typeof rec.content === 'string' ? rec.content : '';
    if (rec.type === 'USER_INPUT') {
      const typed = (/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/.exec(said)?.[1] ?? said).trim();
      if (typed) messages.push({ role: 'user', text: typed.slice(0, MAX_TEXT), ts });
    } else if (rec.type === 'PLANNER_RESPONSE') {
      if (said.trim()) messages.push({ role: 'assistant', text: said.trim().slice(0, MAX_TEXT), ts });
      for (const call of Array.isArray(rec.tool_calls) ? rec.tool_calls : []) {
        const input = call.args || call.arguments || call.input;
        messages.push({ role: 'tool', tool: String(call.name || 'tool').slice(0, 80), text: toolSummary(typeof input === 'string' ? parseJson(input) : input), status: 'ok', ts });
      }
    }
  }
  return lastOf(messages, limit);
}

// The limit counts what people said. Tool calls come along with the replies.
function lastOf(messages, limit) {
  let left = limit;
  let toolsLeft = MAX_TOOLS;
  let from = messages.length;
  while (from > 0) {
    if (messages[from - 1].role === 'tool') { if (--toolsLeft < 0) break; }
    else if (--left < 0) break;
    from--;
  }
  return { messages: messages.slice(from), complete: from === 0 };
}

// Long sessions reach hundreds of megabytes. Read back from the end and only
// widen the window when it holds too little of the conversation.
async function readTranscript(file, { limit = 50, parse = parseTranscript } = {}) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    for (let bytes = TAIL_BYTES; ; bytes *= 8) {
      const length = Math.min(size, bytes, MAX_TAIL_BYTES);
      const buf = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buf, 0, length, size - length);
      const text = buf.toString('utf8', 0, bytesRead);
      const whole = length === size;
      const result = parse(whole ? text : text.slice(text.indexOf('\n') + 1), limit);
      if (whole || length === MAX_TAIL_BYTES || !result.complete) return { ...result, complete: whole && result.complete };
    }
  } finally { await handle.close(); }
}

async function readTail(file, bytes, from) {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const length = Math.min(size, bytes);
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, from ?? size - length);
    return buf.toString('utf8', 0, bytesRead);
  } finally { await handle.close(); }
}

// Watches the conversations opened last, so an open one updates as it grows.
function createFollower(grew) {
  const watchers = new Map();
  function follow(id, file) {
    const existing = watchers.get(id);
    watchers.delete(id);
    if (existing) return watchers.set(id, existing);
    let timer = null;
    try {
      const w = watch(file, () => {
        if (timer) return;
        timer = setTimeout(() => { timer = null; grew(id); }, 300);
        timer.unref();
      });
      w.on('error', () => { w.close(); watchers.delete(id); });
      w.unref?.();
      watchers.set(id, w);
    } catch { /* the regular refresh still picks up changes */ }
    if (watchers.size > MAX_WATCHED) {
      const [oldest, w] = watchers.entries().next().value;
      w.close();
      watchers.delete(oldest);
    }
  }
  return { follow, stop() { for (const w of watchers.values()) w.close(); watchers.clear(); } };
}

module.exports = {
  findTranscript, readTranscript, readTail, parseTranscript, parseCodex, parsePi, parseAgy, codexTurn, piInfo, createFollower,
};
