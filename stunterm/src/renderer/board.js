'use strict';

// The Issues board, beside renderer.js. It is loaded after renderer.js, so it
// reaches the rail, the sidebar, the main pane and the live pane through
// renderer.js's top-level bindings (rail, railMark, sidebar, main, content,
// pane, paneId). Nothing here detaches the terminal: the board hides the
// sidebar and the pane, and switching back shows the same pane again, with a
// fresh fit when the window changed size meanwhile.
//
// Cards update in place by id (like renderList in renderer.js), so a reload
// that arrives during a drag or a click cannot throw the element away, and an
// input or textarea that has focus is never overwritten.

const PRIORITY_OPTIONS = [
  ['none', 'None'],
  ['urgent', 'Urgent'],
  ['high', 'High'],
  ['medium', 'Medium'],
  ['low', 'Low'],
];
const PRIORITY_LABELS = { urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' };
const ASSIGNEE_OPTIONS = [
  ['', 'Nobody'],
  ['claude', 'claude'],
  ['codex', 'codex'],
  ['opencode', 'opencode'],
  ['agy', 'agy'],
];

// setText() comes from renderer.js, which is loaded before this file.

function boardLabel(text) {
  const el = document.createElement('div');
  el.className = 'panel-label';
  el.textContent = text;
  return el;
}

function makeSelect(className) {
  const sel = document.createElement('select');
  sel.className = className;
  return sel;
}

function fillSelect(sel, entries, selected) {
  sel.textContent = '';
  for (const [value, label] of entries) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    sel.append(opt);
  }
  sel.value = selected != null && entries.some(([value]) => value === selected) ? selected : entries[0][0];
}

// ---- the board itself -----------------------------------------------------

const board = document.createElement('div');
board.id = 'board';
board.hidden = true;

const boardBar = document.createElement('div');
boardBar.id = 'board-bar';

const boardFilter = makeSelect('board-filter');

const newIssueBtn = document.createElement('button');
newIssueBtn.id = 'new-issue';
newIssueBtn.type = 'button';
newIssueBtn.textContent = '+ New issue';

boardBar.append(boardFilter, newIssueBtn);

const boardError = document.createElement('div');
boardError.id = 'board-error';
boardError.hidden = true;

const boardMid = document.createElement('div');
boardMid.id = 'board-mid';

const columnsWrap = document.createElement('div');
columnsWrap.id = 'board-columns';

const panel = document.createElement('div');
panel.id = 'board-panel';
panel.hidden = true;

boardMid.append(columnsWrap, panel);
board.append(boardBar, boardError, boardMid);
content.append(board);

const railIssues = document.createElement('button');
railIssues.type = 'button';
railIssues.className = 'rail-item';
railIssues.title = 'Issues';
railIssues.textContent = '\u25A6';
rail.appendChild(railIssues);
railMark.classList.add('rail-active');

let boardVisible = false;
let boardData = null; // { columns, projects } from the last load
let filterProject = '';
let reloadSerial = 0;

// ---- view switching -------------------------------------------------------

function showBoard() {
  if (boardVisible) return;
  boardVisible = true;
  sidebar.style.display = 'none';
  main.style.display = 'none';
  board.hidden = false;
  railMark.classList.remove('rail-active');
  railIssues.classList.add('rail-active');
  reload();
}

function hideBoard() {
  if (!boardVisible) return;
  boardVisible = false;
  board.hidden = true;
  sidebar.style.display = '';
  main.style.display = '';
  railIssues.classList.remove('rail-active');
  railMark.classList.add('rail-active');
  closePanel();
  if (!pane) return;
  // A hidden pane cannot be measured, so a resize while the board was up
  // could not refit it. Refit now; fit() is a no-op when nothing changed.
  pane.fit.fit();
  if (paneId !== null) window.stunterm.resize(paneId, pane.term.cols, pane.term.rows);
  pane.term.focus();
}

railIssues.addEventListener('click', showBoard);
railMark.addEventListener('click', hideBoard);

window.stunterm.onIssuesChanged(() => {
  if (boardVisible) reload();
});

// ---- loading --------------------------------------------------------------

function showBoardError(text) {
  boardError.hidden = false;
  setText(boardError, String(text || ''));
}

