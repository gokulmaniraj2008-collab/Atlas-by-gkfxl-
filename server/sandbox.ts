import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import { log } from './logger.ts';
import { MEDIA_DIR } from './store.ts';

const execFileAsync = promisify(execFile);

const SAMPLE_WEBM_PATH = path.join(MEDIA_DIR, 'atlas-sample.webm');
let generatingPromise: Promise<string | null> | null = null;

export async function ensureSampleVideo(): Promise<string | null> {
  if (fs.existsSync(SAMPLE_WEBM_PATH)) {
    const stat = fs.statSync(SAMPLE_WEBM_PATH);
    if (stat.size > 10000) return SAMPLE_WEBM_PATH;
  }
  if (generatingPromise) return generatingPromise;

  generatingPromise = (async () => {
    try {
      fs.mkdirSync(MEDIA_DIR, { recursive: true });
      // Generate a real 12-second 640x360 VP8 WebM test video with SMPTE test bars + gentle sine audio tone
      // Guaranteed playable in Chromium / chrome-headless-shell with no proprietary codec dependencies.
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-f', 'lavfi',
          '-i', 'testsrc2=size=640x360:rate=24:duration=12',
          '-f', 'lavfi',
          '-i', 'sine=frequency=440:sample_rate=48000:duration=12',
          '-c:v', 'libvpx',
          '-b:v', '380k',
          '-deadline', 'realtime',
          '-cpu-used', '8',
          '-c:a', 'libopus',
          '-b:a', '64k',
          '-movflags', '+faststart',
          SAMPLE_WEBM_PATH,
        ],
        { timeout: 30000 },
      );
      log('info', 'sandbox.video_generated', { path: SAMPLE_WEBM_PATH });
      return SAMPLE_WEBM_PATH;
    } catch (err) {
      log('warn', 'sandbox.video_generation_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    } finally {
      generatingPromise = null;
    }
  })();

  return generatingPromise;
}

const SAMPLE_VTT = `WEBVTT

00:00:00.000 --> 00:00:04.000
Atlas Browser deterministic HTML5 video fixture — Chromium VP8/Opus playback.

00:00:04.000 --> 00:00:08.000
Supports play, pause, seek, volume, mute, playback rate, captions, and fullscreen.

00:00:08.000 --> 00:00:12.000
Verified live rendering frame by frame inside real Chromium.
`;

