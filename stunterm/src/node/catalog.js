'use strict';

// Remembers every project an agent worked in: what it is, what was asked last
// and how that ended. The card is saved with the project, because the agents
// delete old conversations.

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { readTranscript, readTail, parseTranscript, parseCodex, parsePi } = require('./transcript');
const { readNext } = require('./project-home');

const DAY = 24 * 3600 * 1000;
const FRESH_MS = 60 * 1000;
const TRIES = 3; // the newest conversation can be empty
const ABOUT_FILES = ['README.md', 'SPEC.md', 'PLAN.md', 'NOTES.md', 'AGENTS.md', 'CLAUDE.md'];
// Folders of tools and headless workers, not of a person's projects.
const WORK_RE = /^(\/private)?\/(tmp|var)\/|[\\/](Temp|Library|AppData)[\\/]|[\\/]\.[^\\/]+([\\/]|$)/i;

const plain = (text, max) => {
  const flat = String(text || '').replace(/```[\s\S]*?(```|$)/g, ' ').replace(/^\s*\|.*$/gm, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s*(#{1,6}|[-*>]|\d+\.)\s+/gm, '').replace(/[*`]/g, '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).replace(/\s+\S*$/, '')}…` : flat;
};

// The first paragraph of prose, without headings, badges, tables or front matter.
function firstParagraph(text) {
  for (const block of String(text).replace(/^---\n[\s\S]*?\n---\n/, '').replace(/<!--[\s\S]*?-->|<([\w-]+)>[\s\S]*?<\/\1>/g, '').replace(/```[\s\S]*?```/g, '').split(/\n\s*\n/)) {
    const prose = block.split('\n').filter((l) => !/^\s*(#|[|<]|!\[|\[!|[-*]\s|\d+\.\s|---)/.test(l)).map((l) => l.replace(/^\s*>\s?/, '')).join(' ').trim();
    if (prose.split(/\s+/).length >= 5 && !/ \| /.test(prose) && !/^(run|read|keep|use|see|open|install|this file provides guidance|behavioral guidelines)\b/i.test(prose)) return prose;
  }
  return '';
}

async function describe(root, notesDir) {
  if (notesDir) {
    const note = await fs.readFile(path.join(notesDir, `${path.basename(root)}.md`), 'utf8').catch(() => '');
    const line = /^description:\s*(["']?)(.+)\1\s*$/m.exec(note)?.[2];
    if (line) return plain(line, 260);
  }
  for (const name of ABOUT_FILES) {
    const about = firstParagraph(await readTail(path.join(root, name), 16 * 1024, 0).catch(() => ''));
    if (about) return plain(about, 260);
  }
  return '';
}

function createCatalog({ projects, home = os.homedir(), since = Date.now() - 30 * DAY, notesDir = '', now = Date.now } = {}) {
  const heads = new Map(); // conversation file -> its folder
  const cards = new Map(); // folder -> { stamp, last }
  let running = null;
  let done = 0;

  async function folderOf(file, re) {
    if (!heads.has(file)) heads.set(file, JSON.parse(`"${re.exec(await readTail(file, 256 * 1024, 0).catch(() => ''))?.[1] || ''}"`));
    return heads.get(file);
  }

  // The newest conversations of each folder below an agent's session directory.
  async function newestPerFolder(base, vendor) {
    const dirs = (await fs.readdir(base).catch(() => [])).filter((d) => !/^-+(private-)?(tmp|var)-|-Library-|--(claude|codex)/.test(d));
    return (await Promise.all(dirs.map(async (dir) => {
      const files = [];
      for (const name of (await fs.readdir(path.join(base, dir)).catch(() => [])).filter((f) => f.endsWith('.jsonl'))) {
        const file = path.join(base, dir, name);
        const at = (await fs.stat(file).catch(() => null))?.mtimeMs || 0;
        if (at >= since) files.push({ file, at, vendor });
      }
      return Promise.all(files.sort((a, b) => b.at - a.at).slice(0, TRIES)
        .map(async (f) => ({ ...f, cwd: await folderOf(f.file, /"cwd":"((?:[^"\\]|\\.)+)"/) })));
    }))).flat();
  }

  async function codexThreads() {
    let db;
    try {
      const dir = path.join(home, '.codex');
      const latest = (await fs.readdir(dir)).filter((f) => /^state_\d+\.sqlite$/.test(f))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).pop();
      const { DatabaseSync } = require('node:sqlite');
      db = new DatabaseSync(path.join(dir, latest), { readOnly: true });
      return db.prepare(`SELECT cwd, rollout_path AS file, max(recency_at_ms) AS at, source NOT IN ('cli', 'vscode') AS worker
        FROM threads WHERE recency_at_ms >= ? GROUP BY cwd, worker`).all(since).map((t) => ({ ...t, vendor: 'codex' }));
    } catch { return []; } finally { db?.close(); }
  }

  async function lastTurn(talk) {
    const parse = { claude: parseTranscript, codex: parseCodex, llh: parsePi }[talk.vendor];
    const { messages } = await readTranscript(talk.file, { limit: 60, parse }).catch(() => ({ messages: [] }));
    const said = (role) => messages.findLast((m) => m.role === role && m.text.trim())?.text;
    return { vendor: talk.vendor, at: Math.round(talk.at), asked: talk.worker ? '' : plain(said('user'), 200), answer: plain(said('assistant'), 320) };
  }

  async function scan() {
    const talks = (await Promise.all([
      newestPerFolder(path.join(home, '.claude', 'projects'), 'claude'),
      newestPerFolder(path.join(home, '.pi', 'agent', 'sessions'), 'llh'),
      codexThreads(),
    ])).flat().filter((t) => t.cwd && !WORK_RE.test(t.cwd));

    const byRoot = new Map();
    for (const talk of talks) {
      let project;
      try { project = projects.ensure(talk.cwd); } catch { continue; } // the folder is gone, or is the home folder
      if (!byRoot.has(project.root)) byRoot.set(project.root, []);
      byRoot.get(project.root).push(talk);
    }
    const saved = projects.list();
    await Promise.all(saved.map(async (project) => {
      const own = (byRoot.get(project.root) || []).sort((a, b) => b.at - a.at);
      // Prefer what a person said over what one agent told another.
      own.sort((a, b) => Number(a.worker || 0) - Number(b.worker || 0));
      const [about, next] = await Promise.all([describe(project.root, notesDir), readNext(project.root)]);
      const stamp = own.map((t) => `${t.file}:${t.at}`).join();
      if (own.length && cards.get(project.root)?.stamp !== stamp) {
        let last = null;
        for (const talk of own.slice(0, TRIES)) if ((last = await lastTurn(talk)).answer) break;
        cards.set(project.root, { stamp, last });
      }
      const last = cards.get(project.root)?.last || project.card?.last || null;
      // A folder that only holds other projects is not one itself.
      const holds = saved.some((p) => p.root.startsWith(project.root + path.sep)) && !(await fs.stat(path.join(project.root, '.git')).catch(() => null));
      projects.setCard(project.key, {
        about: about || project.card?.about || '', last, next: next ? plain(next.text, 260) : '',
        at: Math.max(0, project.card?.at || 0, ...own.map((t) => t.at)), ...(holds ? { holds } : {}),
      });
    }));
    done = now();
  }

  function refresh() {
    if (now() - done < FRESH_MS) return Promise.resolve();
    running ||= scan().finally(() => { running = null; });
    return running;
  }

  return { refresh };
}

module.exports = { createCatalog, firstParagraph };
