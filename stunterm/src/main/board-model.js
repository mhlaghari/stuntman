'use strict';

// Pure board math: issues in, columns out. No electron, no fs, no deps.
//
// columns(issues, projectKey) -> [{ status, title, cards[] }] for Backlog,
// Todo, In progress, In review and Done; cancelled issues are hidden. Within
// a column: flagged first, then priority urgent, high, medium, low, none,
// then the issue number.

const COLUMNS = [
  { status: 'backlog', title: 'Backlog' },
  { status: 'todo', title: 'Todo' },
  { status: 'in_progress', title: 'In progress' },
  { status: 'in_review', title: 'In review' },
  { status: 'done', title: 'Done' },
];

const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3, none: 4 };

function isFlagged(issue) {
  return typeof issue.flag === 'string' && issue.flag !== '' && issue.flag !== 'none';
}

function priorityRank(issue) {
  const rank = PRIORITY_RANK[issue.priority];
  return rank === undefined ? 4 : rank;
}

function compareCards(a, b) {
  const flaggedA = isFlagged(a) ? 0 : 1;
  const flaggedB = isFlagged(b) ? 0 : 1;
  if (flaggedA !== flaggedB) return flaggedA - flaggedB;
  const rankA = priorityRank(a);
  const rankB = priorityRank(b);
  if (rankA !== rankB) return rankA - rankB;
  const numberA = Number(a.number);
  const numberB = Number(b.number);
  const valueA = Number.isFinite(numberA) ? numberA : 0;
  const valueB = Number.isFinite(numberB) ? numberB : 0;
  if (valueA !== valueB) return valueA - valueB;
  const idA = String(a.id || '');
  const idB = String(b.id || '');
  if (idA === idB) return 0;
  return idA < idB ? -1 : 1;
}

function columns(issues, projectKey) {
  const list = Array.isArray(issues) ? issues : [];
  const wanted = typeof projectKey === 'string' ? projectKey.trim().toLowerCase() : '';
  const buckets = new Map(COLUMNS.map((col) => [col.status, []]));
  for (const issue of list) {
    if (!issue || typeof issue !== 'object') continue;
    const bucket = buckets.get(issue.status);
    if (!bucket) continue; // cancelled or unknown: never shown on the board
    if (wanted !== '' && String(issue.project || '').toLowerCase() !== wanted) continue;
    bucket.push(issue);
  }
  return COLUMNS.map((col) => ({
    status: col.status,
    title: col.title,
    cards: buckets.get(col.status).sort(compareCards),
  }));
}

module.exports = { columns };