'use strict';

const os = require('node:os');
const path = require('node:path');

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function vbsStringEscape(value) {
  return String(value).replace(/"/g, '""');
}

function buildDarwinPlist({ nodePath, mainPath, home }) {
  const pathEnv = `/opt/homebrew/bin:/usr/local/bin:${home}/.local/bin:/usr/bin:/bin`;
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    '  <string>com.stuntman.callsheet</string>',
    '  <key>ProgramArguments</key>',
    '  <array>',
    `    <string>${xmlEscape(nodePath)}</string>`,
    `    <string>${xmlEscape(mainPath)}</string>`,
    '    <string>serve</string>',
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>PATH</key>',
    `    <string>${xmlEscape(pathEnv)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    '  <true/>',
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

function serviceSpec({
  platform = process.platform,
  nodePath = process.execPath,
  mainPath = path.resolve(__dirname, '..', 'src', 'node', 'main.js'),
  home = os.homedir(),
  uid = 501,
} = {}) {
  if (platform === 'darwin') {
    const plistPath = path.posix.join(
      home,
      'Library',
      'LaunchAgents',
      'com.stuntman.callsheet.plist'
    );
    return {
      install: ['launchctl', 'bootstrap', `gui/${uid}`, plistPath],
      uninstall: ['launchctl', 'bootout', `gui/${uid}/com.stuntman.callsheet`],
      files: [
        {
          path: plistPath,
          content: buildDarwinPlist({ nodePath, mainPath, home }),
        },
      ],
    };
  }

  if (platform === 'win32') {
    const vbsPath = path.win32.join(home, '.stuntman', 'callsheet', 'launch-hidden.vbs');
    const escapedNode = vbsStringEscape(nodePath);
    const escapedMain = vbsStringEscape(mainPath);
    const vbsContent =
      `CreateObject("WScript.Shell").Run """" & "${escapedNode}" & """ """ & "${escapedMain}" & """ serve", 0, False\r\n`;
    return {
      install: [
        'schtasks',
        '/Create',
        '/TN',
        'Callsheet',
        '/SC',
        'ONLOGON',
        '/TR',
        `wscript.exe "${vbsPath}"`,
        '/F',
      ],
      uninstall: ['schtasks', '/Delete', '/TN', 'Callsheet', '/F'],
      files: [{ path: vbsPath, content: vbsContent }],
    };
  }

  const err = new Error(`Unsupported platform: ${platform}`);
  err.code = 'unsupported';
  throw err;
}

function runCli(argv = process.argv.slice(2), io = { stdout: process.stdout }) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--platform') opts.platform = argv[++i];
    else if (arg === '--node') opts.nodePath = argv[++i];
    else if (arg === '--main') opts.mainPath = argv[++i];
    else if (arg === '--home') opts.home = argv[++i];
    else if (arg === '--uid') opts.uid = Number(argv[++i]);
  }

  const spec = serviceSpec(opts);
  for (const file of spec.files) {
    io.stdout.write(`=== ${file.path} ===\n${file.content}\n`);
  }
  io.stdout.write(`Install: ${spec.install.join(' ')}\n`);
  io.stdout.write(`Uninstall: ${spec.uninstall.join(' ')}\n`);
  return spec;
}

if (require.main === module) {
  runCli();
}

module.exports = {
  serviceSpec,
  xmlEscape,
  runCli,
};