async function reload() {
  const serial = ++reloadSerial;
  let res = null;
  try {
    res = await window.stunterm.issuesLoad(filterProject === '' ? null : filterProject);
  } catch (e) {
    res = null;
  }
  if (serial !== reloadSerial || !boardVisible) return; // a newer reload won
  if (!res || res.ok !== true) {
    showBoardError((res && res.error) || 'could not load issues');
    return;
  }
  boardError.hidden = true;
  setText(boardError, '');
  boardData = res.value && typeof res.value === 'object' ? res.value : { columns: [], projects: [] };
  if (!Array.isArray(boardData.columns)) boardData.columns = [];
  if (!Array.isArray(boardData.projects)) boardData.projects = [];
  renderFilter();
  renderColumns(boardData.columns);
  if (panelMode === 'detail' && panelIssueId !== null) {
    if (!findIssue(panelIssueId)) closePanel();
    else refreshDetail();
  }
}

function findIssue(id) {
  for (const col of boardData.columns) {
    for (const issue of col.cards) {
      if (issue && issue.id === id) return issue;
    }
  }
  return null;
}

// ---- the filter bar -------------------------------------------------------

function renderFilter() {
  const projects = boardData.projects;
  if (filterProject !== '' && !projects.some((p) => p && p.id === filterProject)) filterProject = '';
  const wanted = [''].concat(projects.map((p) => p.id));
  const current = Array.from(boardFilter.options).map((opt) => opt.value);
  const same = current.length === wanted.length && current.every((value, i) => value === wanted[i]);
  if (!same) {
    boardFilter.textContent = '';
    const all = document.createElement('option');
    all.value = '';
    all.textContent = 'All projects';
    boardFilter.append(all);
    for (const project of projects) {
      const opt = document.createElement('option');
      opt.value = project.id;
      opt.textContent = project.name;
      boardFilter.append(opt);
    }
  }
  if (boardFilter.value !== filterProject) boardFilter.value = filterProject;
}

boardFilter.addEventListener('change', () => {
  filterProject = boardFilter.value;
  reload();
});

newIssueBtn.addEventListener('click', openNewIssue);

// ---- columns and cards ----------------------------------------------------

const colByStatus = new Map(); // status -> { col, headText, count, list }
const cardById = new Map(); // issue id -> { card, ... }

function makeColumn(status) {
  const col = document.createElement('div');
  col.className = 'board-col';
  const head = document.createElement('div');
  head.className = 'board-col-head';
  const headText = document.createElement('span');
  const count = document.createElement('span');
  count.className = 'board-col-count';
  head.append(headText, count);
  const list = document.createElement('div');
  list.className = 'board-col-list';
  list.dataset.status = status;
  col.append(head, list);

  let depth = 0;
  list.addEventListener('dragenter', () => {
    depth += 1;
    list.classList.add('drop-target');
  });
  list.addEventListener('dragleave', () => {
    depth -= 1;
    if (depth <= 0) {
      depth = 0;
      list.classList.remove('drop-target');
    }
  });
  list.addEventListener('dragover', (ev) => {
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'move';
  });
  list.addEventListener('drop', (ev) => {
    ev.preventDefault();
    depth = 0;
    list.classList.remove('drop-target');
    const id = ev.dataTransfer.getData('text/plain');
    if (typeof id === 'string' && id !== '') moveIssue(id, status);
  });

  return { col, headText, count, list };
}

function makeCard() {
  const card = document.createElement('div');
  card.className = 'board-card';
  card.draggable = true;
  const top = document.createElement('div');
  top.className = 'card-top';
  const idSpan = document.createElement('span');
  idSpan.className = 'card-id';
  const flagSpan = document.createElement('span');
  flagSpan.className = 'card-flag';
  flagSpan.hidden = true;
  const prioritySpan = document.createElement('span');
  prioritySpan.className = 'card-priority';
  prioritySpan.hidden = true;
  const assigneeSpan = document.createElement('span');
  assigneeSpan.className = 'card-assignee';
  assigneeSpan.hidden = true;
  top.append(idSpan, flagSpan, prioritySpan, assigneeSpan);
  const title = document.createElement('div');
  title.className = 'card-title';
  card.append(top, title);

  card.addEventListener('click', () => {
    openIssue(card.dataset.id);
  });
  card.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    window.stunterm.issuesMenu({
      id: card.dataset.id,
      status: card.dataset.status || '',
      priority: card.dataset.priority || '',
      assignee: card.dataset.assignee || '',
    });
  });
  card.addEventListener('dragstart', (ev) => {
    ev.dataTransfer.setData('text/plain', card.dataset.id);
    ev.dataTransfer.effectAllowed = 'move';
    card.classList.add('dragging');
  });
  card.addEventListener('dragend', () => {
    card.classList.remove('dragging');
  });

  return { card, idSpan, flagSpan, prioritySpan, assigneeSpan, title };
}

