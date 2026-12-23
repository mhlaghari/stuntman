'use strict';

const childProcess = require('node:child_process');
const { EventEmitter } = require('node:events');
const { makeError, checkAdapter } = require('../adapter-contract');

const PANE_ID_RE = /^%[0-9]{1,10}$/;

function validatePaneId(paneId) {
  if (typeof paneId !== 'string' || !PANE_ID_RE.test(paneId)) {
    throw makeError('bad_id', 'invalid tmux pane id', 400);
  }
}

function sanitizeText(text) {
  return String(text == null ? '' : text)
    .replace(/[\r\n]+/g, ' ')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim();
}

function runTmux(execFileFn, args, env) {
  return new Promise((resolve, reject) => {
    try {
      execFileFn(
        'tmux',
        args,
        { timeout: 3000, windowsHide: true, env },
        (err, stdout) => {
          if (err) {
            return reject(
              makeError('carrier_failed', err.message || 'tmux failed', 502)
            );
          }
          resolve(String(stdout == null ? '' : stdout));
        }
      );
    } catch (err) {
      reject(makeError('carrier_failed', err.message || 'tmux failed', 502));
    }
  });
}

function create({
  env = process.env,
  platform = process.platform,
  execFileFn = childProcess.execFile,
  now = Date.now,
} = {}) {
  const adapter = new EventEmitter();
  adapter.name = 'tmux';
  adapter.carrierOnly = true;
  adapter.caps = {
    list: false,
    read: true,
    send: true,
    approve: false,
    start: false,
  };

  adapter.start = async function start() {};
  adapter.stop = async function stop() {};
  adapter.list = async function list() {
    return [];
  };

  adapter.read = async function read(paneId, { limit = 80 } = {}) {
    if (platform === 'win32') {
      throw makeError('unsupported', 'tmux unsupported on Windows', 409);
    }
    validatePaneId(paneId);
    const lines = Number.isInteger(limit) && limit > 0 ? limit : 80;
    const stdout = await runTmux(
      execFileFn,
      ['capture-pane', '-p', '-t', paneId, '-S', `-${lines}`],
      env
    );
    return {
      messages: [{ role: 'screen', text: stdout, ts: now() }],
      complete: true,
    };
  };

  adapter.send = async function send(paneId, text) {
    if (platform === 'win32') {
      throw makeError('unsupported', 'tmux unsupported on Windows', 409);
    }
    validatePaneId(paneId);
    const cleanText = sanitizeText(text);
    await runTmux(
      execFileFn,
      ['send-keys', '-t', paneId, '-l', '--', cleanText],
      env
    );
    await runTmux(execFileFn, ['send-keys', '-t', paneId, 'Enter'], env);
    return { ok: true };
  };

  adapter.approve = async () => {
    throw makeError('unsupported', 'tmux does not support approve', 409);
  };
  adapter.startSession = async () => {
    throw makeError('unsupported', 'tmux does not support startSession', 409);
  };

  return checkAdapter(adapter);
}

module.exports = { create };
