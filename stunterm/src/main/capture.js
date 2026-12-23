'use strict';

const fs = require('node:fs');
const path = require('node:path');
const childProcess = require('node:child_process');

function makeError(code, message, status = 400) {
  const err = new Error(message || code);
  err.code = code;
  err.status = status;
  return err;
}

function sanitizeLabel(label, fallback) {
  const raw = String(label || '').trim();
  if (!raw) return fallback;
  return raw.replace(/[^a-z0-9_-]/gi, '-') || fallback;
}

async function takeShot({ captureFn, dir, label = 'shot', now = Date.now } = {}) {
  if (typeof captureFn !== 'function') {
    throw makeError('bad_capture_fn', 'captureFn must be a function', 400);
  }
  if (!dir || typeof dir !== 'string') {
    throw makeError('bad_dir', 'dir is required', 400);
  }
  fs.mkdirSync(dir, { recursive: true });
  const safeLabel = sanitizeLabel(label, 'shot');
  const ts = now();
  const buf = await captureFn();
  const filePath = path.join(dir, `${safeLabel}-${ts}.png`);
  fs.writeFileSync(filePath, buf);
  return { path: filePath, bytes: buf.length, ts };
}

function runFfmpeg(execFileFn, clipDir, fps) {
  return new Promise((resolve) => {
    const args = [
      '-y',
      '-framerate', String(fps),
      '-i', 'frame-%04d.png',
      '-pix_fmt', 'yuv420p',
      'clip.mp4',
    ];
    try {
      execFileFn('ffmpeg', args, { cwd: clipDir, windowsHide: true, timeout: 10000 }, (err) => {
        if (err) return resolve(null);
        resolve(path.join(clipDir, 'clip.mp4'));
      });
    } catch {
      resolve(null);
    }
  });
}

function createClipRecorder({
  captureFn,
  dir,
  fps = 2,
  maxSeconds = 15,
  execFileFn = childProcess.execFile,
  now = Date.now,
} = {}) {
  if (typeof captureFn !== 'function') {
    throw makeError('bad_capture_fn', 'captureFn must be a function', 400);
  }
  if (!dir || typeof dir !== 'string') {
    throw makeError('bad_dir', 'dir is required', 400);
  }

  let recording = false;
  let clipDir = null;
  let clipLabel = 'clip';
  let startedAt = 0;
  let frames = [];
  let timer = null;
  let inFlight = null;

  const maxFrames = Math.max(1, Math.floor(fps * maxSeconds));
  const intervalMs = Math.max(10, Math.round(1000 / fps));

  function captureNext() {
    if (!recording || inFlight || frames.length >= maxFrames) {
      if (frames.length >= maxFrames && timer) {
        clearInterval(timer);
        timer = null;
      }
      return;
    }
    inFlight = (async () => {
      const buf = await captureFn();
      if (!recording && !clipDir) return;
      const idx = frames.length + 1;
      if (idx > maxFrames) return;
      const name = `frame-${String(idx).padStart(4, '0')}.png`;
      fs.writeFileSync(path.join(clipDir, name), buf);
      frames.push(name);
      if (frames.length >= maxFrames && timer) {
        clearInterval(timer);
        timer = null;
      }
    })().catch(() => {}).finally(() => {
      inFlight = null;
    });
  }

  function start(label = 'clip') {
    if (recording) {
      throw makeError('already_recording', 'clip recording already active', 409);
    }
    const safeLabel = sanitizeLabel(label, 'clip');
    const ts = now();
    clipDir = path.join(dir, `${safeLabel}-${ts}`);
    fs.mkdirSync(clipDir, { recursive: true });
    clipLabel = safeLabel;
    startedAt = ts;
    frames = [];
    recording = true;
    captureNext();
    timer = setInterval(captureNext, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
    return { dir: clipDir, label: clipLabel, startedAt };
  }

  async function stop() {
    if (!recording) {
      throw makeError('not_recording', 'no active clip recording', 409);
    }
    recording = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (inFlight) {
      await inFlight;
    }
    const endedAt = now();
    const manifestPath = path.join(clipDir, 'clip.json');
    const manifest = {
      label: clipLabel,
      fps,
      startedAt,
      endedAt,
      frames: frames.slice(),
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    const mp4Path = frames.length > 0 ? await runFfmpeg(execFileFn, clipDir, fps) : null;
    return {
      dir: clipDir,
      frameCount: frames.length,
      manifestPath,
      mp4Path,
    };
  }

  function status() {
    return {
      recording,
      frameCount: frames.length,
      dir: clipDir,
    };
  }

  return { start, stop, status };
}

module.exports = { takeShot, createClipRecorder };