function fillCard(parts, issue) {
  const card = parts.card;
  card.dataset.id = String(issue.id || '');
  card.dataset.status = typeof issue.status === 'string' ? issue.status : '';
  card.dataset.priority = typeof issue.priority === 'string' ? issue.priority : '';
  card.dataset.assignee = typeof issue.assignee === 'string' ? issue.assignee : '';
  setText(parts.idSpan, String(issue.id || ''));
  setText(parts.title, String(issue.title || ''));
  const flagged = typeof issue.flag === 'string' && issue.flag !== '' && issue.flag !== 'none';
  card.classList.toggle('flagged', flagged);
  parts.flagSpan.hidden = !flagged;
  setText(parts.flagSpan, flagged ? issue.flag : '');
  card.title = flagged && typeof issue.reason === 'string' && issue.reason !== '' ? issue.reason : '';
  const priority = PRIORITY_LABELS[issue.priority] ? issue.priority : 'none';
  parts.prioritySpan.hidden = priority === 'none';
  setText(parts.prioritySpan, priority === 'none' ? '' : PRIORITY_LABELS[priority]);
  const assignee = typeof issue.assignee === 'string' ? issue.assignee : '';
  parts.assigneeSpan.hidden = assignee === '';
  setText(parts.assigneeSpan, assignee);
}

function renderColumns(cols) {
  const wantedCols = [];
  const seenCols = new Set();
  const seenCards = new Set();
  for (const col of cols) {
    if (!col || typeof col.status !== 'string') continue;
    let parts = colByStatus.get(col.status);
    if (!parts) {
      parts = makeColumn(col.status);
      colByStatus.set(col.status, parts);
    }
    setText(parts.headText, String(col.title || col.status));
    const cards = Array.isArray(col.cards) ? col.cards : [];
    setText(parts.count, String(cards.length));
    seenCols.add(col.status);
    wantedCols.push(parts.col);
    const wantedCards = [];
    for (const issue of cards) {
      if (!issue || typeof issue.id !== 'string' || issue.id === '') continue;
      let cardParts = cardById.get(issue.id);
      if (!cardParts) {
        cardParts = makeCard();
        cardById.set(issue.id, cardParts);
      }
      fillCard(cardParts, issue);
      wantedCards.push(cardParts.card);
      seenCards.add(issue.id);
    }
    wantedCards.forEach((el, i) => {
      if (parts.list.children[i] !== el) parts.list.insertBefore(el, parts.list.children[i] || null);
    });
    while (parts.list.children.length > wantedCards.length) parts.list.lastChild.remove();
  }
  wantedCols.forEach((el, i) => {
    if (columnsWrap.children[i] !== el) columnsWrap.insertBefore(el, columnsWrap.children[i] || null);
  });
  while (columnsWrap.children.length > wantedCols.length) columnsWrap.lastChild.remove();
  for (const status of colByStatus.keys()) if (!seenCols.has(status)) colByStatus.delete(status);
  for (const id of cardById.keys()) if (!seenCards.has(id)) cardById.delete(id);
}

function moveIssue(id, status) {
  const parts = cardById.get(id);
  if (parts && parts.card.dataset.status === status) return; // same column
  window.stunterm.issuesMove(id, status)
    .then((res) => {
      if (res && res.ok === false) showBoardError(res.error);
    })
    .catch(() => showBoardError('could not move the issue'));
}

// ---- the side panel -------------------------------------------------------

let panelMode = null; // 'detail' | 'new'
let panelIssueId = null;
let detail = null; // parts of the open detail panel, or null
let newForm = null; // parts of the open new-issue form, or null
const detailBaseline = { title: '', description: '' };

function resetPanel() {
  // Mark the old shell first: removing a focused input fires blur, and that
  // blur must not save into whatever panel opens next.
  if (detail) detail.done = true;
  if (newForm) newForm.done = true;
  detail = null;
  newForm = null;
  panel.textContent = '';
}

function closePanel() {
  resetPanel();
  panel.hidden = true;
  panelMode = null;
  panelIssueId = null;
}

function makePanelHead(titleText) {
  const head = document.createElement('div');
  head.className = 'panel-head';
  const idSpan = document.createElement('span');
  idSpan.className = 'panel-id';
  setText(idSpan, titleText);
  const closeBtn = document.createElement('button');
  closeBtn.className = 'panel-close';
  closeBtn.type = 'button';
  closeBtn.title = 'Close (Esc)';
  closeBtn.textContent = '\u00d7';
  closeBtn.addEventListener('click', closePanel);
  head.append(idSpan, closeBtn);
  return { head, idSpan };
}

