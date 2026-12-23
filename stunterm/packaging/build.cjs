'use strict';

// Private preview builds. Stage only application files, never a working checkout.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { build, Platform, Arch } = require('electron-builder');
const root = path.resolve(__dirname, '..');
const manifest = require('../package.json');

async function preview(target) {
  if (!['mac', 'win'].includes(target)) throw new Error('Expected mac or win');
  const mac = target === 'mac';
  if (!mac) process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL ??= '4';
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'callsheet-build-'));
  try {
    fs.writeFileSync(path.join(staging, 'package.json'), JSON.stringify({
      name: 'callsheet', version: manifest.version, main: manifest.main,
      description: 'Callsheet desktop preview', author: 'LaghariLabs',
    }));
    fs.cpSync(path.join(root, 'src'), path.join(staging, 'src'), { recursive: true });
    const artifacts = await build({
      projectDir: staging,
      targets: mac ? Platform.MAC.createTarget('dmg', Arch.arm64) : Platform.WINDOWS.createTarget('nsis', Arch.x64),
      publish: 'never',
      config: {
        appId: 'ai.lagharilabs.callsheet.preview', productName: 'Callsheet',
        electronVersion: manifest.dependencies.electron,
        // iCloud can attach Finder metadata while codesign is running.
        directories: { output: path.join(staging, 'out') },
        toolsets: { nsis: '1.2.1' },
        artifactName: 'Callsheet-${version}-preview-${os}-${arch}.${ext}',
        // The service runs in a separate Node process with worker threads.
        asar: false, npmRebuild: false, files: ['src/**/*.js', 'src/**/*.css', 'src/**/*.html', 'src/**/*.webmanifest', 'src/**/*.woff2'],
        extraResources: [
          { from: path.join(root, '..', 'bin'), to: 'bin', filter: ['stuntman_issues.py', 'stuntman_issue_rules.py'] },
          { from: fs.realpathSync(path.join(root, 'node_modules', '@xterm')), to: 'app/node_modules/@xterm',
            filter: ['xterm/lib/xterm.js', 'xterm/css/xterm.css', 'addon-fit/lib/addon-fit.js', '*/LICENSE'] },
        ],
        mac: { identity: '-', hardenedRuntime: false, notarize: false, category: 'public.app-category.developer-tools' },
        dmg: { writeUpdateInfo: false },
        win: { signExecutable: false },
        nsis: { oneClick: false, perMachine: false, allowElevation: false, differentialPackage: false },
      },
    });
    const release = path.join(root, 'release');
    fs.mkdirSync(release, { recursive: true });
    const file = artifacts.find(item => item.endsWith(mac ? '.dmg' : '.exe'));
    if (!file) throw new Error('Builder did not produce the requested installer');
    const output = path.join(release, path.basename(file));
    fs.copyFileSync(file, output);
    console.log('Preview saved to', output);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
preview(process.argv[2]).catch(e => { console.error(e); process.exitCode = 1; });
