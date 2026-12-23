'use strict';

const path = require('node:path');
const diffMod = require('../diff');
const mdMod = require('../markdown');
const { buildResumeArgv } = require('../search');

function makeError(status, code, message) {
  const err = new Error(message || code);
  err.status = status;
  err.code = code;
  return err;
}

async function maybeForward(req) {
  if (req.ctx && req.ctx.peers && typeof req.ctx.peers.forwardIfRemote === 'function') {
    const fwd = await req.ctx.peers.forwardIfRemote(req);
    if (fwd) return fwd;
  }
  return null;
}

function findProject(projects, ref) {
  if (!projects || !ref) return null;
  const list = projects.list();
  return list.find((p) => p.key === ref || p.root === ref) || null;
}

async function resolveDiffCwd(ctx, query) {
  if (query && query.session && ctx.registry) {
    const sessions = await ctx.registry.list();
    const match = sessions.find((s) => s.id === query.session);
    if (match && match.cwd) return match.cwd;
  }
  if (query && query.project && ctx.projects) {
    const proj = findProject(ctx.projects, query.project);
    if (proj && proj.root) return proj.root;
  }
  return '';
}

function clampLimit(raw, fallback = 30) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.max(1, Math.min(200, Math.trunc(n))) : fallback;
}

const routes = [
  {
    method: 'GET',
    path: '/v1/diff',
    role: 'device',
    async handler(req) {
      const fwd = await maybeForward(req);
      if (fwd) return fwd;
      const cwd = await resolveDiffCwd(req.ctx, req.query);
      if (!cwd) throw makeError(404, 'not_found', 'Session or project not found');
      const getDiff = (req.ctx.diff && req.ctx.diff.getDiff) || diffMod.getDiff;
      const json = await getDiff({ cwd, source: (req.query && req.query.source) || 'unstaged' });
      return { status: 200, json };
    },
  },
  {
    method: 'GET',
    path: '/v1/docs',
    role: 'device',
    async handler(req) {
      const fwd = await maybeForward(req);
      if (fwd) return fwd;
      const md = req.ctx.markdown || mdMod;
      const projectList = req.ctx.projects ? req.ctx.projects.list() : [];
      const query = req.query || {};
      // A session can run in a folder nobody registered. Only a repository
      // counts: an agent started in the home folder must not open all of it.
      let sessionCwd = query.session ? await resolveDiffCwd(req.ctx, { session: query.session }) : '';
      if (!req.ctx.repo?.get(sessionCwd)) sessionCwd = '';
      const projectRoots = projectList.map((p) => p.root).concat(sessionCwd).filter(Boolean);
      const vaultDir = (req.ctx.config && req.ctx.config.vaultDir) || '';
      const allowedRoots = vaultDir ? [...projectRoots, vaultDir] : projectRoots;

      if (query.file) {
        let targetPath = query.file;
        if (query.project) {
          const proj = projectList.find((p) => p.key === query.project || p.root === query.project);
          const base = proj ? proj.root : (query.project === 'vault' && vaultDir ? vaultDir : '');
          if (!base) throw makeError(404, 'not_found', 'Project not found');
          targetPath = path.isAbsolute(query.file) ? query.file : path.resolve(base, query.file);
        }
        return { status: 200, json: md.readDoc({ allowedRoots, targetPath }) };
      }

      let roots = sessionCwd ? [sessionCwd] : projectRoots;
      if (query.project) {
        const proj = projectList.find((p) => p.key === query.project || p.root === query.project);
        if (!proj) throw makeError(404, 'not_found', 'Project not found');
        roots = [proj.root];
      }
      const docs = md.listDocs({ roots, vaultDir });
      return { status: 200, json: { node: req.ctx.node, docs } };
    },
  },
  {
    method: 'GET',
    path: '/v1/ports',
    role: 'device',
    async handler(req) {
      const { ctx, query } = req;
      const ports = ctx.ports ? await ctx.ports.listAll() : [];
      const payload = {
        node: ctx.node,
        ports,
        nodes: [{ name: ctx.node, ok: true, stale: false }],
      };
      if (query && query.scope === 'all' && ctx.peers) {
        return { status: 200, json: await ctx.peers.aggregate('ports', payload) };
      }
      return { status: 200, json: payload };
    },
  },
  {
    method: 'GET',
    path: '/v1/telemetry',
    role: 'device',
    async handler(req) {
      const { ctx, query } = req;
      const snap = ctx.telemetry
        ? await ctx.telemetry.snapshot()
        : { ledger: {}, quotasText: '', onBattery: false, updatedAt: Date.now() };
      const payload = {
        node: ctx.node,
        telemetry: { [ctx.node]: snap },
        nodes: [{ name: ctx.node, ok: true, stale: false }],
      };
      if (query && query.scope === 'all' && ctx.peers) {
        return { status: 200, json: await ctx.peers.aggregate('telemetry', payload) };
      }
      return { status: 200, json: payload };
    },
  },
  {
    method: 'GET',
    path: '/v1/search',
    role: 'device',
    async handler(req) {
      const { ctx, query } = req;
      const q = String((query && query.q) || '');
      const limit = clampLimit(query && query.limit, 30);
      const result = ctx.search ? await ctx.search.query(q, { limit }) : { items: [] };
      const payload = {
        node: ctx.node,
        items: Array.isArray(result && result.items) ? result.items.map((item) => ({ ...item, node: ctx.node })) : [],
        nodes: [{ name: ctx.node, ok: true, stale: false }],
      };
      if (query && query.scope === 'all' && ctx.peers) {
        return { status: 200, json: await ctx.peers.aggregate('search', payload, { q }) };
      }
      return { status: 200, json: payload };
    },
  },
  {
    method: 'POST',
    path: '/v1/sessions/resume',
    role: 'local',
    loopbackOnly: true,
    async handler(req) {
      const fwd = await maybeForward(req);
      if (fwd) return fwd;
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const fork = Boolean(body.fork);
      const argv = buildResumeArgv({ vendor: body.vendor, sessionId: body.sessionId, fork });
      const cwd = typeof body.cwd === 'string' ? body.cwd : '';
      const hc = req.ctx && req.ctx.adapters && req.ctx.adapters.hc;

      if (hc && typeof hc.resumeSession === 'function') {
        const res = await hc.resumeSession({ vendor: body.vendor, sessionId: body.sessionId, cwd, fork, argv });
        return {
          status: 200,
          json: { ok: true, argv, cwd, launched: true, ...(res && res.id ? { id: `${req.ctx.node}~hc~${res.id}` } : {}) },
        };
      }
      if (hc && typeof hc.run === 'function') {
        const res = await hc.run({ cwd, argv });
        return {
          status: 200,
          json: { ok: true, argv, cwd, launched: true, ...(res && res.address ? { id: `${req.ctx.node}~hc~${res.address}` } : {}) },
        };
      }
      return { status: 200, json: { ok: true, argv, cwd, launched: false } };
    },
  },
];

module.exports = { routes };
