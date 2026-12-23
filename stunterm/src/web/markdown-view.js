(function () {
  'use strict';

  function esc(s) {
    if (s == null) return '';
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isSafeUrl(url) {
    if (typeof url !== 'string') return false;
    const u = url.trim();
    if (!u || /[\x00-\x1f\x7f]/.test(u)) return false;
    if (/^https?:\/\//i.test(u)) return true;
    return !u.includes(':');
  }

  function formatPlain(text) {
    return esc(text).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  }

  function renderTextWithLinks(text) {
    const linkRe = /\[([^\]]+)\]\(([^)]+)\)/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = linkRe.exec(text)) !== null) {
      if (m.index > last) out += formatPlain(text.slice(last, m.index));
      const label = m[1];
      const href = m[2].trim();
      if (isSafeUrl(href)) {
        out += '<a href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + formatPlain(label) + '</a>';
      } else {
        out += formatPlain(label);
      }
      last = linkRe.lastIndex;
    }
    if (last < text.length) out += formatPlain(text.slice(last));
    return out;
  }

  function renderInline(text) {
    const codeRe = /`([^`]+)`/g;
    let out = '';
    let last = 0;
    let m;
    while ((m = codeRe.exec(text)) !== null) {
      if (m.index > last) out += renderTextWithLinks(text.slice(last, m.index));
      out += '<code>' + esc(m[1]) + '</code>';
      last = codeRe.lastIndex;
    }
    if (last < text.length) out += renderTextWithLinks(text.slice(last));
    return out;
  }

  function splitRow(line) {
    let s = line.trim();
    if (s.startsWith('|')) s = s.slice(1);
    if (s.endsWith('|')) s = s.slice(0, -1);
    return s.split('|').map((c) => c.trim());
  }

  function isTableSep(line) {
    if (!line || !line.includes('|') || !line.includes('-')) return false;
    return /^\s*\|?[\s:-]+(?:\|[\s:-]+)+\|?\s*$/.test(line);
  }

  function isBlockStart(lines, i) {
    const line = lines[i];
    if (/^\s*```/.test(line)) return true;
    if (/^(#{1,4})\s+/.test(line)) return true;
    if (/^>\s?/.test(line)) return true;
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) return true;
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) return true;
    return false;
  }

  function renderMarkdown(md) {
    if (md == null || md === '') return '';
    const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i += 1; continue; }

      if (/^\s*```/.test(line)) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { codeLines.push(lines[i]); i += 1; }
        if (i < lines.length) i += 1;
        out.push('<pre><code>' + esc(codeLines.join('\n')) + '</code></pre>');
        continue;
      }

      const hMatch = /^(#{1,4})\s+(.+)$/.exec(line);
      if (hMatch) {
        const lvl = hMatch[1].length;
        out.push('<h' + lvl + '>' + renderInline(hMatch[2].trim()) + '</h' + lvl + '>');
        i += 1;
        continue;
      }

      if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        const headers = splitRow(line);
        i += 2;
        const rows = [];
        while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
          rows.push(splitRow(lines[i]));
          i += 1;
        }
        const thead = '<thead><tr>' + headers.map((h) => '<th>' + renderInline(h) + '</th>').join('') + '</tr></thead>';
        const tbody = '<tbody>' + rows.map((r) => (
          '<tr>' + headers.map((_, idx) => '<td>' + renderInline(r[idx] || '') + '</td>').join('') + '</tr>'
        )).join('') + '</tbody>';
        out.push('<table>' + thead + tbody + '</table>');
        continue;
      }

      if (/^>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ''));
          i += 1;
        }
        out.push('<blockquote>' + renderInline(quoteLines.join(' ')) + '</blockquote>');
        continue;
      }

      const ordered = /^\s*(\d+)[.)]\s+/.exec(line);
      if (ordered || /^\s*[-*]\s+/.test(line)) {
        const marker = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*]\s+/;
        const items = [];
        while (i < lines.length && marker.test(lines[i])) {
          let raw = lines[i].replace(marker, '');
          // An indented line that starts no block of its own continues the item.
          while (/^\s+\S/.test(lines[i + 1] || '') && !isBlockStart(lines, i + 1)) raw += ' ' + lines[++i].trim();
          const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(raw);
          if (taskMatch) {
            const checked = taskMatch[1].toLowerCase() === 'x' ? ' checked' : '';
            items.push('<li><input type="checkbox"' + checked + ' disabled> ' + renderInline(taskMatch[2]) + '</li>');
          } else {
            items.push('<li>' + renderInline(raw) + '</li>');
          }
          i += 1;
        }
        out.push(ordered ? '<ol start="' + ordered[1] + '">' + items.join('') + '</ol>' : '<ul>' + items.join('') + '</ul>');
        continue;
      }

      const pLines = [];
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
        pLines.push(lines[i].trim());
        i += 1;
      }
      out.push('<p>' + renderInline(pLines.join(' ')) + '</p>');
    }

    return out.join('\n');
  }

  const api = { esc, renderMarkdown };
  if (typeof module === 'object') module.exports = api; else window.CSMarkdown = api;
})();