function makeErrorLine() {
  const line = document.createElement('div');
  line.className = 'panel-error';
  line.hidden = true;
  return line;
}

function showPanelError(text) {
  const line = detail ? detail.errorLine : (newForm ? newForm.errorLine : null);
  if (!line) return;
  line.hidden = false;
  setText(line, String(text || ''));
}

function buildDetailShell() {
  const shell = { done: false };
  const headParts = makePanelHead('');
  const body = document.createElement('div');
  body.className = 'panel-body';

  shell.titleInput = document.createElement('input');
  shell.titleInput.className = 'panel-input';
  shell.titleInput.type = 'text';
  shell.titleInput.placeholder = 'Title';

  shell.descArea = document.createElement('textarea');
  shell.descArea.className = 'panel-area';
  shell.descArea.placeholder = 'Description';

  shell.metaRow = document.createElement('div');
  shell.metaRow.className = 'panel-meta';

  shell.activityList = document.createElement('div');
  shell.activityList.className = 'activity-list';

  shell.commentArea = document.createElement('textarea');
  shell.commentArea.className = 'panel-area';
  shell.commentArea.placeholder = 'Comment (Ctrl+Enter sends)';

  const commentBtn = document.createElement('button');
  commentBtn.className = 'panel-btn';
  commentBtn.type = 'button';
  commentBtn.textContent = 'Comment';

  shell.errorLine = makeErrorLine();

  body.append(
    boardLabel('Title'), shell.titleInput,
    boardLabel('Description'), shell.descArea,
    shell.metaRow,
    boardLabel('Activity'), shell.activityList,
    boardLabel('Comment'), shell.commentArea,
    commentBtn, shell.errorLine,
  );
  panel.append(headParts.head, body);
  shell.headId = headParts.idSpan;

  shell.titleInput.addEventListener('blur', () => {
    if (shell.done) return;
    saveDetailField('title', shell.titleInput.value);
  });
  shell.descArea.addEventListener('blur', () => {
    if (shell.done) return;
    saveDetailField('description', shell.descArea.value);
  });
  commentBtn.addEventListener('click', submitComment);
  shell.commentArea.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) {
      ev.preventDefault();
      submitComment();
    }
  });

  detail = shell;
}

async function openIssue(id) {
  if (typeof id !== 'string' || id === '') return;
  if (panelMode === 'detail' && panelIssueId === id) return; // already open
  panelMode = 'detail';
  panelIssueId = id;
  resetPanel();
  panel.hidden = false;
  buildDetailShell();
  await refreshDetail();
}

async function refreshDetail() {
  if (panelMode !== 'detail' || panelIssueId === null) return;
  const id = panelIssueId;
  let res = null;
  try {
    res = await window.stunterm.issuesShow(id);
  } catch (e) {
    res = null;
  }
  if (panelMode !== 'detail' || panelIssueId !== id || !detail) return; // closed or switched meanwhile
  if (!res || res.ok !== true) {
    showPanelError((res && res.error) || 'could not load the issue');
    return;
  }
  fillDetail(res.value);
}

function fillDetail(issue) {
  if (!detail || panelMode !== 'detail') return;
  detail.errorLine.hidden = true;
  setText(detail.errorLine, '');
  detail.headId.textContent = String(issue.id || '');
  detailBaseline.title = typeof issue.title === 'string' ? issue.title : '';
  detailBaseline.description = typeof issue.description === 'string' ? issue.description : '';
  // Never overwrite an input that has focus: the owner may be mid-typing.
  if (document.activeElement !== detail.titleInput) detail.titleInput.value = detailBaseline.title;
  if (document.activeElement !== detail.descArea) detail.descArea.value = detailBaseline.description;
  const bits = [String(issue.status || '')];
  if (typeof issue.priority === 'string' && issue.priority !== '' && issue.priority !== 'none') {
    bits.push(issue.priority);
  }
  bits.push(typeof issue.assignee === 'string' && issue.assignee !== '' ? issue.assignee : 'nobody');
  if (typeof issue.flag === 'string' && issue.flag !== '' && issue.flag !== 'none') {
    bits.push(issue.flag + (typeof issue.reason === 'string' && issue.reason !== '' ? ': ' + issue.reason : ''));
  }
  detail.metaRow.textContent = bits.join('  \u00b7  ');
  renderActivity(detail.activityList, issue.activity);
}

