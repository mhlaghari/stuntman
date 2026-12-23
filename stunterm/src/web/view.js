(function () {
  'use strict';

  const mdLib = typeof require === 'function' ? require('./markdown-view.js') : (typeof window !== 'undefined' ? window.CSMarkdown : null);

  function esc(s) {
    if (s == null) return '';
    return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function needsYou(sessions) {
    return (Array.isArray(sessions) ? sessions : [])
      .filter((s) => s && s.state === 'needs_you')
      .slice()
      .sort((a, b) => {
        const sa = Number.isFinite(a.needs && a.needs.since) ? a.needs.since : (Number(a.updatedAt) || 0);
        const sb = Number.isFinite(b.needs && b.needs.since) ? b.needs.since : (Number(b.updatedAt) || 0);
        return sa !== sb ? sa - sb : String(a.id || '').localeCompare(String(b.id || ''));
      });
  }

  function ready(sessions) {
    return (Array.isArray(sessions) ? sessions : []).filter((s) => s && s.state === 'idle' && Boolean(s.caps && s.caps.send));
  }

  function normPath(p) {
    const s = String(p || '').replace(/\\/g, '/').toLowerCase();
    return s === '/' || /^[a-z]:\/$/.test(s) ? s : s.replace(/\/+$/, '');
  }

  function matchProject(session, projects) {
    if (!session || !session.cwd || !Array.isArray(projects)) return null;
    const cwdNorm = normPath(session.cwd);
    if (!cwdNorm) return null;
    let best = null;
    let bestLen = -1;
    for (const p of projects) {
      if (!p || p.node !== session.node || !p.root) continue;
      const rootNorm = normPath(p.root);
      if (!rootNorm) continue;
      const exact = cwdNorm === rootNorm;
      const prefix = cwdNorm.startsWith(rootNorm) && (rootNorm.endsWith('/') || cwdNorm[rootNorm.length] === '/');
      if ((exact || prefix) && rootNorm.length > bestLen) {
        best = p;
        bestLen = rootNorm.length;
      }
    }
    return best;
  }

  function mergeProjects(projects) {
    const groups = new Map();
    for (const p of Array.isArray(projects) ? projects : []) {
      if (!p) continue;
      const key = p.key ? String(p.key) : String(p.name || '').toLowerCase();
      const mapKey = key.toLowerCase();
      if (!mapKey) continue;
      let g = groups.get(mapKey);
      if (!g) {
        g = { key: p.key || mapKey, name: p.name || String(p.key || mapKey), places: [] };
        groups.set(mapKey, g);
      }
      const node = String(p.node || '');
      const root = String(p.root || '');
      if (!g.places.some((pl) => pl.node === node && pl.root === root)) g.places.push({ node, root });
    }
    return Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  function actionsFor(session, nodes = []) {
    if (!session) return { reply: false, approve: false, reason: 'No session selected' };
    const nodeObj = (Array.isArray(nodes) ? nodes : []).find((n) => n && n.name === session.node);
    const nodeOffline = Boolean(nodeObj && nodeObj.ok === false);
    const reply = Boolean(session.caps && session.caps.send) && !nodeOffline;
    const isPerm = session.state === 'needs_you' && session.needs && session.needs.kind === 'permission';
    const approve = Boolean(isPerm && session.caps && session.caps.approve && session.needs.requestId) && !nodeOffline;
    let reason = '';
    if (nodeOffline) reason = `${session.node} is offline`;
    else if (isPerm && !approve) reason = nodeObj && nodeObj.away ? 'Approve it in the terminal.' : 'Away is off: approve at the machine';
    else if (session.carrier?.kind === 'chatgpt') reason = 'This thread is open in the ChatGPT app. Reply there, or continue it here in a copy.';
    else if (!(session.caps && session.caps.send)) reason = 'This session runs in its own terminal, so it is read-only here.';
    return { reply, approve, reason };
  }

  function selectedOf(state) {
    const list = Array.isArray(state && state.sessions) ? state.sessions : [];
    return list.find((s) => s && s.id === state.selectedId) || null;
  }

  function composerModel(state) {
    const st = state || {};
    const sel = selectedOf(st);
    const visible = st.tab !== 'pair' && st.tab !== 'projects' && !st.project && Boolean(sel);
    if (!visible) return { visible: false, canSend: false, placeholder: 'Reply to agent...', readOnlyReason: '', fork: false };
    const acts = actionsFor(sel, st.nodes);
    return {
      visible: true,
      canSend: acts.reply,
      placeholder: `Reply to ${VENDORS[vendorKey(sel.vendor)] || 'the agent'}…`,
      readOnlyReason: acts.reply ? '' : hasScreen(sel) ? 'Choose an answer above.' : acts.reason,
      fork: canFork(sel, st.me),
    };
  }

  function formatAge(ts, fallback, nowMs) {
    if (ts == null) return fallback ? String(fallback) : '';
    const ms = typeof ts === 'number' ? ts : Date.parse(String(ts));
    if (!Number.isFinite(ms)) return fallback ? String(fallback) : '';
    const diff = Math.max(0, (Number.isFinite(nowMs) ? nowMs : Date.now()) - ms);
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return 'now';
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    return `${Math.floor(hrs / 24)}d`;
  }

  const VENDORS = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', llh: 'LLH' };

  const ERRORS = {
    internal: 'Something went wrong on the host. Try again.',
    unavailable: 'The Callsheet service is not responding.',
    not_a_repo: 'This folder is not a git repository.',
    folder_missing: 'This folder does not exist on the host.',
    no_terminal: 'herdr-core is not connected, so no terminal can be opened.',
    not_connected: 'herdr-core is not connected.',
    branch_exists: 'That branch already exists. Choose another name.',
    bad_branch: 'That is not a valid branch name.',
    worktree_failed: 'Git could not create the worktree.',
    dialog_open: 'Not sent. That terminal has an unfinished draft or an open question.',
    agent_left: 'Not sent. The agent is no longer running in that terminal.',
    carrier_failed: 'Not sent. The terminal app did not accept the message.',
    screen_changed: 'Not pressed. The terminal changed, so look at it again.',
    unknown_folder: 'Not started. Open this project on the computer once, then you can start agents in it from here.',
    no_tailscale: 'Tailscale is not installed on this computer. Install it and sign in, then try again.',
    tailscale_off: 'Tailscale is not connected. Open Tailscale, sign in, then try again.',
    tailscale_failed: 'Tailscale refused the request. Check that HTTPS certificates are on for your tailnet.',
    port_in_use: 'Tailscale already uses this port for something else. Nothing was changed.',
    bad_url: 'Enter the https address that the other computer shows.',
    bad_code: 'That code is wrong or has expired. Get a new one.',
    peer_unreachable: 'The other computer did not answer. Check that Callsheet and Tailscale run there.',
    same_name: 'Both computers have the same name. Set another name in one of them.',
    tailscale_user_mismatch: 'The other computer accepts only its own Tailscale account.',
    not_idle: 'Not moved. The agent is busy, so wait until it is ready.',
    background_work: 'Not moved. This session has a command running in the background, and closing it would stop that command.',
    not_resumable: 'Not moved. Claude has no saved conversation for this folder.',
    already_here: 'This session already runs in herdr-core.',
    still_running: 'Not moved. Claude did not close within 10 seconds. Check its terminal.',
    move_unfinished: 'The session was closed but did not open here. Find it in Search and choose Resume.',
    stale: 'That request was already answered.',
    not_found: 'That is no longer available.',
    blocked_needs_approval: 'Answer the open request in the terminal first.',
  };
  const errorText = (code) => (Object.hasOwn(ERRORS, code) ? ERRORS[code] : String(code || ''));

  function vendorKey(v) {
    const k = String(v || '').toLowerCase();
    if (k.includes('codex')) return 'codex';
    if (k.includes('agy') || k.includes('anti')) return 'agy';
    if (k.includes('open')) return 'opencode';
    if (k.includes('llh') || k === 'pi') return 'llh';
    return k.includes('claude') ? 'claude' : 'other';
  }

  const vendorTag = (v) => `<span class="vendor-tag v-${vendorKey(v)}">${esc(VENDORS[vendorKey(v)] || v || 'agent')}</span>`;
  const remoteTag = (s) => (s.remote ? '<span class="badge" title="Remote Control: also open in Claude on the web and your phone">Remote</span>' : '');
  const baseName = (p) => String(p || '').split(/[\\/]/).filter(Boolean).pop() || '';

  // A worktree lives outside its project, so match on the main checkout.
  function projectOf(s, projects) {
    const p = matchProject({ ...s, cwd: s.root || s.cwd }, projects);
    return { name: p ? p.name : (baseName(s.root || s.cwd) || 'No folder'), root: p ? p.root : (s.root || s.cwd || ''), key: p?.key, node: p?.node, pinned: Boolean(p?.pinned) };
  }

  // The herdr terminal a session runs in, when there is one.
  function terminalOf(s) {
    if (!s) return '';
    if (s.adapter === 'hc') return String(s.id).split('~').slice(2).join('~');
    return s.carrier && s.carrier.kind === 'hc' ? s.carrier.id : '';
  }

  const canStart = (me) => me?.role === 'local' || me?.role === 'device';

  // Agents that finished while you were elsewhere. Opening one and leaving it marks it as seen.
  function yourTurn(sessions, seen, now) {
    if (!seen) return [];
    return (sessions || []).filter((s) => s.state === 'idle' && Number(s.updatedAt) > (seen[s.id] ?? now - 12 * 3600000))
      .sort((a, b) => b.updatedAt - a.updatedAt || String(a.id).localeCompare(String(b.id)));
  }

  // Waiting in a terminal that this app can read and press keys in. An agent
  // that has not reported a state yet is often at a question of its own.
  const hasScreen = (s) => Boolean(s && !s.caps?.approve && (s.state === 'needs_you' ? s.adapter === 'hc' || ['hc', 'cmux'].includes(s.carrier?.kind)
    : s.state === 'unknown' && s.adapter === 'hc' && vendorKey(s.vendor) !== 'other'));

  // Claude and Codex can branch a saved conversation, which leaves the original untouched.
  function canFork(s, me) {
    if (s?.carrier?.kind === 'chatgpt') return Boolean(me && me.role === 'local' && me.node === s.node && s.cwd);
    return Boolean(s && me && me.role === 'local' && me.node === s.node && s.cwd && vendorKey(s.vendor) === 'claude' &&
      !(s.caps && s.caps.send) && (s.adapter === 'claude-agents' || s.adapter === 'hooks'));
  }

  // Claude or Codex in someone else's terminal can be closed there and resumed in herdr-core.
  function canMove(s, me) {
    return Boolean(s && me && me.role === 'local' && me.node === s.node && s.state === 'idle' && s.pid && !terminalOf(s) &&
      (vendorKey(s.vendor) === 'claude' ? ['claude-agents', 'hooks'].includes(s.adapter) : vendorKey(s.vendor) === 'codex' && s.adapter === 'cli'));
  }

  function nodeBadge(node) {
    const n = String(node || '').toLowerCase();
    const cls = n === 'pc' ? 'badge-pc' : (n === 'mac' ? 'badge-mac' : '');
    return `<span class="badge ${cls}">${esc(node || 'local')}</span>`;
  }

  function machineNames(st) {
    return new Set([...(st.nodes || []).map((n) => n.name), ...(st.sessions || []).map((s) => s.node)].filter(Boolean));
  }

  const STATE_LABEL = { needs_you: 'Needs you', working: 'Working', idle: 'Ready', done: 'Done', error: 'Failed' };
  const stateClass = (s) => ({ needs_you: 'st-needs', working: 'st-working', idle: 'st-idle', error: 'st-error' }[s.state] || 'st-other');

  function extractTelemetry(t) {
    if (!t || typeof t !== 'object') return { runs: 0, pass: 0, fail: 0, quotas: '', battery: false };
    if (typeof t.todayRuns === 'number') return { runs: t.todayRuns, pass: t.todayPass || 0, fail: t.todayFail || 0, quotas: t.quotasText || '', battery: Boolean(t.onBattery) };
    if (t.ledger) return { runs: t.ledger.todayRuns || 0, pass: t.ledger.todayPass || 0, fail: t.ledger.todayFail || 0, quotas: t.quotasText || '', battery: Boolean(t.onBattery) };
    let runs = 0, pass = 0, fail = 0, battery = false;
    const quotas = [];
    for (const v of Object.values(t)) {
      if (!v || typeof v !== 'object') continue;
      const l = v.ledger || v;
      runs += Number(l.todayRuns) || 0;
      pass += Number(l.todayPass) || 0;
      fail += Number(l.todayFail) || 0;
      if (v.quotasText) quotas.push(String(v.quotasText).trim());
      if (v.onBattery) battery = true;
    }
    return { runs, pass, fail, quotas: quotas.join(' | '), battery };
  }

  function compactQuotas(raw) {
    const s = String(raw || '').trim();
    if (!s) return '';
    const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length === 1 && lines[0].length <= 48 && !/\bn\/a\b/i.test(lines[0])) return lines[0];
    const kept = lines
      .filter((l) => !/\bn\/a\b/i.test(l))
      .map((l) => l
        .replace(/\([^)]*\)/g, '')
        .replace(/(?:—| -- ).*$/, '')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/\bbalance\s+(\$[^\s]+)\s+USD\b/i, '$1'))
      .filter(Boolean)
      .slice(0, 3);
    if (!kept.length) return '';
    const out = kept.join(' · ');
    return out.length > 48 ? `${out.slice(0, 45)}...` : out;
  }

  function formatMsgTs(ts) {
    if (ts == null || ts === '' || ts === 0) return '';
    const s = String(ts).trim();
    if (typeof ts === 'number' || /^\d{10,13}$/.test(s)) {
      const n = typeof ts === 'number' ? ts : Number(s);
      if (!Number.isFinite(n)) return String(ts);
      const ms = (s.length === 10 || (typeof ts === 'number' && n > 0 && n < 1e11)) ? n * 1000 : n;
      const d = new Date(ms);
      if (Number.isNaN(d.getTime())) return String(ts);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    return String(ts);
  }

  // Machine status. A top bar on the phone, the sidebar's footer on a wide screen.
  function renderTop(state) {
    const st = state || {};
    const nodes = Array.isArray(st.nodes) ? st.nodes : [];
    const tel = extractTelemetry(st.telemetry);
    const nodePills = nodes.map((n) => {
      const dot = n.ok === false ? 'offline' : 'online';
      return `<span class="node-pill"><span class="pulse-dot ${dot}"></span>${esc(n.name || '')}</span>` +
        `<button type="button" class="away-pill${n.away ? '' : ' away-off'}" data-action="toggle-away" data-id="${esc(n.name)}" data-val="${n.away ? 'off' : 'on'}" title="Away mode holds permission requests from ${esc(n.name)} so you can answer them here">Away ${n.away ? 'on' : 'off'}</button>`;
    }).join('');
    const banners = nodes.filter((n) => n && n.ok === false).map((n) => `<div class="badge badge-red">${esc(n.name)} is unreachable</div>`).join('');
    const errHtml = st.error ? `<div class="cs-toast" role="alert">${esc(errorText(st.error))}</div>` : '';
    const qCompact = compactQuotas(tel.quotas);
    const qText = qCompact ? `<span class="telemetry-pill" title="${esc(tel.quotas)}${tel.quotas.includes('CX*') ? ' · CL = Claude, CX* = Codex snapshot' : ''}">${esc(qCompact)}</span>` : '';
    return `<div class="cs-brand"><strong class="wordmark">CALLSHEET</strong>${nodePills ? `<div class="cs-nodes">${nodePills}</div>` : ''}${banners}${errHtml}</div>` +
      `<div class="telemetry-strip">${qText}<span class="telemetry-pill" title="Worker runs today">Runs: ${esc(tel.runs)}</span>` +
      `<span class="telemetry-pill">Pass ${esc(tel.pass)} / Fail ${esc(tel.fail)}</span>` +
      (tel.battery ? '<span class="telemetry-pill">Battery</span>' : '') + '</div>' +
      `<div class="top-actions"><button class="btn btn-sm" data-action="briefing">Briefing</button>` +
      (st.me?.role === 'local' ? '<button type="button" class="btn btn-sm" data-action="connect" title="Use Callsheet from your phone, or add another computer">Devices</button>' : '') +
      `<button type="button" class="btn btn-sm top-search" data-action="palette-open" title="Find sessions, projects and notes">Search</button></div>`;
  }

  function renderPorts(ports) {
    return (Array.isArray(ports) ? ports : []).map((p) => `<button type="button" class="port-pill" data-action="open-port" data-val="${esc(p)}" title="Open this dev server">:${esc(p)}</button>`).join('');
  }

  // The question as the terminal shows it, with its own choices as buttons.
  function renderScreen(s, st) {
    const text = st.screen?.id === s.id ? String(st.screen.text || '').replace(/\s+$/, '') : null;
    if (text === null) return '<pre class="perm-cmd">Reading the terminal…</pre>';
    const lines = text.split('\n').slice(-28);
    const choices = new Map();
    for (const line of lines) {
      const m = /^[^A-Za-z0-9]*([1-9])[.)]\s+(\S.*?)\s*$/.exec(line);
      if (m) choices.set(m[1], m[2].replace(/[│|]\s*$/, '').trim().slice(0, 80));
    }
    const key = (val, label, cls = '') => `<button type="button" class="btn ${cls}" data-action="key" data-id="${esc(s.id)}" data-val="${val}"${st.pressing ? ' disabled' : ''}>${esc(label)}</button>`;
    return `<pre class="perm-cmd perm-screen">${esc(lines.join('\n'))}</pre>` +
      (choices.size ? `<div class="perm-choices">${[...choices].map(([n, label]) => key(n, `${n}. ${label}`)).join('')}</div>` : '') +
      `<div class="perm-keys">${/\by\/n\b/i.test(lines.join(' ')) ? key('y', 'Yes', 'btn-sm') + key('n', 'No', 'btn-sm') : ''}` +
      `${key('up', '↑', 'btn-sm')}${key('down', '↓', 'btn-sm')}${key('space', 'Space', 'btn-sm')}${key('enter', 'Enter', 'btn-sm')}${key('esc', 'Esc', 'btn-sm')}</div>`;
  }

  function renderPermCard(s, acts, st) {
    const terminal = st.desktop && terminalOf(s)
      ? `<button type="button" class="btn btn-primary" data-action="open-terminal" data-id="${esc(terminalOf(s))}">Answer in terminal</button>` : '';
    if (hasScreen(s) && !acts.approve) {
      return `<section class="perm-card" data-key="need-${esc(s.id)}"><div class="perm-head"><span class="perm-title">${s.state === 'unknown' ? 'It may be waiting for you' : 'Waiting for your answer'}</span>${terminal}</div>${renderScreen(s, st)}</section>`;
    }
    if (!s || s.state !== 'needs_you' || !s.needs) return '';
    const permission = s.needs.kind === 'permission';
    const cmd = s.needs.fullCommand != null ? s.needs.fullCommand : (s.needs.summary || '');
    const note = s.needs.summary && s.needs.fullCommand != null && s.needs.summary !== cmd
      ? `<p class="perm-note">${esc(s.needs.summary)}</p>` : '';
    const timer = acts.approve
      ? `<span class="perm-timer">held${Number.isFinite(s.needs.holdLeft) ? ` · ${esc(s.needs.holdLeft)}s` : ''}</span>` : '';
    const controls = acts.approve
      ? `<button type="button" class="btn btn-deny" data-action="deny" data-id="${esc(s.id)}" data-val="${esc(s.needs.requestId)}">Deny</button><button type="button" class="btn btn-allow" data-action="approve" data-id="${esc(s.id)}" data-val="${esc(s.needs.requestId)}">Allow</button>`
      : `<span class="composer-ro">${esc(permission ? acts.reason : 'Waiting for your answer in its terminal.')}</span>${terminal}`;
    return `<section class="perm-card" data-key="need-${esc(s.id)}-${esc(s.needs.requestId || s.needs.since)}"><div class="perm-head"><span class="perm-title">${permission ? `Allow ${esc(s.needs.tool || 'tool')}?` : 'Waiting for you'}</span>${timer}</div>${note}<pre class="perm-cmd">${esc(cmd)}</pre><div class="perm-actions">${controls}</div></section>`;
  }

  function renderTools(tools, live) {
    const counts = new Map();
    for (const t of tools) counts.set(t.tool, (counts.get(t.tool) || 0) + 1);
    const names = [...counts].slice(0, 4).map(([n, c]) => esc(n) + (c > 1 ? ` ×${c}` : '')).join(', ') + (counts.size > 4 ? '…' : '');
    const failed = tools.filter((t) => t.status === 'error').length;
    const last = tools[tools.length - 1];
    const label = live ? `${esc(last.tool)} <span class="tools-names">${esc(last.text)}</span>`
      : `${tools.length} step${tools.length === 1 ? '' : 's'} <span class="tools-names">${names}</span>`;
    const rows = tools.map((t) => `<li class="tool tool-${esc(t.status || 'ok')}"><b>${esc(t.tool)}</b><span>${esc(t.text || '')}</span></li>`).join('');
    return `<details class="tools${live ? ' tools-live' : ''}" data-key="tools-${esc(tools[0].ts)}"><summary>${label}${failed ? `<span class="tools-failed">${failed} failed</span>` : ''}</summary><ul>${rows}</ul></details>`;
  }

  function renderMessages(st, sel) {
    const asking = hasScreen(sel);
    const list = (Array.isArray(st.messages) ? st.messages : []).filter((m) => !(asking && m.role === 'screen'));
    const working = sel.state === 'working';
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const m = list[i];
      if (m.role === 'tool') {
        const from = i;
        while (list[i + 1]?.role === 'tool') i++;
        out.push(renderTools(list.slice(from, i + 1), working && i === list.length - 1));
        continue;
      }
      const r = m.role === 'user' || m.role === 'screen' ? m.role : 'assistant';
      const text = m.text || m.content || '';
      const who = r === 'user' ? 'You' : (r === 'screen' ? 'Terminal' : (VENDORS[vendorKey(sel.vendor)] || 'Agent'));
      const body = r === 'assistant' && mdLib ? `<div class="msg-body md-doc">${mdLib.renderMarkdown(text)}</div>` : `<div class="msg-body">${esc(text)}</div>`;
      out.push(`<article class="msg msg-${r}" data-key="${r}-${esc(m.ts)}"><div class="msg-meta"><span>${esc(who)}</span><span>${esc(formatMsgTs(m.ts))}</span></div>${body}</article>`);
    }
    if (st.pending && st.pending.id === sel.id) {
      out.push(`<article class="msg msg-user msg-pending"><div class="msg-meta"><span>You</span><span>Sending</span></div><div class="msg-body">${esc(st.pending.text)}</div></article>`);
    }
    if (!out.length && !asking) {
      out.push(`<div class="empty">${sel.caps && sel.caps.read === false ? 'This agent does not share its conversation.'
        : (st.messagesFor === sel.id ? 'No messages yet.' : 'Loading conversation…')}</div>`);
    }
    if (working) out.push('<div class="working"><span class="s-dot"></span>Working</div>');
    return `<div class="msg-list">${out.join('')}</div>`;
  }

  function renderSessionDetail(st) {
    const sel = selectedOf(st) || (st.nodeFilter && st.nodeFilter !== 'all' ? null : needsYou(st.sessions)[0] || st.sessions?.[0]);
    if (!sel) {
      const start = canStart(st.me) ? '<button type="button" class="btn btn-primary" data-action="new-session">New session</button>' : '';
      return `<section class="d-main"><div class="d-main-scroll"><div class="empty">${st.loaded === false ? 'Looking for your agents…' : `<p>No agents are running.</p>${start}`}</div></div></section>`;
    }
    const acts = actionsFor(sel, st.nodes);
    const proj = projectOf(sel, st.projects);
    const terminal = st.desktop && terminalOf(sel);
    const branch = sel.branch ? `<span class="branch" title="${sel.worktree ? 'Isolated worktree' : 'Branch'}">${esc(sel.branch)}${sel.worktree ? ' · worktree' : ''}</span>` : '';
    const views = st.wide
      ? [['diff', 'Changes'], ['docs', 'Docs']].map(([id, lbl]) => `<button type="button" class="btn btn-sm${st.panel === id ? ' active' : ''}" data-action="panel" data-val="${id}" aria-pressed="${st.panel === id}">${lbl}</button>`).join('')
      : '<button type="button" class="btn btn-sm" data-action="tab" data-val="preview">Preview</button>';
    return `<section class="d-main" data-key="${esc(sel.id)}"><div class="d-main-head"><button type="button" class="btn btn-sm back" data-action="back" aria-label="All sessions">‹</button><div class="d-main-head-info">` +
      `<div class="d-main-title"><span class="s-dot ${stateClass(sel)}" title="${esc(STATE_LABEL[sel.state] || sel.state)}"></span><span class="d-name">${esc(sel.title || proj.name)}</span></div>` +
      `<div class="d-main-path" title="${esc(sel.cwd || '')}"><span>${esc(proj.name)}</span>${branch}${vendorTag(sel.vendor)}${remoteTag(sel)}${machineNames(st).size > 1 ? nodeBadge(sel.node) : ''}</div></div>` +
      `<div class="d-main-actions">${renderPorts(sel.ports)}` +
      (terminal ? `<button type="button" class="btn btn-sm" data-action="open-terminal" data-id="${esc(terminal)}">Terminal</button>` : '') +
      (canMove(sel, st.me) ? '<button type="button" class="btn btn-sm" data-action="move" title="Run this session here instead of in its own terminal">Move to Callsheet</button>' : '') +
      (sel.cwd ? '<button type="button" class="btn btn-sm" data-action="handoff" title="Continue this task in another agent">Hand off</button>' : '') +
      `${views}</div></div>` +
      `<div class="d-main-scroll">${renderMessages(st, sel)}${renderPermCard(sel, acts, st)}</div></section>`;
  }

  const BUCKET = { working: 0, idle: 1, error: 2 };

  const projectButton = (p, cls) => `<button type="button" class="${cls}" data-action="open-project" data-id="${esc(p.key)}" data-node="${esc(p.node)}" title="Open project page">${esc(p.name)}</button>`;

  function renderQueue(st) {
    const nf = st.nodeFilter || 'all';
    const raw = Array.isArray(st.sessions) ? st.sessions : [];
    const all = nf === 'all' ? raw : raw.filter((s) => s.node === nf);
    const ny = needsYou(all);
    const names = machineNames(st);
    const pills = [['all', 'All'], ...[...names].map((name) => [name, name === 'pc' ? 'PC' : name === 'mac' ? 'Mac' : name])].map(([k, lbl]) => (
      `<button type="button" class="filter-pill${nf === k ? ' active' : ''}" data-action="filter-node" data-val="${esc(k)}">${esc(lbl)}</button>`
    )).join('');
    const local = canStart(st.me);

    const row = (s, project, named) => {
      const needs = s.state === 'needs_you';
      const sub = needs && s.needs && (s.needs.summary || s.needs.fullCommand || s.needs.tool);
      return `<button type="button" class="s-row ${stateClass(s)}${needs ? ' needs-row' : ''}${s.id === st.selectedId && !st.project ? ' selected' : ''}" data-key="${esc(s.id)}" data-action="select-session" data-id="${esc(s.id)}">` +
        `<span class="s-top"><span class="s-dot" title="${esc(STATE_LABEL[s.state] || s.state || '')}"></span><span class="s-proj">${esc(s.title || project)}</span><span class="s-time">${esc(formatAge(s.updatedAt, s.elapsed, st.now))}</span></span>` +
        `<span class="s-mid">${named ? `<span>${esc(project)}</span>` : ''}${vendorTag(s.vendor)}${remoteTag(s)}${s.worktree ? `<span class="branch">${esc(s.branch)}</span>` : ''}${names.size > 1 ? nodeBadge(s.node) : ''}</span>` +
        (sub ? `<span class="s-sub">${esc(sub)}</span>` : '') + '</button>';
    };

    const turn = yourTurn(all, st.seen, st.now ?? Date.now());
    const groups = new Map();
    for (const p of st.focus ? [] : st.projects || []) {
      if (p.pinned && (nf === 'all' || nf === p.node)) groups.set(p.name.toLowerCase(), { ...p, local: p.node === st.me?.node, rows: [] });
    }
    for (const s of all) {
      if (s.state === 'needs_you' || turn.includes(s)) continue;
      const p = projectOf(s, st.projects);
      const key = p.name.toLowerCase();
      if (!groups.has(key)) groups.set(key, { ...p, local: s.node === st.me?.node, rows: [] });
      groups.get(key).rows.push(s);
    }
    // Busy first, then the latest turn. Busy ones keep a fixed order, so live updates do not shuffle them.
    const turnAt = (s) => (s.state === 'working' ? Infinity : Number(s.updatedAt) || 0);
    const newest = (a, b) => (a === b ? 0 : b - a);
    const latest = (g) => Math.max(0, ...g.rows.map(turnAt));
    const projects = [...groups.values()].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || newest(latest(a), latest(b)) || a.name.localeCompare(b.name)).map((g) => {
      g.rows.sort((a, b) => (BUCKET[a.state] ?? 3) - (BUCKET[b.state] ?? 3) || newest(turnAt(a), turnAt(b)) || String(a.title).localeCompare(String(b.title)) || String(a.id).localeCompare(String(b.id)));
      const add = local && g.local && g.root
        ? `<button type="button" class="group-add" data-action="new-session" data-id="${esc(g.root)}" title="New session in ${esc(g.name)}" aria-label="New session in ${esc(g.name)}">+</button>` : '';
      return `<section class="group" data-key="p-${esc(g.name)}"><div class="group-label">${g.key ? projectButton(g, 'group-name') : `<span>${esc(g.name)}</span>`}${g.pinned ? '<span class="pinned" title="Pinned">●</span>' : ''}${add}</div>${g.rows.map((s) => row(s, g.name)).join('')}</section>`;
    }).join('');
    const urgent = ny.length ? `<section class="group group-urgent" data-key="needs"><div class="group-label urgent"><span>Needs You (${ny.length})</span><button type="button" class="next-need" data-action="next-need" title="Next request (${esc(st.mod || '⌘')}⇧U)">Next</button></div>${ny.map((s) => row(s, projectOf(s, st.projects).name, true)).join('')}</section>` : '';
    const waiting = turn.length ? `<section class="group" data-key="turn"><div class="group-label turn"><span>Your turn (${turn.length})</span><button type="button" class="next-need" data-action="seen-all" title="Move these back to their projects">Clear</button></div>${turn.map((s) => row(s, projectOf(s, st.projects).name, true)).join('')}</section>` : '';

    return `<aside class="d-sidebar"><div class="d-side-head">` +
      (st.wide ? '<strong class="wordmark">CALLSHEET</strong>' : '') +
      (local ? `<button type="button" class="btn btn-primary new-session" data-action="new-session" title="${esc(st.mod || '⌘')}N">New session</button>` : '') +
      (st.wide ? `<button type="button" class="side-search" data-action="palette-open"><span>Search</span><kbd>${esc(st.shortcut || '⌘K')}</kbd></button>` +
        `<button type="button" class="side-projects${st.tab === 'projects' ? ' active' : ''}" data-action="tab" data-val="projects"><span>All projects</span><small>${(st.projects || []).filter((p) => !p.card?.holds).length || ''}</small></button>` : '') +
      (st.focus ? `<button type="button" class="focus-exit" data-action="focus" title="Show all sessions">Only ${esc(st.focus.name)} <span>Show all</span></button>` : '') +
      `<div class="filter-pills" ${names.size < 2 ? 'hidden' : ''} role="group" aria-label="Filter by machine">${pills}</div></div>` +
      `<div class="d-side-list">${urgent}${waiting}${projects}${all.length || st.loaded === false ? '' : '<div class="empty">No agents running.</div>'}</div></aside>`;
  }

  const DIFF_SOURCES = [
    ['last-turn', 'Latest', 'Uncommitted changes, or the last commit when the folder is clean'],
    ['unstaged', 'Unstaged', 'Changes not staged yet'],
    ['staged', 'Staged', 'Changes ready to commit'],
    ['branch', 'Branch', 'Everything on this branch since main'],
  ];
  const MAX_OPEN_LINES = 400;

  function renderPatch(patch) {
    let oldNo = 0;
    let newNo = 0;
    let inHunk = false;
    return String(patch || '').split(/\r?\n/).map((ln) => {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)/.exec(ln);
      if (hunk) {
        oldNo = +hunk[1];
        newNo = +hunk[2];
        inHunk = true;
        return `<div class="diff-hunk">${esc(hunk[3].trim() || `Line ${hunk[2]}`)}</div>`;
      }
      if (!inHunk || ln === '' || ln.startsWith('\\')) return '';
      const kind = ln[0] === '+' ? 'add' : (ln[0] === '-' ? 'del' : 'ctx');
      const no = kind === 'del' ? oldNo++ : newNo++;
      if (kind === 'ctx') oldNo++;
      return `<div class="diff-${kind}"><i>${no}</i><code>${esc(ln.slice(1)) || ' '}</code></div>`;
    }).join('');
  }

  function renderDiff(st) {
    const src = st.diffSource || 'last-turn';
    const sources = DIFF_SOURCES.map(([k, lbl, tip]) => `<button type="button" class="seg${k === src ? ' active' : ''}" data-action="diff-source" data-val="${esc(k)}" title="${esc(tip)}">${esc(lbl)}</button>`).join('');
    const d = st.diff || { files: [] };
    const files = Array.isArray(d.files) ? d.files : [];
    const sum = d.summary || { files: files.length, additions: 0, deletions: 0 };
    let budget = MAX_OPEN_LINES;
    const filesHtml = files.map((f) => {
      const patch = renderPatch(f.patch);
      budget -= String(f.patch || '').split('\n').length;
      const counts = f.additions || f.deletions ? `<span class="plus">+${esc(f.additions || 0)}</span><span class="minus">−${esc(f.deletions || 0)}</span>` : `<span>${esc(f.status || 'modified')}</span>`;
      return `<details class="diff-file" data-key="${esc(f.path)}"${budget > 0 ? ' open' : ''}><summary><span class="diff-path">${esc(f.path)}</span>${counts}` +
        `<button type="button" class="quote" data-action="quote-diff" data-val="${esc(f.path)}" title="Mention this file in your reply">Quote</button></summary>` +
        `<div class="diff-lines">${patch || `<div class="empty">${f.status === 'untracked' ? 'New file, not added to git yet.' : 'No text changes to show.'}</div>`}</div></details>`;
    }).join('');
    const body = st.panelError ? `<div class="empty">${esc(errorText(st.panelError))}</div>`
      : (!st.diff ? '<div class="empty">Loading changes…</div>' : (filesHtml || '<div class="empty">No changes here.</div>'));
    return `<section class="d-main"><div class="d-main-head"><div class="segs">${sources}</div>` +
      `<div class="diff-sum">${esc(sum.files)} file${sum.files === 1 ? '' : 's'} <span class="plus">+${esc(sum.additions)}</span> <span class="minus">−${esc(sum.deletions)}</span></div></div>` +
      `<div class="d-main-scroll">${body}${d.truncated ? '<div class="empty">This diff is too large to show in full.</div>' : ''}</div></section>`;
  }

  function renderDocs(st) {
    if (st.activeDoc) {
      const content = st.activeDoc.content || '';
      const html = mdLib ? mdLib.renderMarkdown(content) : esc(content);
      return `<section class="d-main" data-key="${esc(st.activeDoc.path)}"><div class="d-main-head"><button type="button" class="btn btn-sm" data-action="open-doc" data-id="" data-val="">‹ All docs</button><div class="d-main-path">${esc(baseName(st.activeDoc.path))}</div></div>` +
        `<div class="d-main-scroll"><article class="md-doc">${html || '<p>This document is empty.</p>'}</article></div></section>`;
    }
    const list = (Array.isArray(st.docsList) ? st.docsList : []).map((d) => {
      const p = typeof d === 'string' ? d : (d.path || d.relPath || d.label || '');
      const lbl = typeof d === 'string' ? d : (d.label || d.relPath || p);
      return `<button type="button" class="doc-row" data-action="open-doc" data-id="${esc(p)}" data-val="${esc(p)}">${esc(lbl)}</button>`;
    }).join('');
    return `<section class="d-main" data-key="docs"><div class="d-main-scroll">${st.panelError ? `<div class="empty">${esc(errorText(st.panelError))}</div>` : (list || '<div class="empty">No Markdown documents in this project.</div>')}</div></section>`;
  }

  // Beside the conversation on a wide screen, so you can read both.
  function renderPanel(st) {
    if (!st.panel || !selectedOf(st)) return '';
    const tabs = [['diff', 'Changes'], ['docs', 'Docs']].map(([id, lbl]) => `<button type="button" class="panel-tab${st.panel === id ? ' active' : ''}" data-action="panel-tab" data-val="${id}">${lbl}</button>`).join('');
    return `<aside class="d-panel" data-key="${esc(st.panel)}"><div class="panel-tabs">${tabs}<button type="button" class="panel-x" data-action="panel" data-val="${esc(st.panel)}" aria-label="Close panel">×</button></div>${st.panel === 'diff' ? renderDiff(st) : renderDocs(st)}</aside>`;
  }

  function renderPreview(st) {
    const pv = st.preview || {};
    const sel = selectedOf(st);
    const b64 = String(pv.pngBase64 || pv.imageBase64 || pv.png || '').replace(/^data:image\/png;base64,/i, '');
    const imgHtml = b64 ? `<img class="preview-img" src="data:image/png;base64,${esc(b64)}" alt="Live browser preview">` : '<div class="empty">Open a page in the desktop browser to see it here.</div>';
    const errs = Array.isArray(pv.consoleErrors) ? pv.consoleErrors : (Array.isArray(pv.errors) ? pv.errors : []);
    const errList = errs.map((e) => `<div class="console-row">${esc(typeof e === 'string' ? e : (e.text || e.message || JSON.stringify(e)))}</div>`).join('');
    const ports = (sel && sel.ports && sel.ports.length) ? sel.ports : (pv.ports || st.ports || []);
    return `<section class="d-main"><div class="d-main-head"><div class="d-main-head-info"><div class="d-main-title">Preview</div><div class="d-main-path">${esc(pv.url || '')}</div></div>` +
      `<div class="d-main-actions">${renderPorts(ports)}<button type="button" class="btn btn-sm" data-action="preview-refresh">Refresh</button></div></div>` +
      `<div class="d-main-scroll">${imgHtml}${errs.length ? `<section class="card"><h3>Console errors (${errs.length})</h3>${errList}</section>` : ''}</div></section>`;
  }

  // Every project an agent worked in, the ones that wait for you first.
  function renderProjects(st) {
    const sessions = Array.isArray(st.sessions) ? st.sessions : [];
    const now = st.now ?? Date.now();
    const turn = new Set(yourTurn(sessions, st.seen, now).map((s) => s.id));
    const many = new Set((st.projects || []).map((p) => p?.node)).size > 1;
    const DAY = 24 * 3600000;
    const items = (st.projects || []).filter((p) => p && !p.card?.holds).map((p) => {
      const live = sessions.filter((s) => { const q = projectOf(s, st.projects); return q.key === p.key && q.node === p.node; });
      const at = Math.max(p.card?.at || p.lastOpenedAt || 0, ...live.map((s) => Number(s.updatedAt) || 0));
      const rank = live.some((s) => s.state === 'needs_you') ? 0 : live.some((s) => turn.has(s.id)) ? 1 : live.some((s) => s.state === 'working') ? 2 : now - at < 7 * DAY ? 3 : 4;
      return { p, at, rank };
    }).sort((a, b) => a.rank - b.rank || b.at - a.at || a.p.name.localeCompare(b.p.name));
    const line = (label, text) => (text ? `<span class="proj-line"><b>${label}</b><span>${esc(text)}</span></span>` : '');
    const row = ({ p, at }) => {
      const c = p.card || {};
      return `<button type="button" class="proj-row" data-key="${esc(p.node)}-${esc(p.key)}" data-action="open-project" data-id="${esc(p.key)}" data-node="${esc(p.node)}">` +
        `<span class="proj-row-head"><strong>${esc(p.name)}</strong>${p.pinned ? '<span class="pinned" title="Pinned">●</span>' : ''}${c.last ? vendorTag(c.last.vendor) : ''}${many ? nodeBadge(p.node) : ''}<small>${at ? `${esc(formatAge(at, '', now))} ago` : ''}</small></span>` +
        `<span class="proj-about">${esc(c.about || 'No description in this folder yet.')}</span>` +
        line('Last', c.last?.answer || c.last?.asked) + line('Next', c.next) + '</button>';
    };
    const groups = ['Needs you', 'Your turn', 'Working now', 'This week', 'Earlier'].map((title, rank) => {
      const rows = items.filter((i) => i.rank === rank);
      return rows.length ? `<section class="proj-group" data-key="g${rank}"><h3>${title} (${rows.length})</h3>${rows.map(row).join('')}</section>` : '';
    }).join('');
    return `<section class="d-main" data-key="projects"><div class="d-main-head"><div class="d-main-title">Projects</div></div><div class="d-main-scroll"><div class="projects">${groups || '<div class="empty">Projects appear here once an agent works in them.</div>'}</div></div></section>`;
  }

  // Where a project stands: the next step from its notes, then what is still open.
  function renderProjectHome(st) {
    const p = (st.projects || []).find((x) => x.key === st.project.key && x.node === st.project.node) || st.home?.project;
    if (!p) return '<section class="d-main"><div class="d-main-scroll"><div class="empty">Loading project…</div></div></section>';
    const h = st.home;
    const live = (st.sessions || []).filter((s) => { const q = projectOf(s, st.projects); return q.key === p.key && q.node === p.node; });
    const here = canStart(st.me) && !st.nodes?.some((n) => n.name === p.node && n.ok === false);
    const item = (attrs, title, hint) => `<button type="button" class="home-row" ${attrs}><span>${title}</span><small>${esc(hint || '')}</small></button>`;
    const section = (title, body) => (body ? `<section class="home-part"><h3>${title}</h3>${body}</section>` : '');
    const c = p.card || {};
    const story = section('What it is', c.about ? `<p>${esc(c.about)}</p>` : '') +
      section('Last time', c.last && (c.last.asked || c.last.answer) ? `${c.last.asked ? `<p class="home-asked">You asked: ${esc(c.last.asked)}</p>` : ''}${c.last.answer ? `<p>${esc(c.last.answer)}</p>` : ''}<p><small>${esc(VENDORS[vendorKey(c.last.vendor)] || c.last.vendor)}, ${esc(formatAge(c.last.at, '', st.now))} ago</small></p>` : '');
    const parts = !h ? (st.panelError ? `<div class="empty">${esc(errorText(st.panelError))}</div>` : '<div class="empty">Reading the project…</div>') :
      section('Next step', h.next ? `<div class="home-next md-doc">${mdLib ? mdLib.renderMarkdown(h.next.text) : esc(h.next.text)}</div><div class="home-foot"><small>From ${esc(h.next.from)}, changed ${esc(formatAge(h.next.updatedAt, '', st.now))} ago</small>${here ? '<button type="button" class="btn btn-sm" data-action="start-next">Start an agent on this</button>' : ''}</div>` : '') +
      section('Agents', live.map((s) => item(`data-action="select-session" data-id="${esc(s.id)}"`, `<i class="s-dot ${stateClass(s)}"></i>${esc(s.title || 'Session')}`, `${VENDORS[vendorKey(s.vendor)] || s.vendor} · ${STATE_LABEL[s.state] || s.state}`)).join('')) +
      section('Git', h.git ? `<p>${h.git.changes ? `<b>${esc(h.git.changes)} unsaved change${h.git.changes === 1 ? '' : 's'}</b> on` : 'No unsaved changes on'} <span class="branch">${esc(h.git.branch)}</span></p>${h.git.commit ? `<p><small>Last commit ${esc(formatAge(h.git.commit.ts, '', st.now))} ago: ${esc(h.git.commit.subject)}</small></p>` : ''}` : '<p>This folder is not a git repository.</p>') +
      section('Open issues', (h.issues || []).map((i) => `<div class="home-row"><span>${esc(i.title)}</span><small>${esc(i.id)}</small></div>`).join('')) +
      section('Notes', (h.notes || []).map((n) => `<button type="button" class="btn btn-sm" data-action="open-doc" data-id="${esc(n.path)}" data-val="${esc(n.path)}" data-node="${esc(p.node)}">${esc(n.label)}</button>`).join(' ')) +
      section('Recent sessions', (h.recent || []).map((r) => {
        const hint = `${VENDORS[vendorKey(r.vendor)] || r.vendor} · ${formatAge(r.updatedAt, '', st.now)} ago`;
        return st.me?.role === 'local' && p.node === st.me.node
          ? item(`data-action="resume-session" data-id="${esc(r.sessionId)}" data-val="${esc(r.vendor)}" data-cwd="${esc(r.cwd)}" data-node="${esc(p.node)}" title="Continue this session here"`, esc(r.title), hint)
          : `<div class="home-row"><span>${esc(r.title)}</span><small>${esc(hint)}</small></div>`;
      }).join(''));
    return `<section class="d-main" data-key="home-${esc(p.node)}-${esc(p.key)}"><div class="d-main-head"><button type="button" class="btn btn-sm back" data-action="back" aria-label="All sessions">‹</button><div class="d-main-head-info">` +
      `<div class="d-main-title"><span class="d-name">${esc(p.name)}</span></div><div class="d-main-path" title="${esc(p.root)}"><span>${esc(p.root)}</span>${machineNames(st).size > 1 ? nodeBadge(p.node) : ''}</div></div>` +
      `<div class="d-main-actions"><button type="button" class="btn btn-sm${p.pinned ? ' active' : ''}" data-action="pin" aria-pressed="${Boolean(p.pinned)}">${p.pinned ? 'Pinned' : 'Pin'}</button>` +
      (here ? `<button type="button" class="btn btn-sm btn-primary" data-action="new-session" data-id="${esc(p.root)}" data-node="${esc(p.node)}">New session</button>` : '') +
      `</div></div><div class="d-main-scroll"><div class="home">${story}${parts}</div></div></section>`;
  }

  function renderMain(state) {
    const st = state || {};
    const tab = st.tab || 'needs';
    if (tab === 'pair') {
      return `<section class="d-main"><div class="d-main-scroll"><form class="pair-box" data-action="pair"><h2>Pair this device</h2><p>On the computer, open Callsheet and choose <b>Devices</b> to get a code.</p>` +
        `<div class="pair-field"><label for="pair-code">Pairing code</label><input id="pair-code" name="code" type="text" autocomplete="one-time-code" autocapitalize="characters" value="${esc(st.pairCode || '')}" required></div>` +
        `<div class="pair-field"><label for="pair-name">Device name</label><input id="pair-name" name="name" type="text" value="${esc(st.deviceName || '')}" required></div>` +
        `<button type="submit" class="btn btn-primary">Pair</button></form></div></section>`;
    }
    if (tab === 'projects') return (st.wide ? renderQueue(st) : '') + renderProjects(st);
    if (tab === 'diff') return renderDiff(st);
    if (tab === 'docs') return renderDocs(st);
    if (tab === 'preview') return renderPreview(st);
    if (st.project) return renderQueue(st) + renderProjectHome(st) + (st.wide && st.panel === 'docs' ? renderPanel(st) : '');
    return renderQueue(st) + renderSessionDetail(st) + (st.wide ? renderPanel(st) : '');
  }

  function renderResults(state) {
    const st = state || {};
    const raw = st.searchResults;
    const items = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.items) ? raw.items : []);
    const needle = String(st.searchQuery || '').trim().toLowerCase();
    const result = (attrs, kind, title, hint) => `<button type="button" class="result" ${attrs}><span class="result-kind">${esc(kind)}</span><span class="result-title">${esc(title)}</span><span class="result-hint">${esc(hint || '')}</span></button>`;
    const live = (st.sessions || []).filter((s) => [s.title, s.vendor, s.cwd, s.node, s.branch, s.needs?.summary]
      .some((text) => text && text.toLowerCase().includes(needle))).slice(0, 10)
      .map((s) => result(`data-action="select-session" data-id="${esc(s.id)}"`, STATE_LABEL[s.state] || 'Session', s.title || s.cwd || s.id, projectOf(s, st.projects).name));
    const commands = [
      ...(canStart(st.me) ? [['new-session', 'New session', (st.mod || '⌘') + 'N']] : []),
      ['briefing', 'Briefing', 'What happened while you were away'],
      ...(selectedOf(st)?.cwd ? [['focus', st.focus ? 'Show all sessions' : 'Show only this project', '']] : []),
    ].filter(([, title]) => title.toLowerCase().includes(needle)).map(([action, title, hint]) => result(`data-action="${action}"`, 'Command', title, hint));
    const projects = (st.projects || []).filter((p) => p.name.toLowerCase().includes(needle)).slice(0, needle ? 5 : 0)
      .map((p) => result(`data-action="open-project" data-id="${esc(p.key)}" data-node="${esc(p.node)}"`, 'Project', p.name, p.node));
    const rows = items.map((it) => {
      if (it.kind === 'note' || it.kind === 'doc' || it.kind === 'vault' || it.path) {
        const p = it.path || it.id || '';
        return result(`data-action="open-doc" data-id="${esc(p)}" data-val="${esc(p)}" data-node="${esc(it.node)}"`, 'Note', it.title || it.label || p, '');
      }
      const sid = it.sessionId || it.id || '';
      return result(`data-action="resume-session" data-id="${esc(sid)}" data-val="${esc(it.vendor || '')}" data-cwd="${esc(it.cwd)}" data-node="${esc(it.node)}"`, 'Resume', it.title || it.snippet || sid, [VENDORS[vendorKey(it.vendor)], baseName(it.cwd)].filter(Boolean).join(' · '));
    });
    return [...live, ...projects, ...commands, ...rows].join('') || '<div class="empty">Nothing matches.</div>';
  }

  function renderPalette(st = {}) {
    return `<div class="palette-box" role="dialog" aria-label="Search"><input class="palette-input" type="search" name="q" data-action="palette-search" value="${esc(st.searchQuery || '')}" placeholder="Search sessions, history, notes and commands"><div class="palette-results">${renderResults(st)}</div></div>`;
  }

  function renderTabbar(state) {
    const st = state || {};
    const count = needsYou(st.sessions).length;
    return [['sessions', count ? `Sessions (${count})` : 'Sessions'], ['projects', 'Projects'], ['diff', 'Changes'], ['docs', 'Docs']]
      .map(([id, lbl]) => `<button type="button" class="tab${(st.tab === 'needs' ? 'sessions' : st.tab) === id ? ' active' : ''}" data-action="tab" data-val="${esc(id)}">${esc(lbl)}</button>`)
      .join('');
  }

  const api = { esc, errorText, canStart, hasScreen, needsYou, yourTurn, ready, matchProject, mergeProjects, projectOf, terminalOf, actionsFor, composerModel, renderTop, renderMain, renderQueue, renderSessionDetail, renderPalette, renderResults, renderTabbar };
  if (typeof module === 'object') module.exports = api; else window.CSView = api;
})();
