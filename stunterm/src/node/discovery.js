'use strict';

// Only the registry reads this snapshot. A slow CLI must never hold up a hook,
// permission prompt, or a switch to a different conversation.
const intervals = { 'claude-agents': 15000, opencode: 15000, llh: 5000, agy: 10000, cli: 5000 };

function createDiscovery(adapter, { now, watched, changed }) {
  const interval = intervals[adapter.name];
  if (!interval) return null;
  let rows = [];
  let next = 0;
  let running = false;
  let stopped = false;
  let timer;
  let emptyCount = 0;

  function schedule() {
    clearTimeout(timer);
    if (stopped || !watched()) return;
    timer = setTimeout(() => {
      if (watched()) request();
    }, Math.max(0, next - now()));
    timer.unref();
  }

  async function request() {
    if (running || stopped) return;
    if (now() < next) return schedule();
    running = true;
    next = Infinity;
    try {
      const result = await adapter.list();
      if (stopped) return;
      // This CLI may report the poll time as the activity time. Keep stable rows from generating spurious updates on every interval.
      if (adapter.name === 'llh') {
        const previous = new Map(rows.map(row => [row.id, row]));
        for (const row of result) {
          const old = previous.get(row.id);
          if (old && old.state === row.state && old.title === row.title &&
              old.cwd === row.cwd && old.pid === row.pid && old.needs?.summary === row.needs?.summary) {
            row.updatedAt = old.updatedAt;
            if (row.needs && old.needs) row.needs.since = old.needs.since;
          }
        }
      }
      rows = result;
      emptyCount = rows.length ? 0 : Math.min(3, emptyCount + 1);
      changed();
    } catch {
      emptyCount = 3;
    } finally {
      running = false;
      // A change during the scan needs one follow-up, even during a stream.
      if (next === Infinity) next = now() + Math.min(60000, interval * 2 ** emptyCount);
      schedule();
    }
  }

  return {
    list() { request(); return rows; },
    invalidate() {
      next = Math.min(next, now() + 150);
      if (!running) schedule();
    },
    stop() { stopped = true; clearTimeout(timer); },
  };
}

module.exports = { createDiscovery };