function renderActivity(list, activity) {
  const items = Array.isArray(activity) ? activity : [];
  list.textContent = '';
  for (const entry of items) {
    if (!entry || typeof entry !== 'object') continue;
    const item = document.createElement('div');
    item.className = 'activity-item';
    const when = document.createElement('div');
    when.className = 'activity-when';
    const time = String(entry.time || '').replace('T', ' ').slice(0, 16);
    const by = typeof entry.by === 'string' && entry.by !== '' ? '  \u00b7  ' + entry.by : '';
    setText(when, String(entry.kind || '') + '  \u00b7  ' + time + by);
    const text = document.createElement('div');
    setText(text, String(entry.text || ''));
    item.append(when, text);
    list.append(item);
  }
}

function saveDetailField(field, value) {
  if (panelMode !== 'detail' || panelIssueId === null) return;
  if (value === detailBaseline[field]) return; // nothing changed
  const id = panelIssueId;
  const fields = {};
  fields[field] = value;
  window.stunterm.issuesEdit(id, fields)
    .then((res) => {
      if (res && res.ok === false) showPanelError(res.error);
    })
    .catch(() => showPanelError('could not save'));
}

function submitComment() {
  if (panelMode !== 'detail' || panelIssueId === null || !detail) return;
  const text = detail.commentArea.value;
  if (text.trim() === '') return;
  const id = panelIssueId;
  window.stunterm.issuesComment(id, text)
    .then((res) => {
      if (res && res.ok === false) {
        showPanelError(res.error);
        return;
      }
      detail.commentArea.value = '';
    })
    .catch(() => showPanelError('could not add the comment'));
}

function openNewIssue() {
  panelMode = 'new';
  panelIssueId = null;
  resetPanel();
  panel.hidden = false;
  buildNewForm();
}

function buildNewForm() {
  const shell = { done: false };
  const headParts = makePanelHead('New issue');
  const body = document.createElement('div');
  body.className = 'panel-body';

  shell.titleInput = document.createElement('input');
  shell.titleInput.className = 'panel-input';
  shell.titleInput.type = 'text';
  shell.titleInput.placeholder = 'Title';

  shell.projectSel = makeSelect('panel-select');
  shell.prioritySel = makeSelect('panel-select');
  fillSelect(shell.prioritySel, PRIORITY_OPTIONS, 'none');
  shell.assigneeSel = makeSelect('panel-select');
  fillSelect(shell.assigneeSel, ASSIGNEE_OPTIONS, '');

  const projects = boardData.projects;
  const projectEntries = [['', 'Pick a project']].concat(projects.map((p) => [p.id, p.name]));
  fillSelect(shell.projectSel, projectEntries,
    filterProject !== '' && projects.some((p) => p.id === filterProject) ? filterProject : '');

  const createBtn = document.createElement('button');
  createBtn.className = 'panel-btn';
  createBtn.type = 'button';
  createBtn.textContent = 'Create issue';

  shell.errorLine = makeErrorLine();

  body.append(
    boardLabel('Title'), shell.titleInput,
    boardLabel('Project'), shell.projectSel,
    boardLabel('Priority'), shell.prioritySel,
    boardLabel('Assignee'), shell.assigneeSel,
    createBtn, shell.errorLine,
  );
  panel.append(headParts.head, body);

  shell.titleInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      createIssue();
    }
  });
  createBtn.addEventListener('click', createIssue);

  newForm = shell;
  shell.titleInput.focus();
}

function createIssue() {
  if (panelMode !== 'new' || !newForm) return;
  newForm.errorLine.hidden = true;
  setText(newForm.errorLine, '');
  const title = newForm.titleInput.value.trim();
  if (title === '') {
    showPanelError('give the issue a title');
    return;
  }
  const projectId = newForm.projectSel.value;
  if (projectId === '') {
    showPanelError('pick a project');
    return;
  }
  const fields = {
    title,
    projectId,
    priority: newForm.prioritySel.value,
    assignee: newForm.assigneeSel.value,
  };
  window.stunterm.issuesAdd(fields)
    .then((res) => {
      if (res && res.ok === false) {
        showPanelError(res.error);
        return;
      }
      closePanel(); // main's issues:changed reloads the board
    })
    .catch(() => showPanelError('could not create the issue'));
}

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape') return;
  if (!boardVisible || panelMode === null) return;
  closePanel();
});