'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const childProcess = require('node:child_process');

const MAX_LEDGER_BYTES = 512 * 1024;

function toUtcDateStr(rawTs) {
  if (typeof rawTs === 'number' && Number.isFinite(rawTs)) {
    const day = new Date(rawTs < 1e11 ? rawTs * 1000 : rawTs);
    return Number.isFinite(day.getTime()) ? day.toISOString().slice(0, 10) : '';
  }
  if (typeof rawTs === 'string' && rawTs.length >= 10) {
    if (/^\d{4}-\d{2}-\d{2}/.test(rawTs)) return rawTs.slice(0, 10);
    const parsed = Date.parse(rawTs);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString().slice(0, 10);
  }
  return '';
}

function isRecordPass(rec) {
  if (rec.is_error === true) return false;
  if (typeof rec.ok === 'boolean') return rec.ok;
  if (typeof rec.exit === 'number') return rec.exit === 0;
  if (typeof rec.is_error === 'boolean') return !rec.is_error;
  return true;
}

function summarizeLedger(jsonlText, nowMs = Date.now()) {
  const todayStr = new Date(nowMs).toISOString().slice(0, 10);
  let todayRuns = 0;
  let todayPass = 0;
  let todayFail = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  const byBackend = {};
  const recentGates = [];

  for (const rawLine of String(jsonlText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== 'object') continue;

    const ok = isRecordPass(rec);
    const backend = String(rec.backend || 'unknown');
    const rawTs = rec.ts !== undefined ? rec.ts : rec.timestamp;
    if (toUtcDateStr(rawTs) === todayStr) {
      todayRuns += 1;
      if (ok) todayPass += 1;
      else todayFail += 1;
      inputTokens += Number(rec.input_tokens) || 0;
      outputTokens += Number(rec.output_tokens) || 0;
      byBackend[backend] = (byBackend[backend] || 0) + 1;
    }

    recentGates.push({
      ts: rawTs ?? '',
      backend,
      model: String(rec.model || ''),
      ok,
      durationS: Number(rec.duration_s ?? rec.durationS ?? 0) || 0
    });
  }

  return {
    todayRuns,
    todayPass,
    todayFail,
    inputTokens,
    outputTokens,
    byBackend,
    recentGates: recentGates.slice(-10)
  };
}

async function readLedgerTail(filePath) {
  let fh;
  try {
    fh = await fs.promises.open(filePath, 'r');
    const stat = await fh.stat();
    if (stat.size === 0) return '';
    const readLen = Math.min(stat.size, MAX_LEDGER_BYTES);
    const start = stat.size - readLen;
    const buf = Buffer.allocUnsafe(readLen);
    const { bytesRead } = await fh.read(buf, 0, readLen, start);
    let text = buf.subarray(0, bytesRead).toString('utf8');
    if (start > 0) {
      const nl = text.indexOf('\n');
      text = nl === -1 ? '' : text.slice(nl + 1);
    }
    return text;
  } catch {
    return '';
  } finally {
    if (fh) await fh.close().catch(() => {});
  }
}

function execText(execFileFn, cmd, args) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const ret = execFileFn(cmd, args, { timeout: 3000, windowsHide: true }, (err, stdout) => {
        finish(err ? '' : String(stdout || ''));
      });
      if (ret && typeof ret.then === 'function') {
        ret.then(
          (res) => finish(typeof res === 'string' ? res : String(res?.stdout || '')),
          () => finish('')
        );
      }
    } catch {
      finish('');
    }
  });
}

function resolveUsagesBin(stuntBinDir) {
  if (stuntBinDir) {
    const candidate = path.join(stuntBinDir, 'usages');
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // fall back to PATH lookup
    }
  }
  return 'usages';
}

// Keep only subscription usage. Never forward credentials, probe diagnostics or paid balances.
function quotaSnapshot(raw, now) {
  let board;
  try { board = JSON.parse(raw); } catch {
    return { quotas: {}, quotasText: raw.trimStart().startsWith('{') ? '' : raw };
  }
  const quotas = {};
  const labels = [];
  for (const vendor of ['claude', 'codex']) {
    const row = board?.[vendor];
    if (!row?.available) continue;
    const windows = vendor === 'claude' ? ['five_hour', 'seven_day'] : ['five_hour', 'weekly'];
    const usage = windows.map(key => {
      const value = row[key + '_pct'];
      const reset = row[key + '_resets'];
      const end = typeof reset === 'number' ? reset * (reset < 1e11 ? 1000 : 1) : Date.parse(reset);
      if (row[key + '_expired'] || end <= now || !Number.isFinite(value) || value < 0 || value > 100) return null;
      return { used: value, end: Number.isFinite(end) ? end : null };
    });
    const snapshot = vendor === 'codex';
    const age = snapshot ? row.snapshot_age_s : 0;
    const measuredAt = Number.isFinite(age) && age >= 0 ? now - age * 1000 : null;
    const remaining = usage.every(Boolean) ? Math.floor(100 - Math.max(...usage.map(w => w.used))) : null;
    const blocked = row.blocked === true || usage.some(w => w?.used === 100);
    const expires = Math.min(...usage.map(w => w?.end ?? Infinity), now + 300000);
    quotas[vendor] = { remaining, blocked, measuredAt, expires, snapshot };
    const stale = measuredAt == null || now - measuredAt >= 300000;
    labels.push((snapshot ? 'CX*' : 'CL') + ' ' +
      (stale ? '?' : blocked ? 'blocked' : remaining == null ? '?' : remaining + '%'));
  }
  return { quotas, quotasText: labels.length ? labels.join(' · ') + ' left' : '' };
}

function createTelemetry({
  home = os.homedir(),
  stuntBinDir = '',
  platform = process.platform,
  execFileFn = childProcess.execFile,
  now = Date.now,
  quotaTtlMs = 60000
} = {}) {
  const ledgerPath = path.join(home, '.stuntman', 'ledger.jsonl');
  let cachedQuotas = {};
  let cachedBattery = false;
  let quotaCachedAt = -Infinity;

  async function refreshSlowMetrics() {
    if (quotaTtlMs > 0 && (now() - quotaCachedAt) < quotaTtlMs) return;
    const [quotasOut, pmsetOut] = await Promise.all([
      execText(execFileFn, resolveUsagesBin(stuntBinDir), ['--json']),
      platform === 'darwin' ? execText(execFileFn, 'pmset', ['-g', 'batt']) : Promise.resolve('')
    ]);
    cachedQuotas = quotaSnapshot(quotasOut, now());
    cachedBattery = platform === 'darwin' && pmsetOut.includes('Battery Power');
    quotaCachedAt = now();
  }

  async function snapshot() {
    const [tailText] = await Promise.all([readLedgerTail(ledgerPath), refreshSlowMetrics()]);
    return {
      ledger: summarizeLedger(tailText, now()),
      ...cachedQuotas,
      onBattery: cachedBattery,
      updatedAt: now()
    };
  }

  return { snapshot };
}

module.exports = { createTelemetry, summarizeLedger, readLedgerTail, quotaSnapshot };
