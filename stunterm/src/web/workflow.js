(function () {
  'use strict';

  const names = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode', llh: 'LLH' };
  const tasks = {
    build: ['Build or debug', 'codex'],
    plan: ['Plan or review', 'claude'],
    design: ['Interface design', 'agy'],
    refactor: ['Refactor', 'opencode'],
  };
  const label = v => Object.hasOwn(names, v) ? names[v] : v;

  function projectFocus(session, projects, view) {
    if (!session?.cwd) return null;
    const p = view.matchProject(session, projects);
    const places = p && view.mergeProjects(projects).find(g =>
      g.places.some(place => place.node === p.node && place.root === p.root))?.places;
    return { name: p?.name || session.cwd.split(/[\\/]/).filter(Boolean).pop() || session.cwd,
      places: places || [{ root: session.cwd, node: session.node }] };
  }

  function inFocus(sessions, focus, matchProject) {
    return sessions.filter(s => s.state === 'needs_you' || s.state === 'error' || matchProject(s, focus.places));
  }

  function taskType(text) {
    if (/\b(review|plan|audit|architect\w*|explain)\b/i.test(text)) return 'plan';
    if (/\b(ux|ui|css|design|layout|frontend)\b/i.test(text)) return 'design';
    return /\brefactor/i.test(text) ? 'refactor' : 'build';
  }

  function capacity(q, now) {
    if (!q || q.expires <= now || !Number.isFinite(q.measuredAt)) return { note: 'quota unknown' };
    const age = Math.max(0, Math.floor((now - q.measuredAt) / 60000));
    const suffix = q.snapshot ? ` · snapshot ${age}m ago` : '';
    if (age >= 5) return { note: 'quota stale' + suffix };
    if (q.blocked) return { note: 'blocked' + suffix, blocked: true };
    if (!Number.isFinite(q.remaining)) return { note: 'quota unknown' + suffix };
    return { note: q.remaining + '% left' + suffix, remaining: q.remaining };
  }

  // Prefer switching tools, then task fit. Deprioritize windows below 10%.
  function recommend(options, task, source, quotas, now = Date.now()) {
    return options.map(o => {
      const c = capacity(quotas?.[o.vendor], now);
      const preferred = o.vendor === tasks[task][1];
      const score = (preferred ? 40 : 0) + (source !== o.vendor ? 75 : 0)
        + (c.remaining == null ? 0 : c.remaining < 10 ? -80 : 10 + c.remaining / 5);
      return { ...o, ...c, score, preferred };
    }).sort((a, b) => Number(!!a.blocked) - Number(!!b.blocked) || b.score - a.score);
  }

  function destinations(s, state, draft) {
    const allowed = new Set(draft.targets);
    const options = state.sessions.filter(d => allowed.has(d.id) && d.node === s.node && d.cwd === s.cwd &&
      d.state === 'idle' && d.caps?.send)
      .map(d => ({ vendor: d.vendor, target: d.id, title: `${label(d.vendor)} · ${d.title || d.id} · ${d.id.split('~').pop().slice(-6)}` }));
    if (draft.canLaunch && state.me.role === 'local' && state.me.node === s.node) {
      for (const vendor of Object.keys(names)) options.push({ vendor, title: 'New ' + label(vendor) });
    }
    return options;
  }

  function previousEvening(now = new Date()) {
    const since = new Date(now);
    since.setHours(18, 0, 0, 0);
    if (since >= now) since.setDate(since.getDate() - 1);
    return +since;
  }

  function digest(data, sessions, esc) {
    const offline = (data.nodes || []).filter(n => !n.ok).map(n => n.name);
    const events = [...data.events].sort((a, b) => b.ts - a.ts);
    const live = new Set(sessions.filter(s => !offline.includes(s.node)).map(s => s.id));
    const needs = sessions.filter(s => live.has(s.id) && ['needs_you', 'error'].includes(s.state))
      .map(s => ({ ...s, session: s.id, ts: s.needs?.since || s.updatedAt, info: s.needs?.summary || s.state }));
    function row(e) {
      const time = new Date(e.ts).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
      const active = live.has(e.session);
      const tag = active ? 'button' : 'div';
      return `<${tag} class="wf-row" ${active ? 'data-session="' + esc(e.session) + '"' : ''}>
        <span><b>${esc(e.title || e.cwd || e.vendor)}</b> · ${esc(label(e.vendor))} · ${esc(e.node)}
        ${e.info ? '<small>' + esc(e.info) + '</small>' : ''}</span><time>${esc(time)}${active ? ' ↗' : ''}</time></${tag}>`;
    }
    const groups = [['Needs you now', needs], ...Object.entries({
      failed: 'Failed runs', finished: 'Finished runs', review: 'Agent stopped for review', handoff: 'Handoffs', ended: 'Sessions ended',
    }).map(([kind, title]) => [title, events.filter(e => e.kind === kind)])];
    const sections = groups.filter(([, rows]) => rows.length).map(([title, rows]) =>
      `<section><h3>${title} <span>${rows.length}</span></h3>${rows.slice(0, 6).map(row).join('')}
      ${rows.length > 6 ? `<details><summary>Show ${rows.length - 6} more</summary>${rows.slice(6).map(row).join('')}</details>` : ''}</section>`);
    const missing = offline.length ? `<p>Offline · ${esc(offline.join(', '))}. Activity may be missing.</p>` : '';
    return missing + (sections.join('') || '<p>No recorded activity for this period.</p>');
  }

  // Folders on this machine: where agents run now, then registered projects.
  function startPlaces(state, view, first) {
    const places = new Map();
    for (const s of state.sessions) {
      const p = view.projectOf(s, state.projects);
      if (s.node === state.me.node && p.root) places.set(p.root, p.name);
    }
    for (const p of state.projects) if (p.node === state.me.node) places.set(p.root, p.name);
    if (first && !places.has(first)) places.set(first, first.split(/[\\/]/).filter(Boolean).pop() || first);
    const here = [...places].map(([root, name]) => ({ root, name }))
      .sort((a, b) => Number(b.root === first) - Number(a.root === first) || a.name.localeCompare(b.name));
    // Other linked computers start agents in the projects they already know.
    const online = new Set((state.nodes || []).filter((n) => n.ok && n.name !== state.me.node).map((n) => n.name));
    return here.concat(state.projects.filter((p) => online.has(p.node)).map((p) => ({ root: p.root, name: `${p.name} · ${p.node}`, node: p.node })));
  }

  function branchName(prompt, now = new Date()) {
    const words = prompt.toLowerCase().normalize('NFKD').replace(/[^a-z0-9\s-]/g, '').split(/[\s-]+/).filter(Boolean).slice(0, 5).join('-').slice(0, 48);
    return 'agent/' + (words || now.toISOString().slice(0, 16).replace(/[T:]/g, '-'));
  }

  function createPanel({ document, windowObj, appEl, api, state, view, openSession, refresh, onResume, onStarted }) {
    if (!document.createElement) return null;
    const dialog = document.createElement('dialog');
    const esc = view.esc;
    dialog.className = 'cs-workflow';
    dialog.setAttribute('aria-labelledby', 'wf-title');
    appEl.appendChild(dialog);
    const find = sel => dialog.querySelector(sel);
    let revision = 0;
    function close() { dialog.close(); }
    dialog.addEventListener('close', () => { if (!dialog.open) { revision++; dialog.replaceChildren(); } });
    dialog.addEventListener('click', e => {
      if (e.target.closest('[data-close]')) close();
      const id = e.target.closest('[data-session]')?.dataset.session;
      if (id) { close(); openSession(id); }
    });
    function show(title, controls = '') {
      dialog.innerHTML = `<header><h2 id="wf-title">${title}</h2>${controls}<button class="btn btn-sm" data-close>Close</button></header>
        <div class="wf-content" aria-live="polite">Loading…</div>`;
      dialog.showModal();
    }
    function fail(e) {
      find('.wf-content').textContent = view.errorText(e.code || e.message);
    }

    async function briefing() {
      show('Morning briefing', `<select aria-label="Period"><option value="0">Since 6 pm</option>
        <option value="24">Last 24 hours</option><option value="168">Last 7 days</option></select>`);
      const period = find('select');
      async function load() {
        const rev = ++revision;
        const since = +period.value ? Date.now() - period.value * 3600000 : previousEvening();
        try {
          const data = await api.briefing(since);
          if (rev !== revision || !dialog.open) return;
          find('.wf-content').innerHTML = digest(data, state.sessions, esc) +
            '<small>Recent worker runs and Callsheet events · ' + esc(new Date(since).toLocaleString()) + ' onwards</small>';
        } catch (e) { if (rev === revision && dialog.open) fail(e); }
      }
      period.onchange = load;
      await load();
    }

    async function launch(folder, { text = '', node } = {}) {
      if (dialog.open) return;
      show('New session');
      const places = startPlaces(state, view, node && node !== state.me.node ? undefined : folder);
      const quotas = state.telemetry?.[state.me.node]?.quotas;
      let preferred = Object.keys(names)[0];
      try { preferred = windowObj.localStorage.getItem('cs-agent') || preferred; } catch { /* storage is optional */ }
      find('.wf-content').innerHTML = `<form class="launch">
        <textarea name="prompt" maxlength="8000" rows="5" aria-label="Task" placeholder="What should the agent do?"></textarea>
        <div class="agents" role="radiogroup" aria-label="Agent">${Object.keys(names).map(v => {
          const c = capacity(quotas?.[v], Date.now());
          return `<label class="agent"><input type="radio" name="agent" value="${v}"${v === preferred ? ' checked' : ''}><b>${names[v]}</b>
            ${c.blocked ? '<small>Limit reached</small>' : c.remaining == null ? '' : `<small>${c.remaining}% left</small>`}</label>`;
        }).join('')}</div>
        <div class="launch-row"><label>Project<select name="folder">${places.map(p => `<option value="${esc(p.root)}" data-node="${esc(p.node || '')}"${p.node === node && p.root === folder ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
          ${windowObj.stunterm?.pickFolder ? '<button type="button" class="btn" name="pick">Choose folder</button>' : ''}</div>
        <label class="isolate"><input type="checkbox" name="isolate"> <span>Work in an isolated copy<small></small></span></label>
        <label class="launch-branch" hidden>Branch<input name="branch" maxlength="100" spellcheck="false"></label>
        <footer><span role="status"></span><button type="submit" class="btn btn-primary">Start session</button></footer></form>`;
      const form = find('form');
      const { prompt, folder: select, isolate, branch, pick } = form.elements;
      const hint = find('.isolate small');
      const status = find('[role=status]');
      let named = false;
      prompt.value = text;
      const nodeOf = () => select.selectedOptions[0]?.dataset.node || state.me.node;
      function place() {
        const busy = state.sessions.filter(s => s.node === nodeOf() && (s.root || s.cwd) === select.value && ['working', 'needs_you'].includes(s.state)).length;
        isolate.checked = busy > 0;
        hint.textContent = (busy ? 'Another agent is busy in this project. ' : '') + 'Uses a new git branch in its own folder, so agents never overwrite each other.';
        toggle();
      }
      function toggle() {
        find('.launch-branch').hidden = !isolate.checked;
        if (!named) branch.value = branchName(prompt.value);
      }
      select.onchange = place;
      isolate.onchange = prompt.oninput = toggle;
      branch.oninput = () => { named = Boolean(branch.value); };
      prompt.onkeydown = e => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); } };
      if (pick) pick.onclick = async () => {
        const root = await windowObj.stunterm.pickFolder();
        if (!root) return;
        if (![...select.options].some(o => o.value === root)) select.add(new windowObj.Option(root.split(/[\\/]/).filter(Boolean).pop(), root));
        select.value = root;
        place();
      };
      form.onsubmit = async e => {
        e.preventDefault();
        e.stopPropagation();
        if (!select.value) { status.textContent = 'Choose a folder first.'; return; }
        const vendor = form.elements.agent.value;
        const button = find('[type=submit]');
        button.disabled = true;
        status.textContent = 'Starting…';
        try {
          const result = await api.startSession({ cwd: select.value, vendor, ...(nodeOf() !== state.me.node ? { node: nodeOf() } : {}), prompt: prompt.value.trim(), ...(isolate.checked ? { branch: branch.value.trim() } : {}) });
          try { windowObj.localStorage.setItem('cs-agent', vendor); } catch { /* storage is optional */ }
          close();
          await onStarted(result.id);
        } catch (err) {
          button.disabled = false;
          status.textContent = view.errorText(err.code || err.message);
        }
      };
      place();
      prompt.focus();
    }

    // The phone scans one code. Another computer needs an address and a code each way.
    async function connect() {
      if (dialog.open) return;
      show('Devices');
      const rev = ++revision;
      find('.wf-content').innerHTML = `<section class="connect"><h3>Your phone</h3>
        <p class="wf-text">Your phone needs the Tailscale app, signed in to the same account as this computer. Only your account can open the address.</p>
        <div class="connect-out"></div><button type="button" class="btn btn-primary" name="phone">Connect phone</button></section>
        <section class="connect"><h3>Another computer</h3>
        <p class="wf-text">Install Callsheet and Tailscale there. On that computer, choose <b>Show address and code</b>. Then enter them here. Do the same in the other direction if you want to see this computer there.</p>
        <form class="launch-row"><label>Address<input name="url" placeholder="https://…" spellcheck="false" required></label><label>Code<input name="code" maxlength="12" spellcheck="false" required></label><button type="submit" class="btn">Add</button></form>
        <div class="connect-out"></div><button type="button" class="btn" name="computer">Show address and code</button></section>
        <footer><span role="status"></span></footer>`;
      const [phoneOut, computerOut] = dialog.querySelectorAll('.connect-out');
      const status = find('[role=status]');
      const attempt = async (button, busy, fn) => {
        button.disabled = true;
        status.textContent = busy;
        try { const done = await fn(); if (rev === revision) status.textContent = done || ''; }
        catch (err) { if (rev === revision) status.textContent = view.errorText(err.code || err.message); }
        button.disabled = false;
      };
      const details = ({ url, code, qr }) => `${qr ? `<img class="qr" alt="QR code for your phone" src="data:image/png;base64,${esc(qr)}">` : ''}<p class="wf-text">Address<br><code>${esc(url)}</code></p><p class="wf-text">Code<br><code class="pair-code">${esc(code)}</code></p><small>The code works once, for 5 minutes.</small>`;
      find('[name=phone]').onclick = e => attempt(e.currentTarget, 'Opening the address…', async () => {
        const info = await api.connect('device');
        phoneOut.innerHTML = details(info);
        return info.qr ? 'Scan the code with your phone camera.' : 'Open the address on your phone.';
      });
      find('[name=computer]').onclick = e => attempt(e.currentTarget, 'Opening the address…', async () => { computerOut.innerHTML = details(await api.connect('peer')); });
      const form = find('form');
      form.onsubmit = e => {
        e.preventDefault();
        e.stopPropagation();
        attempt(form.querySelector('button'), 'Connecting…', async () => {
          const { name } = await api.addPeer(form.elements.url.value, form.elements.code.value);
          form.reset();
          await refresh();
          return `${name} is linked.`;
        });
      };
    }

    function move(session) {
      if (dialog.open) return;
      show('Move to Callsheet');
      find('.wf-content').innerHTML = `<p class="wf-text">This closes <b>${esc(session.title)}</b> in its own terminal and opens the same conversation here, in herdr-core.
        It then keeps running when you close Callsheet.</p>
        <p class="wf-text">Lost in the move: text you typed there but did not send, and options you started it with, such as extra MCP servers.</p>
        <footer><span role="status"></span><button type="button" class="btn btn-primary">Move session</button></footer>`;
      const button = find('footer button');
      const status = find('[role=status]');
      button.onclick = async () => {
        button.disabled = true;
        status.textContent = 'Moving…';
        try {
          const result = await api.moveSession(session.id);
          close();
          await onStarted(result.id);
        } catch (err) {
          button.disabled = false;
          status.textContent = view.errorText(err.code || err.message);
        }
      };
      button.focus();
    }

    async function handoff(source) {
      show('Hand off from ' + esc(label(source.vendor)));
      const rev = ++revision;
      let draft;
      try { draft = await api.handoff(source.id); }
      catch (e) { if (rev === revision && dialog.open) fail(e); return; }
      if (rev !== revision || !dialog.open) return;
      const options = destinations(source, state, draft);
      const history = draft.history.slice().reverse().map(h => label(h.from) + ' → ' + label(h.to)).join(' · ');
      find('.wf-content').innerHTML = `<small>${esc(source.node)} · ${esc(draft.cwd)}</small>
        ${history ? '<small>Earlier · ' + esc(history) + '</small>' : ''}
        <div class="wf-fields">
          <label>Task<select name="task">${Object.entries(tasks).map(([key, [title]]) => `<option value="${key}">${title}</option>`).join('')}</select></label>
          <label>Destination<select name="destination"></select></label>
        </div>
        <p class="wf-hint"></p>
        ${draft.cards.length ? `<select name="issue" aria-label="Add issue"><option value="">Add an in-progress issue…</option>
          ${draft.cards.map((c, i) => `<option value="${i}">${esc(c.split('\n')[0])}</option>`).join('')}</select>` : ''}
        <label>Review and edit the handoff
          <textarea maxlength="7800" spellcheck="false">${esc(draft.text)}</textarea>
        </label>
        <small>${draft.hasMessages ? '' : 'No chat history available. Add the task details. '}
        Remove sensitive details. The original session stays open.${source.state === 'working' ? ' It may still be editing files.' : ''} Sent notes are saved on ${esc(source.node)}.</small>
        <footer><span role="status"></span><button class="btn" name="copy">Copy</button>
        <button class="btn btn-primary" name="send" disabled>Send</button></footer>`;
      const task = find('[name=task]');
      const dest = find('[name=destination]');
      const text = find('textarea');
      const send = find('[name=send]');
      const status = find('[role=status]');
      const issue = find('[name=issue]');
      task.value = taskType(draft.text.split('\nTask\n')[1]?.split('\n\n')[0] || source.title);
      if (issue) issue.onchange = () => {
        if (issue.value === '') return;
        const next = text.value + '\n\nIn progress\n' + draft.cards[+issue.value];
        if (next.length <= text.maxLength) { text.value = next; status.textContent = ''; }
        else status.textContent = 'Shorten the draft to add this issue.';
        issue.value = '';
      };
      let ranked;
      function select() {
        const o = ranked[dest.selectedIndex];
        send.disabled = !o || !!o.blocked || text.readOnly || !text.value.trim();
        send.textContent = !o || o.target ? 'Send handoff' : 'Start ' + label(o.vendor);
      }
      function rank() {
        ranked = recommend(options, task.value, source.vendor, state.telemetry?.[source.node]?.quotas);
        const best = ranked[0];
        dest.disabled = !best;
        dest.innerHTML = ranked.map(o => `<option>${esc(o.title)} · ${esc(o.note)}</option>`).join('') || '<option>Copy only</option>';
        find('.wf-hint').textContent = !best ? 'No idle agent in this folder. Copy the notes or launch from the host desktop.'
          : best.blocked ? 'All measured destinations are blocked. Copy the notes to continue later.'
          : 'Suggested · ' + label(best.vendor) + ' · ' + (best.preferred ? tasks[task.value][0] : 'Alternate agent') + ' · ' + best.note;
        select();
      }
      task.onchange = rank;
      dest.onchange = text.oninput = select;
      rank();
      find('[name=copy]').onclick = async () => {
        try { await windowObj.navigator.clipboard.writeText(text.value); status.textContent = 'Copied'; }
        catch { text.select(); status.textContent = 'Press Copy on your device.'; }
      };
      send.onclick = async () => {
        const o = ranked[dest.selectedIndex];
        if (send.disabled || !o) return;
        send.disabled = dest.disabled = task.disabled = text.readOnly = true;
        if (issue) issue.disabled = true;
        status.textContent = 'Sending…';
        let result;
        try {
          result = await api.transfer({ id: draft.id, node: source.node, target: o.target, vendor: o.vendor, text: text.value }, !o.target);
        } catch (e) {
          status.textContent = (e.code || 'Delivery uncertain') + ' · Check the destination before retrying.';
          return;
        }
        if (rev !== revision || !dialog.open) return;
        close();
        if (!o.target && onResume && result.id.includes('~hc~')) return onResume(result.id);
        await refresh();
        if (state.sessions.some(s => s.id === result.id)) await openSession(result.id);
      };
    }
    return { close, handoff, briefing, launch, connect, move, get open() { return dialog.open; }, destroy() { dialog.remove(); } };
  }

  const api = { createPanel, projectFocus, inFocus, recommend, taskType, destinations, previousEvening, digest, startPlaces, branchName };
  if (typeof module === 'object') module.exports = api;
  else window.CSWorkflow = api;
})();
