'use strict';

// Opens this service to your own devices through Tailscale, and links another
// computer that runs Callsheet. Nothing is reachable from outside the tailnet.

const childProcess = require('node:child_process');
const { makeError } = require('./adapter-contract');

const TAILSCALE = ['/Applications/Tailscale.app/Contents/MacOS/Tailscale', '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale',
  'C:\\Program Files\\Tailscale\\tailscale.exe', 'tailscale'];

function run(execFileFn, bin, args, options) {
  return new Promise((resolve, reject) => {
    execFileFn(bin, args, { timeout: 10000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, ...options }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });
}

async function tailscale(execFileFn, args) {
  for (const bin of TAILSCALE) {
    try { return String(await run(execFileFn, bin, args)); } catch (err) {
      if (err.code !== 'ENOENT') throw makeError('tailscale_failed', 'Tailscale did not accept the request', 502);
    }
  }
  throw makeError('no_tailscale', 'Tailscale is not installed', 409);
}

// QR codes need the qrencode tool. Without it the address and code still work.
async function qrCode(execFileFn, text) {
  for (const bin of ['/opt/homebrew/bin/qrencode', '/usr/local/bin/qrencode', 'qrencode']) {
    try { return (await run(execFileFn, bin, ['-t', 'PNG', '-s', '6', '-m', '2', '-o', '-', text], { encoding: 'buffer' })).toString('base64'); } catch { /* try the next one */ }
  }
  return '';
}

async function openAccess({ store, allow, port, execFileFn = childProcess.execFile }) {
  const status = JSON.parse(await tailscale(execFileFn, ['status', '--json']));
  const name = String(status.Self?.DNSName || '').replace(/\.$/, '');
  const user = status.User?.[status.Self?.UserID]?.LoginName || '';
  if (status.BackendState !== 'Running' || !name || !user) throw makeError('tailscale_off', 'Tailscale is not connected', 409);
  const host = `${name}:${port}`;
  const served = JSON.parse(await tailscale(execFileFn, ['serve', 'status', '--json']) || '{}');
  const target = `http://127.0.0.1:${port}`;
  const current = served.Web?.[host]?.Handlers?.['/']?.Proxy;
  // Another service of this person may use the port. Never replace it.
  if (served.TCP?.[port] && current !== target) throw makeError('port_in_use', 'Tailscale already uses this port', 409);
  if (!current) await tailscale(execFileFn, ['serve', '--bg', `--https=${port}`, target]);
  const config = store.read('config.json', {});
  store.write('config.json', { ...config, allowedHosts: [...new Set([...(config.allowedHosts || []), host])], tailscaleUser: config.tailscaleUser || user });
  allow(host, config.tailscaleUser || user);
  return { url: `https://${host}` };
}

async function linkPeer({ url, code, node, peers, fetchFn = fetch }) {
  const base = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^/\s]+$|^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(base)) throw makeError('bad_url', 'Use the https address from the other computer', 400);
  const call = async (path, body) => {
    let res;
    try {
      res = await fetchFn(base + path, { signal: AbortSignal.timeout(8000), ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    } catch { throw makeError('peer_unreachable', 'The other computer did not answer', 502); }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw makeError(json.error || 'peer_failed', 'The other computer refused', 409);
    return json;
  };
  // Session ids start with the other computer's own name, so it must be linked under that name.
  const { node: name } = await call('/v1/health');
  if (name === node) throw makeError('same_name', 'Both computers have the same name', 409);
  const { token } = await call('/v1/pair/claim', { code, name: node, returnToken: true });
  return peers.add({ name, url: base, token });
}

module.exports = { openAccess, linkPeer, qrCode };
