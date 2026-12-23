'use strict';

// What a person needs to pick a project up again: the next step from its own
// notes, the state of its git folder, and what is still open.

const fs = require('node:fs/promises');
const path = require('node:path');
const { git } = require('./repo');
const { Issues } = require('../main/issues');

const NOTES = ['HANDOFF.md', 'STATUS.md', 'SPEC.md', 'PLAN.md', 'README.md'];
const MAX_NEXT = 600;

// "- **Next:** do this", or the first paragraph under a "Next step" heading.
function nextStep(text) {
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const inline = /^\s*(?:[-*]\s+)?\**next(?: steps?)?\**\s*(?:\([^)]*\))?\**\s*:\**\s*(\S.*)$/i.exec(lines[i]);
    const heading = /^#{1,6}\s+next(?: steps?| up| session)?\b/i.test(lines[i]);
    if (!inline && !heading) continue;
    const out = inline ? [inline[1]] : [];
    for (const line of lines.slice(i + 1)) {
      if (/^#{1,6}\s/.test(line) || (!line.trim() && out.length) || (inline && /^\s*[-*]\s/.test(line))) break;
      if (line.trim()) out.push(line.trim());
    }
    if (out.length) return out.join('\n').slice(0, MAX_NEXT);
  }
  return '';
}

// The next step from the newest hand-over note that names one.
async function readNext(root) {
  for (const label of NOTES.slice(0, 2)) {
    const file = path.join(root, label);
    const text = nextStep(await fs.readFile(file, 'utf8').catch(() => ''));
    if (text) return { text, from: label, updatedAt: Math.round((await fs.stat(file)).mtimeMs) };
  }
  return null;
}

async function projectHome(root, { issues = new Issues({ script: path.join(__dirname, '../../../bin/stuntman_issues.py'), env: process.env }) } = {}) {
  const ask = (...args) => git(['--no-optional-locks', '-C', root, ...args]).catch(() => null);
  const [branch, status, commit, files, open, boards, next] = await Promise.all([
    ask('rev-parse', '--abbrev-ref', 'HEAD'),
    ask('status', '--porcelain'),
    ask('log', '-1', '--format=%ct %s'),
    fs.readdir(root).catch(() => []),
    issues.list().catch(() => []),
    issues.projects().catch(() => []),
    readNext(root),
  ]);
  const notes = NOTES.filter((n) => files.includes(n)).map((label) => ({ label, path: path.join(root, label) }));
  const board = boards.find((p) => path.resolve(String(p.root)) === path.resolve(root))?.key;
  return {
    git: branch === null ? null : {
      branch,
      changes: status ? status.split('\n').length : 0,
      commit: commit ? { ts: parseInt(commit, 10) * 1000, subject: commit.replace(/^\d+ /, '') } : null,
    },
    next,
    notes,
    issues: open.filter((i) => i.project === board && !['done', 'cancelled'].includes(i.status))
      .map(({ id, title, status: state }) => ({ id, title, status: state })),
  };
}

module.exports = { projectHome, nextStep, readNext };
