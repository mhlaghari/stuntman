'use strict';

const { makeError } = require('../adapter-contract');

async function maybeForward(req) {
  if (req.ctx && req.ctx.peers && typeof req.ctx.peers.forwardIfRemote === 'function') {
    const fwd = await req.ctx.peers.forwardIfRemote(req);
    if (fwd) return fwd;
  }
  return null;
}

const routes = [
  {
    method: 'POST',
    path: '/v1/hook',
    role: 'hook',
    loopbackOnly: true,
    maxBytes: 1048576,
    async handler(req) {
      const hooks = req.ctx && req.ctx.adapters && req.ctx.adapters.hooks;
      if (!hooks) {
        throw makeError('no_hooks_adapter', 'hooks adapter disabled', 503);
      }
      const ac = new AbortController();
      const onReqClose = () => {
        if (req.raw && !req.raw.complete) ac.abort();
      };
      const onResClose = () => {
        if (req.res && !req.res.writableEnded) ac.abort();
      };
      if (req.raw && typeof req.raw.on === 'function') req.raw.on('close', onReqClose);
      if (req.res && typeof req.res.on === 'function') req.res.on('close', onResClose);
      try {
        const result = await hooks.intake(req.body, { signal: ac.signal });
        return { status: 200, json: result };
      } finally {
        if (req.raw && typeof req.raw.removeListener === 'function') req.raw.removeListener('close', onReqClose);
        if (req.res && typeof req.res.removeListener === 'function') req.res.removeListener('close', onResClose);
      }
    },
  },
  {
    method: 'GET',
    path: '/v1/away',
    role: 'device',
    async handler(req) {
      const fwd = await maybeForward(req);
      if (fwd) return fwd;
      const hooks = req.ctx && req.ctx.adapters && req.ctx.adapters.hooks;
      const away = Boolean(hooks && typeof hooks.away === 'function' ? hooks.away() : false);
      return { status: 200, json: { away } };
    },
  },
  {
    method: 'PUT',
    path: '/v1/away',
    role: 'device',
    async handler(req) {
      const allowDevice = Boolean(req.ctx && req.ctx.config && req.ctx.config.allowDeviceAway);
      if ((!req.device || req.device.role !== 'local') && !allowDevice) {
        throw makeError('forbidden', 'away toggle is local only', 403);
      }
      const fwd = await maybeForward(req);
      if (fwd) return fwd;
      if (!req.body || typeof req.body.on !== 'boolean') {
        throw makeError('bad_away', 'on must be boolean', 400);
      }
      const hooks = req.ctx && req.ctx.adapters && req.ctx.adapters.hooks;
      if (!hooks || typeof hooks.setAway !== 'function') {
        throw makeError('no_hooks_adapter', 'hooks adapter disabled', 503);
      }
      hooks.setAway(req.body.on);
      return { status: 200, json: { away: req.body.on } };
    },
  },
];

module.exports = { routes };
