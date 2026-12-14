'use strict';

// The right-click menu for a sidebar row. Pure template data: no electron
// here, app.js turns it into a Menu and pops it up.
//
// info = { name, color, pinned, folder }
// actions = { rename, color, pin, copyFolder, openFolder, close }

const COLORS = ['red', 'yellow', 'green', 'blue', 'purple'];
const COLOR_LABELS = {
  red: 'Red',
  yellow: 'Yellow',
  green: 'Green',
  blue: 'Blue',
  purple: 'Purple',
};

function menuTemplate(info, actions) {
  const i = info || {};
  const a = actions || {};
  const hasFolder = typeof i.folder === 'string' && i.folder !== '';
  return [
    { label: 'Rename\u2026', click: () => a.rename() },
    {
      label: 'Highlight',
      submenu: [
        { label: 'None', type: 'radio', checked: !i.color, click: () => a.color('') },
        ...COLORS.map((color) => ({
          label: COLOR_LABELS[color],
          type: 'radio',
          checked: i.color === color,
          click: () => a.color(color),
        })),
      ],
    },
    { label: i.pinned ? 'Unpin' : 'Pin to top', click: () => a.pin(!i.pinned) },
    { type: 'separator' },
    { label: 'Copy folder path', enabled: hasFolder, click: () => a.copyFolder() },
    { label: 'Open folder', enabled: hasFolder, click: () => a.openFolder() },
    { type: 'separator' },
    { label: 'Close terminal\u2026', click: () => a.close() },
  ];
}

module.exports = { menuTemplate };