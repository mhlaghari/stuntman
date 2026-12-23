'use strict';

const routes = [
  {
    method: 'GET', path: '/v1/briefing', role: 'device',
    async handler({ ctx, query }) {
      const now = Date.now();
      const since = Math.max(now - 7 * 86400000, Number(query.since) || now - 12 * 3600000);
      const local = { node: ctx.node, events: await ctx.workflow.briefing(since),
        nodes: [{ name: ctx.node, ok: true }] };
      return { json: query.scope === 'all' ? await ctx.peers.aggregate('briefing', local, { since }) : local };
    },
  },
  {
    method: 'GET', path: '/v1/handoff', role: 'device',
    async handler(req) {
      const remote = await req.ctx.peers.forwardIfRemote(req);
      if (remote) return remote;
      return { json: await req.ctx.workflow.prepare(req.ctx, req.query.session) };
    },
  },
  {
    method: 'POST', path: '/v1/handoff/send', role: 'device',
    async handler(req) {
      const remote = await req.ctx.peers.forwardIfRemote(req);
      if (remote) return remote;
      return { json: await req.ctx.workflow.transfer(req.ctx, req.body, false, req.device.deviceId) };
    },
  },
  {
    method: 'POST', path: '/v1/handoff/launch', role: 'local', loopbackOnly: true,
    async handler(req) {
      return { json: await req.ctx.workflow.transfer(req.ctx, req.body, true, req.device.deviceId) };
    },
  },
];

module.exports = { routes };
