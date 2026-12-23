'use strict';

const { execFile } = require('node:child_process');
const { makeError } = require('../adapter-contract');
const { openAccess, linkPeer, qrCode } = require('../connect');

function isSecureRequest(headers = {}) {
  if (String(headers['x-forwarded-proto'] || '').toLowerCase() === 'https') {
    return true;
  }
  if (String(headers.host || '').toLowerCase().includes('.ts.net')) {
    return true;
  }
  if (String(headers.origin || '').startsWith('https://')) {
    return true;
  }
  return false;
}

const routes = [
  {
    method: 'GET',
    path: '/v1/health',
    role: 'public',
    handler(req) {
      return {
        status: 200,
        json: { ok: true, node: req.ctx.node, version: 1 },
      };
    },
  },
  {
    method: 'POST',
    path: '/v1/pair/start',
    role: 'local',
    loopbackOnly: true,
    handler(req) {
      const role = (req.body && req.body.role) || 'device';
      return {
        status: 200,
        json: req.ctx.auth.startPairing({ role }),
      };
    },
  },
  {
    method: 'POST',
    path: '/v1/connect',
    role: 'local',
    loopbackOnly: true,
    async handler({ ctx, body }) {
      const { url } = await openAccess({ store: ctx.store, allow: ctx.allow, port: ctx.port() });
      const { code, expiresAt } = ctx.auth.startPairing({ role: body?.role === 'peer' ? 'peer' : 'device' });
      return { status: 200, json: { url, code, expiresAt, qr: body?.role === 'peer' ? '' : await qrCode(execFile, `${url}/#pair=${code}`) } };
    },
  },
  {
    method: 'POST',
    path: '/v1/peers',
    role: 'local',
    loopbackOnly: true,
    async handler({ ctx, body }) {
      const { name } = await linkPeer({ url: body?.url, code: body?.code, node: ctx.node, peers: ctx.peers });
      return { status: 201, json: { name } };
    },
  },
  {
    method: 'POST',
    path: '/v1/pair/claim',
    role: 'public',
    handler(req) {
      const body = req.body || {};
      const res = req.ctx.auth.claim(body.code, body.name);
      const secureSuffix = isSecureRequest(req.headers) ? '; Secure' : '';
      const cookie = `cs=${res.token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secureSuffix}`;
      const json = body.returnToken === true
        ? {
            deviceId: res.deviceId,
            role: res.role,
            token: res.token,
            expiresAt: res.expiresAt,
          }
        : {
            deviceId: res.deviceId,
            role: res.role,
            expiresAt: res.expiresAt,
          };
      return {
        status: 200,
        headers: { 'Set-Cookie': cookie },
        json,
      };
    },
  },
  {
    method: 'GET',
    path: '/v1/me',
    role: 'device',
    handler(req) {
      return {
        status: 200,
        json: {
          role: req.device.role,
          deviceId: req.device.deviceId,
          node: req.ctx.node,
        },
      };
    },
  },
  {
    method: 'POST',
    path: '/v1/logout',
    role: 'device',
    handler(req) {
      if (req.device && req.device.deviceId) {
        req.ctx.auth.revoke(req.device.deviceId);
      }
      return {
        status: 200,
        headers: {
          'Set-Cookie': 'cs=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0',
        },
        json: { ok: true },
      };
    },
  },
  {
    method: 'GET',
    path: '/v1/devices',
    role: 'local',
    loopbackOnly: true,
    handler(req) {
      return {
        status: 200,
        json: { devices: req.ctx.auth.devices() },
      };
    },
  },
  {
    method: 'DELETE',
    path: '/v1/devices/:id',
    role: 'local',
    loopbackOnly: true,
    handler(req) {
      const removed = req.ctx.auth.revoke(req.params.id);
      if (!removed) {
        throw makeError('not_found', 'unknown device', 404);
      }
      return {
        status: 200,
        json: { ok: true },
      };
    },
  },
];

module.exports = { routes };
