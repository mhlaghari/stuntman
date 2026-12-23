'use strict';

const { execFile } = require('node:child_process');

const ID_RE = /^[A-Za-z0-9]{1,9}-\d{1,7}$/;
const STATUSES = ['backlog', 'todo', 'in_progress', 'in_review', 'done', 'cancelled'];
const ADD_STATUSES = ['backlog', 'todo'];
const PRIORITIES = ['none', 'urgent', 'high', 'medium', 'low'];
const ASSIGNEE_RE = /^[A-Za-z0-9_.:-]+$/;

function pythonCommand(env, platform) {
  const given = env || {};
  if (given.STUNTERM_PYTHON) return given.STUNTERM_PYTHON;
  return (platform || process.platform) === 'win32' ? 'python' : 'python3';
}

function checkId(id) {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    throw new Error(`bad issue id ${JSON.stringify(id)}`);
  }
}

function checkStatus(status, allowed) {
  if (!allowed.includes(status)) {
    throw new Error(`bad status ${JSON.stringify(status)}`);
  }
}

function checkPriority(priority) {
  if (!PRIORITIES.includes(priority)) {
    throw new Error(`bad priority ${JSON.stringify(priority)}`);
  }
}

function checkAssignee(assignee) {
  if (typeof assignee !== 'string' || (assignee !== '' && !ASSIGNEE_RE.test(assignee))) {
    throw new Error(`bad assignee ${JSON.stringify(assignee)}`);
  }
}

function checkTitle(title) {
  if (typeof title !== 'string' || !title.trim()) {
    throw new Error('bad title');
  }
}

class Issues {
  constructor({ python, script, env } = {}) {
    this.env = env || {};
    this.python = python || pythonCommand(this.env);
    this.script = script;
  }

  _run(args, opts = {}) {
    const options = {
      env: Object.assign({}, this.env, {
        STUNTERM_ACTOR: 'owner',
        PYTHONIOENCODING: 'utf-8',
        PYTHONDONTWRITEBYTECODE: '1',
      }),
      cwd: opts.cwd,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15000,
      windowsHide: true,
    };
    return new Promise((resolve, reject) => {
      execFile(this.python, [this.script].concat(args), options, (error, stdout, stderr) => {
        if (error) {
          const lines = String(stderr || '')
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
          reject(new Error(lines.length ? lines[lines.length - 1] : error.message));
          return;
        }
        resolve(stdout);
      });
    });
  }

  async _json(args, opts) {
    return JSON.parse(await this._run(args, opts));
  }

  list() {
    return this._json(['list', '--all', '--json']);
  }

  projects() {
    return this._json(['projects', '--json']);
  }

  async show(id) {
    checkId(id);
    return this._json(['show', id, '--json']);
  }

  async add({ title, project, folder, priority, description, assignee, status } = {}) {
    checkTitle(title);
    if (priority !== undefined) checkPriority(priority);
    if (status !== undefined) checkStatus(status, ADD_STATUSES);
    if (assignee !== undefined) checkAssignee(assignee);
    const args = ['add', '--json'];
    if (project) args.push('-p', project);
    if (description) args.push('-d' + description);
    if (priority) args.push('--priority', priority);
    if (assignee) args.push('--assign', assignee);
    if (status) args.push('--status', status);
    args.push('--', title);
    return this._json(args, folder ? { cwd: folder } : {});
  }

  async move(id, status) {
    checkId(id);
    checkStatus(status, STATUSES);
    return this._run(['move', id, status]);
  }

  async edit(id, fields = {}) {
    checkId(id);
    const { title, description, priority, assignee } = fields;
    if (title !== undefined) checkTitle(title);
    if (priority !== undefined) checkPriority(priority);
    if (assignee !== undefined) checkAssignee(assignee);
    let out;
    const args = ['edit', id];
    if (title !== undefined) args.push('--title=' + title);
    if (description !== undefined) args.push('-d' + description);
    if (priority !== undefined) args.push('--priority', priority);
    if (args.length > 2) out = await this._run(args);
    if (assignee !== undefined) {
      out = await this._run(['assign', id, assignee || 'none']);
    }
    return out;
  }

  async comment(id, text) {
    checkId(id);
    if (typeof text !== 'string') {
      throw new Error('bad comment text');
    }
    return this._run(['comment', id, '--message=' + text]);
  }

  async remove(id) {
    checkId(id);
    return this._run(['delete', id]);
  }
}

module.exports = { Issues, pythonCommand };