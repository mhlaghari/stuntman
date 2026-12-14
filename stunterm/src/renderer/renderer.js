'use strict';

const topbar = document.createElement('div');
topbar.id = 'topbar';
topbar.hidden = true;

const content = document.createElement('div');
content.id = 'content';

const sidebar = document.createElement('div');
sidebar.id = 'sidebar';

const main = document.createElement('div');
main.id = 'main';
main.textContent = 'Pick a terminal';

content.appendChild(sidebar);
content.appendChild(main);
document.body.appendChild(topbar);
document.body.appendChild(content);

function render(state) {
  const s = state || {};
  const connected = Boolean(s.connected);
  if (connected) {
    topbar.hidden = true;
    topbar.textContent = '';
  } else {
    topbar.hidden = false;
    topbar.textContent = 'herdr is not connected: ' + (s.error || '');
  }
  sidebar.textContent = '';
  const projects = Array.isArray(s.projects) ? s.projects : [];
  for (const project of projects) {
    const header = document.createElement('div');
    header.className = 'project';
    header.textContent = project.name;
    sidebar.appendChild(header);
    for (const terminal of project.terminals) {
      let className = 'row';
      if (!connected) className += ' grey';
      if (terminal.state === 'blocked') className += ' blocked';
      const row = document.createElement('div');
      row.className = className;
      const head = document.createElement('div');
      head.className = 'head';
      const label = document.createElement('span');
      label.className = 'label';
      label.textContent = terminal.label;
      head.appendChild(label);
      const stateWord = document.createElement('span');
      stateWord.className = 'state';
      stateWord.textContent = terminal.state;
      head.appendChild(stateWord);
      row.appendChild(head);
      if (terminal.note) {
        const note = document.createElement('div');
        note.className = 'note';
        note.textContent = terminal.note;
        row.appendChild(note);
      }
      sidebar.appendChild(row);
    }
  }
}

window.stunterm.onState(render);