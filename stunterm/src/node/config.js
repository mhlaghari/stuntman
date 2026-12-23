'use strict';

const os = require('node:os');

const DEFAULT_ADAPTERS = Object.freeze([
  'hc',
  'hooks',
  'claude-agents',
  'tmux',
  'cmux',
  'llh',
  'opencode',
  'agy',
  'cli',
]);

const DEFAULT_LAUNCH = Object.freeze({
  claude: 'claude',
  codex: 'codex',
  opencode: 'opencode',
  agy: 'agy',
  llh: 'llh',
});

function normalizeNodeName(hostname) {
  const cleaned = String(hostname == null ? '' : hostname)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'node';
}

function parseCsv(value) {
  return String(value || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function loadConfig({ store, env = process.env, hostname = os.hostname() } = {}) {
  const raw = store && typeof store.read === 'function' ? store.read('config.json', {}) : {};
  const file = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const e = env || {};

  const name = e.CS_NAME || file.name || normalizeNodeName(hostname);
  const port = e.CS_PORT !== undefined && e.CS_PORT !== ''
    ? Number(e.CS_PORT)
    : (file.port ?? 4600);

  let adapters;
  if (e.CS_ADAPTERS) {
    adapters = parseCsv(e.CS_ADAPTERS);
  } else if (e.CS_FAKE === '1') {
    adapters = ['fake'];
  } else if (Array.isArray(file.adapters)) {
    adapters = file.adapters.slice();
  } else {
    adapters = DEFAULT_ADAPTERS.slice();
  }

  let allowedHosts;
  if (e.CS_ALLOWED_HOSTS) {
    allowedHosts = parseCsv(e.CS_ALLOWED_HOSTS);
  } else if (Array.isArray(file.allowedHosts)) {
    allowedHosts = file.allowedHosts.slice();
  } else {
    allowedHosts = [];
  }

  const tailscaleUser = e.CS_TAILSCALE_USER || file.tailscaleUser || '';
  const allowDeviceAway = e.CS_ALLOW_DEVICE_AWAY === '1' || Boolean(file.allowDeviceAway);
  const vaultDir = e.CS_VAULT_DIR || file.vaultDir || '';
  const projectNotes = e.CS_PROJECT_NOTES || file.projectNotes || ''; // folder with one <project>.md each
  const projectsSince = Date.parse(e.CS_PROJECTS_SINCE || file.projectsSince || '') || undefined;
  const fileLaunch = file.launch && typeof file.launch === 'object' && !Array.isArray(file.launch)
    ? file.launch
    : {};
  const launch = Object.assign({}, DEFAULT_LAUNCH, fileLaunch);

  return {
    name,
    port,
    adapters,
    allowedHosts,
    tailscaleUser,
    allowDeviceAway,
    vaultDir,
    projectNotes,
    projectsSince,
    launch,
  };
}

module.exports = {
  normalizeNodeName,
  loadConfig,
};
