'use strict';

const fs = require('node:fs');
const { stateDir, openStore } = require('../src/node/store');

const SIMPLE_OPS = new Set(['back', 'forward', 'reload', 'url', 'status', 'console', 'errors', 'grab']);

function usageError(msg) {
  const err = new Error(msg);
  err.code = 'bad_args';
  return err;
}

function parseArgs(argv) {
  const args = Array.isArray(argv) ? argv : [];
  const cmd = args[0];
  if (!cmd) throw usageError('usage: stunt browser <command> [args...]');

  if (cmd === 'open' || cmd === 'goto') {
    if (!args[1]) throw usageError(`usage: stunt browser ${cmd} <url>`);
    return { payload: { op: 'open', url: args[1] } };
  }
  if (SIMPLE_OPS.has(cmd)) {
    return { payload: { op: cmd } };
  }
  if (cmd === 'snapshot') {
    return { payload: args[1] !== undefined ? { op: 'snapshot', selector: args[1] } : { op: 'snapshot' } };
  }
  if (cmd === 'click') {
    if (!args[1]) throw usageError('usage: stunt browser click <selector>');
    return { payload: { op: 'click', selector: args[1] } };
  }
  if (cmd === 'fill') {
    if (!args[1] || args[2] === undefined) throw usageError('usage: stunt browser fill <selector> <value>');
    return { payload: { op: 'fill', selector: args[1], value: args[2] } };
  }
  if (cmd === 'press') {
    if (!args[1]) throw usageError('usage: stunt browser press <key>');
    return { payload: { op: 'press', key: args[1] } };
  }
  if (cmd === 'screenshot') {
    if (!args[1]) throw usageError('usage: stunt browser screenshot <outPath>');
    return { payload: { op: 'screenshot' }, outPath: args[1] };
  }
  if (cmd === 'shot') {
    return { payload: args[1] !== undefined ? { op: 'shot', label: args[1] } : { op: 'shot' } };
  }
  if (cmd === 'record') {
    const sub = args[1];
    if (sub === 'start') {
      return { payload: args[2] !== undefined ? { op: 'record-start', label: args[2] } : { op: 'record-start' } };
    }
    if (sub === 'stop') {
      return { payload: { op: 'record-stop' } };
    }
    throw usageError('usage: stunt browser record <start [label]|stop>');
  }
  throw usageError(`unknown browser subcommand: ${cmd}`);
}

async function runCli(
  argv = process.argv.slice(2),
  io = { stdout: process.stdout, stderr: process.stderr, env: process.env, fetchFn: global.fetch }
) {
  const stdout = io.stdout || process.stdout;
  const stderr = io.stderr || process.stderr;
  const env = io.env || process.env;
  const fetchFn = io.fetchFn || global.fetch;

  const fail = (msg) => {
    stderr.write(`${msg}\n`);
    process.exitCode = 1;
    return null;
  };

  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    return fail(err && err.message ? err.message : String(err));
  }

  const store = openStore(stateDir({ env }));
  const nodeInfo = store.read('node.json', null);
  const token = store.readText('local.token', '');
  if (!nodeInfo || !nodeInfo.port || !token) {
    return fail('callsheet is not running');
  }

  let res;
  try {
    res = await fetchFn(`http://127.0.0.1:${nodeInfo.port}/v1/browser/command`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(parsed.payload),
    });
  } catch {
    return fail('callsheet node unreachable');
  }

  const data = res && typeof res.json === 'function' ? await res.json().catch(() => null) : null;
  if (!res || !res.ok) {
    const code = (data && data.error) || `http_${res ? res.status : 500}`;
    return fail(code);
  }

  if (parsed.outPath) {
    const b64 = data && typeof data.pngBase64 === 'string' ? data.pngBase64 : '';
    if (!b64) return fail('missing pngBase64 in response');
    fs.writeFileSync(parsed.outPath, Buffer.from(b64, 'base64'));
    stdout.write(`saved ${parsed.outPath}\n`);
    return data;
  }

  stdout.write(`${JSON.stringify(data)}\n`);
  return data;
}

if (require.main === module) {
  runCli().catch((err) => {
    process.stderr.write(`${err && err.message ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, runCli };