export function createSandboxRouter(): express.Router {
  const router = express.Router();

  router.get('/captions.vtt', (_req, res) => {
    res.type('text/vtt; charset=utf-8').send(SAMPLE_VTT);
  });

  router.get('/video.webm', async (req, res) => {
    const filePath = await ensureSampleVideo();
    if (!filePath || !fs.existsSync(filePath)) {
      res.status(503).json({ error: 'Sample video fixture unavailable' });
      return;
    }

    const stat = fs.statSync(filePath);
    const total = stat.size;
    const range = req.headers.range;

    if (range) {
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
        if (start >= total || start > end) {
          res.status(416).set('Content-Range', `bytes */${total}`).end();
          return;
        }
        res.status(206);
        res.set({
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': 'video/webm',
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
        return;
      }
    }

    res.set({
      'Content-Length': String(total),
      'Accept-Ranges': 'bytes',
      'Content-Type': 'video/webm',
    });
    fs.createReadStream(filePath).pipe(res);
  });

  router.get('/redirect', (_req, res) => {
    res.redirect(302, '/sandbox/redirect-target?from=redirect');
  });

  router.get('/redirect-target', (req, res) => {
    const from = typeof req.query.from === 'string' ? req.query.from.replace(/[^a-zA-Z0-9_-]/g, '') : 'direct';
    res.type('html').send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Redirect Destination — Atlas Lab</title>
<style>
body { margin:0; font-family: system-ui, -apple-system, sans-serif; background:#0f172a; color:#f1f5f9; padding:48px; }
.card { max-width:640px; margin:0 auto; background:#1e293b; border:1px solid #334155; border-radius:12px; padding:28px; }
a { color:#60a5fa; text-decoration:none; }
</style></head>
<body><div class="card">
<h1 id="redirect-heading">Redirect Verified</h1>
<p>Navigation arrived via <strong>${from}</strong> at <code id="arrival-path">/sandbox/redirect-target</code>.</p>
<p><a href="/sandbox/lab" id="back-to-lab">Return to Atlas Test Lab</a></p>
</div></body></html>`);
  });

  router.get('/download-sample', (_req, res) => {
    res.setHeader('Content-Disposition', 'attachment; filename="atlas-browser-report.txt"');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.send(`Atlas Browser Verification File\nOrganization: Engineering Atlas\nGenerated: ${new Date().toISOString()}\n`);
  });

  router.get('/upload-test', (_req, res) => {
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>Atlas Upload Test</title></head>
<body><h1>Atlas Upload Test</h1><input id="upload-file" type="file">
<output id="upload-output">No file selected</output>
<script>
document.querySelector('#upload-file').addEventListener('change', (event) => {
 const file = event.target.files && event.target.files[0];
 document.querySelector('#upload-output').textContent = file ? file.name + '|' + file.size : 'No file selected';
});
</script></body></html>`);
  });

  router.get('/lab', (_req, res) => {
    res.type('html').send(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>Atlas Interactive Test Lab</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 28px;
    font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif;
    background: #0e1116;
    color: #e6edf3;
    line-height: 1.5;
  }
  .wrap { max-width: 1080px; margin: 0 auto; }
  header {
    display: flex; align-items: baseline; justify-content: space-between;
    padding-bottom: 18px; margin-bottom: 24px; border-bottom: 1px solid #21262d;
    gap: 16px; flex-wrap: wrap;
  }
  h1 { margin: 0; font-size: 24px; font-weight: 700; letter-spacing: -0.02em; }
  .meta { color: #8b949e; font-size: 13px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(310px, 1fr)); gap: 20px; }
  section {
    background: #161b22;
    border: 1px solid #262c36;
    border-radius: 10px;
    padding: 20px;
  }
  h2 { margin: 0 0 12px; font-size: 15px; font-weight: 600; color: #f0f6fc; }
  p.sub { margin: 0 0 12px; font-size: 13px; color: #8b949e; }
  video { width: 100%; border-radius: 6px; background: #000; display: block; }
  .row { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 10px; align-items: center; }
  button, a.btn {
    background: #2563eb; color: #fff; border: 0; border-radius: 6px;
    padding: 8px 14px; font-size: 13px; font-weight: 500; cursor: pointer; text-decoration: none;
    display: inline-flex; align-items: center; gap: 6px;
  }
  button.secondary, a.btn.secondary { background: #21262d; border: 1px solid #30363d; color: #e6edf3; }
  button:hover { opacity: 0.92; }
  input, select {
    width: 100%; background: #0d1117; border: 1px solid #30363d; color: #e6edf3;
    border-radius: 6px; padding: 8px 10px; font-size: 13px; margin-bottom: 10px;
  }
  label { display: block; font-size: 12px; color: #8b949e; margin-bottom: 4px; }
  .output {
    margin-top: 10px; padding: 10px 12px; border-radius: 6px;
    background: #0d1117; border: 1px solid #21262d; font-family: ui-monospace, SFMono-Regular, monospace;
    font-size: 12px; color: #7ee787; min-height: 36px; word-break: break-word;
  }
  canvas { width: 100%; height: 150px; border-radius: 6px; background: #0d1117; display: block; border: 1px solid #21262d; }
  .span2 { grid-column: 1 / -1; }
  @media (max-width: 680px) { body { padding: 16px; } }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>Atlas Interactive Test Lab</h1>
      <div class="meta">Engineering Atlas · Deterministic Chromium Verification Fixtures</div>
    </div>
    <div class="row" style="margin:0;">
      <a class="btn secondary" id="link-redirect" href="/sandbox/redirect">Test 302 Redirect</a>
      <a class="btn secondary" id="link-download" href="/sandbox/download-sample">Test File Download</a>
    </div>
  </header>

  <div class="grid">
    <section class="span2">
      <h2>01. Real HTML5 Video Playback (VP8 / Opus / WebVTT)</h2>
      <p class="sub">Real video stream decoded inside Chromium with frame-accurate seeking, volume, captions, and fullscreen.</p>
      <video id="atlas-video" controls preload="auto" playsinline crossorigin="anonymous">
        <source src="/sandbox/video.webm" type="video/webm" />
        <track id="atlas-track" label="English" kind="captions" srclang="en" src="/sandbox/captions.vtt" default />
      </video>
      <div class="row">
        <button id="btn-play" type="button">Play</button>
        <button id="btn-pause" type="button" class="secondary">Pause</button>
        <button id="btn-seek" type="button" class="secondary">Seek to 4s</button>
        <button id="btn-mute" type="button" class="secondary">Toggle Mute</button>
        <button id="btn-fullscreen" type="button" class="secondary">Fullscreen</button>
        <span id="video-telemetry" class="meta" style="font-family: ui-monospace, monospace; margin-left: auto;">0.0s / 0.0s · paused</span>
      </div>
    </section>

    <section>
      <h2>02. Interactive Form &amp; Automation Controls</h2>
      <form id="lab-form">
        <label for="lab-name">Full Name</label>
        <input id="lab-name" name="fullName" type="text" placeholder="Enter your name" />
        <label for="lab-role">Role</label>
        <select id="lab-role" name="role">
          <option value="engineer">Browser Engineer</option>
          <option value="researcher">AI Agent Researcher</option>
          <option value="qa">QA Automation Lead</option>
        </select>
        <div class="row">
          <button id="btn-submit" type="submit">Submit Form</button>
          <button id="btn-hover" type="button" class="secondary">Hover Target</button>
        </div>
      </form>
      <div id="form-output" class="output">Waiting for user or automation input…</div>
    </section>

    <section>
      <h2>03. Persistent Storage &amp; Keyboard Zone</h2>
      <p class="sub">Verifies localStorage and cookies survive across reloads inside the same session context.</p>
      <label for="storage-val">Session Note</label>
      <input id="storage-val" type="text" placeholder="Saved in localStorage" />
      <div class="row">
        <button id="btn-save-storage" type="button">Save to Storage</button>
        <button id="btn-delayed" type="button" class="secondary">Trigger Delayed Element</button>
      </div>
      <div id="storage-output" class="output">No note stored yet.</div>
      <div id="delayed-output" class="output" style="display:none; color:#79c0ff;">Delayed element appeared!</div>
    </section>

    <section class="span2">
      <h2>04. Real-Time Canvas Rendering</h2>
      <p class="sub">Live 60fps HTML5 2D canvas loop rendered by Chromium and streamed interactively.</p>
      <canvas id="atlas-canvas" width="980" height="150"></canvas>
    </section>
  </div>
</div>

<script>
  const video = document.getElementById('atlas-video');
  const tel = document.getElementById('video-telemetry');
  function updateVideoTel() {
    const t = (video.currentTime || 0).toFixed(1);
    const d = Number.isFinite(video.duration) ? video.duration.toFixed(1) : '0.0';
    const state = video.paused ? 'paused' : 'playing';
    const fs = document.fullscreenElement ? ' · fullscreen' : '';
    tel.textContent = t + 's / ' + d + 's · ' + state + (video.muted ? ' · muted' : '') + fs;
  }
  ['timeupdate', 'play', 'pause', 'loadedmetadata', 'volumechange', 'ended'].forEach(ev => video.addEventListener(ev, updateVideoTel));
  document.addEventListener('fullscreenchange', updateVideoTel);
  document.getElementById('btn-play').addEventListener('click', () => video.play().catch(e => { tel.textContent = 'Play blocked: ' + e.message; }));
  document.getElementById('btn-pause').addEventListener('click', () => video.pause());
  document.getElementById('btn-seek').addEventListener('click', () => { video.currentTime = 4; });
  document.getElementById('btn-mute').addEventListener('click', () => { video.muted = !video.muted; });
  document.getElementById('btn-fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else video.requestFullscreen?.().catch(() => {});
  });

  const formOut = document.getElementById('form-output');
  document.getElementById('lab-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = document.getElementById('lab-name').value || '(empty)';
    const role = document.getElementById('lab-role').value;
    formOut.textContent = 'Submitted: name=' + name + ', role=' + role;
  });
  document.getElementById('btn-hover').addEventListener('mouseenter', () => {
    formOut.textContent = 'Hover verified on #btn-hover';
  });

  const storageOut = document.getElementById('storage-output');
  const storageInput = document.getElementById('storage-val');
  const existing = localStorage.getItem('atlas_session_note');
  if (existing) {
    storageInput.value = existing;
    storageOut.textContent = 'Loaded from localStorage: ' + existing;
  }
  document.getElementById('btn-save-storage').addEventListener('click', () => {
    const val = storageInput.value || 'atlas-' + Date.now();
    localStorage.setItem('atlas_session_note', val);
    document.cookie = 'atlas_lab_cookie=' + encodeURIComponent(val) + '; path=/; max-age=86400';
    storageOut.textContent = 'Saved: ' + val;
  });
  document.getElementById('btn-delayed').addEventListener('click', () => {
    const el = document.getElementById('delayed-output');
    el.style.display = 'none';
    setTimeout(() => { el.style.display = 'block'; }, 450);
  });

  const canvas = document.getElementById('atlas-canvas');
  const ctx = canvas.getContext('2d');
  let phase = 0;
  function render() {
    phase += 0.035;
    ctx.fillStyle = '#0d1117';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let wave = 0; wave < 3; wave++) {
      ctx.beginPath();
      ctx.lineWidth = 2;
      ctx.strokeStyle = wave === 0 ? '#3b82f6' : wave === 1 ? '#60a5fa' : '#1d4ed8';
      for (let x = 0; x <= canvas.width; x += 6) {
        const y = canvas.height / 2 + Math.sin(x * 0.012 + phase + wave * 1.1) * (26 + wave * 8);
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    ctx.fillStyle = '#93c5fd';
    ctx.font = '12px ui-monospace, monospace';
    ctx.fillText('CHROMIUM LIVE CANVAS · FRAME PHASE ' + phase.toFixed(2), 18, 26);
    requestAnimationFrame(render);
  }
  render();
</script>
</body>
</html>`);
  });

  return router;
}
