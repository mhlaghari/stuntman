'use strict';

const { projectHome } = require('../project-home');

function notFoundError() {
  const err = new Error('not_found');
  err.status = 404;
  err.code = 'not_found';
  return err;
}

const routes = [
  {
    method: 'GET',
    path: '/v1/projects',
    role: 'device',
    async handler(req) {
      const { ctx, query } = req;
      if (query?.fresh) await ctx.catalog?.refresh();
      const payload = {
        node: ctx.node,
        projects: ctx.projects.list(),
        nodes: [{ name: ctx.node, ok: true, stale: false }],
      };
      if (query && query.scope === 'all' && ctx.peers) {
        return { status: 200, json: await ctx.peers.aggregate('projects', payload) };
      }
      return { status: 200, json: payload };
    },
  },
  {
    method: 'GET',
    path: '/v1/projects/:key/home',
    role: 'device',
    async handler(req) {
      const { ctx, params } = req;
      const fwd = await ctx.peers?.forwardIfRemote(req);
      if (fwd) return fwd;
      const project = ctx.projects.list().find((p) => p.key === params.key);
      if (!project) throw notFoundError();
      const [home, history, live] = await Promise.all([
        projectHome(project.root),
        ctx.search ? ctx.search.query('', { limit: 200 }) : { items: [] },
        ctx.registry.list(),
      ]);
      const running = new Set(live.map((s) => s.id.split('~').slice(2).join('~')));
      const inside = (cwd) => cwd === project.root || /^[\\/]/.test(String(cwd || '').startsWith(project.root) ? cwd.slice(project.root.length) : '');
      const recent = history.items.filter((it) => it.sessionId && it.title !== it.sessionId && inside(it.cwd) && !running.has(it.sessionId)).slice(0, 8)
        .map(({ sessionId, vendor, title, cwd, updatedAt }) => ({ sessionId, vendor, title, cwd, updatedAt }));
      return { status: 200, json: { project, ...home, recent } };
    },
  },
  {
    method: 'POST',
    path: '/v1/projects/:key/pin',
    role: 'device',
    async handler(req) {
      const { ctx, body, params } = req;
      const fwd = await ctx.peers?.forwardIfRemote(req);
      if (fwd) return fwd;
      const project = ctx.projects.pin(params.key, body?.pinned === true);
      if (!project) throw notFoundError();
      return { status: 200, json: project };
    },
  },
  {
    method: 'POST',
    path: '/v1/projects',
    role: 'local',
    loopbackOnly: true,
    async handler(req) {
      const { ctx, body } = req;
      if (ctx.peers && typeof ctx.peers.forwardIfRemote === 'function') {
        const fwd = await ctx.peers.forwardIfRemote(req);
        if (fwd) return fwd;
      }
      const project = ctx.projects.add(body ? body.path : undefined);
      return { status: 201, json: project };
    },
  },
  {
    method: 'DELETE',
    path: '/v1/projects/:key',
    role: 'local',
    loopbackOnly: true,
    async handler(req) {
      const { ctx, params } = req;
      if (ctx.peers && typeof ctx.peers.forwardIfRemote === 'function') {
        const fwd = await ctx.peers.forwardIfRemote(req);
        if (fwd) return fwd;
      }
      if (!ctx.projects.remove(params.key)) {
        throw notFoundError();
      }
      return { status: 200, json: { ok: true } };
    },
  },
];

module.exports = { routes };
