import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { chromium } from '@playwright/test';

const ROOT_DIR = process.cwd();
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const MEDIA_DIR = path.join(ROOT_DIR, 'docs', 'media');
const BASE_URL = 'http://127.0.0.1:4173';

const MAX_OG_BYTES = 150 * 1024;
const MAX_SCREENSHOT_BYTES = 250 * 1024;
const MAX_GIF_BYTES = 3.5 * 1024 * 1024;

const LEGACY_MEDIA_FILES = [
  'desktop-song-studio.png',
  'desktop-score-split.png',
  'outdoor-light-stage.png',
  'mobile-3up-ios.png',
];

function resolveFfmpegPath() {
  const candidates = [
    process.env.FFMPEG_PATH,
    'ffmpeg',
    'C:\\Program Files\\ShareX\\ffmpeg.exe',
    'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      execFileSync(candidate, ['-version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next
    }
  }
  return null;
}

/**
 * Optimizes a PNG using ffmpeg 2-pass palette quantization when raw PNG
 * exceeds target byte budget, keeping text razor sharp and well under limits.
 */
function optimizePngToBudget(ffmpeg, inputPath, outputPath, maxBytes, maxWidth = null) {
  const rawSize = fs.statSync(inputPath).size;
  if (rawSize <= maxBytes && inputPath === outputPath) {
    return rawSize;
  }
  if (rawSize <= maxBytes) {
    fs.copyFileSync(inputPath, outputPath);
    return rawSize;
  }
  if (!ffmpeg) {
    if (inputPath !== outputPath) fs.copyFileSync(inputPath, outputPath);
    return fs.statSync(outputPath).size;
  }

  const palettePath = path.join(os.tmpdir(), `wl-pal-${process.pid}-${Date.now()}.png`);
  const scaleFilter = maxWidth ? `scale='min(${maxWidth},iw)':-1:flags=lanczos,` : '';

  for (const colors of [256, 160, 112, 80]) {
    try {
      execFileSync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-vf',
          `${scaleFilter}palettegen=max_colors=${colors}:stats_mode=single`,
          palettePath,
        ],
        { stdio: 'inherit' },
      );
      execFileSync(
        ffmpeg,
        [
          '-y',
          '-hide_banner',
          '-loglevel',
          'error',
          '-i',
          inputPath,
          '-i',
          palettePath,
          '-lavfi',
          `${scaleFilter}paletteuse=dither=sierra2_4a`,
          '-compression_level',
          '9',
          outputPath,
        ],
        { stdio: 'inherit' },
      );

      const nextSize = fs.statSync(outputPath).size;
      if (nextSize <= maxBytes) {
        if (fs.existsSync(palettePath)) fs.unlinkSync(palettePath);
        return nextSize;
      }
    } catch {
      // Try next color budget
    }
  }

  if (fs.existsSync(palettePath)) fs.unlinkSync(palettePath);
  return fs.statSync(outputPath).size;
}

async function waitForServer(url, timeoutMs = 20_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Keep polling until preview server binds
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

function startPreviewServer() {
  const viteBin = path.join(ROOT_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  return spawn(
    process.execPath,
    [viteBin, 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'],
    {
      cwd: ROOT_DIR,
      stdio: 'ignore',
    },
  );
}

function stopPreviewServer(child) {
  if (!child || child.killed) return;
  try {
    if (process.platform === 'win32' && child.pid) {
      execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      child.kill('SIGTERM');
    }
  } catch {
    // Ignore cleanup errors
  }
}

/**
 * Generates matte #0E0E11 studio social preview card (1280x640, <= 150 KB).
 * Zero radial glows, zero gradients, zero SaaS feature pills, zero license footer.
 */
async function generateOgBanner(browser, ffmpeg, tmpDir) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
  const html = `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          width: 1280px;
          height: 640px;
          background: #0E0E11;
          color: #F4F4F5;
          font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 64px 72px;
          overflow: hidden;
        }
        .left {
          width: 556px;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          height: 448px;
        }
        .left-top {
          display: flex;
          flex-direction: column;
          gap: 28px;
        }
        .brand-row {
          display: flex;
          align-items: center;
          gap: 16px;
        }
        .mark-tile {
          width: 60px;
          height: 60px;
          border-radius: 12px;
          background: #16161B;
          border: 1px solid #2C2C36;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .wordmark {
          font-size: 40px;
          font-weight: 700;
          letter-spacing: -0.03em;
          color: #F4F4F5;
        }
        .tagline {
          font-size: 38px;
          font-weight: 600;
          line-height: 1.22;
          letter-spacing: -0.025em;
          color: #F4F4F5;
          max-width: 540px;
        }
        .meta-line {
          font-size: 16px;
          font-weight: 400;
          color: #A1A1AA;
          letter-spacing: 0.005em;
          line-height: 1.5;
        }
        .domain {
          font-size: 16px;
          font-weight: 600;
          color: #F59E0B;
          letter-spacing: 0.01em;
        }
        .card {
          width: 520px;
          background: #16161B;
          border: 1px solid #2C2C36;
          border-radius: 12px;
          overflow: hidden;
        }
        .card-head {
          padding: 20px 24px 18px;
          border-bottom: 1px solid #272730;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .song-title {
          font-size: 20px;
          font-weight: 600;
          color: #F4F4F5;
          letter-spacing: -0.015em;
        }
        .song-meta {
          font-size: 13px;
          color: #A1A1AA;
          font-variant-numeric: tabular-nums;
        }
        .rack-row {
          padding: 18px 24px;
          border-bottom: 1px solid #272730;
        }
        .rack-row:last-child {
          border-bottom: none;
        }
        .row-label {
          font-size: 12px;
          font-weight: 600;
          color: #A1A1AA;
          margin-bottom: 10px;
          display: flex;
          justify-content: space-between;
          align-items: baseline;
        }
        .row-label span.accent {
          color: #F59E0B;
        }
        .lyric-lines {
          display: flex;
          flex-direction: column;
          gap: 10px;
        }
        .lyric-row {
          display: flex;
          flex-wrap: wrap;
          align-items: flex-end;
          font-size: 15px;
          line-height: 1.3;
          color: #F4F4F5;
        }
        .run {
          display: inline-flex;
          flex-direction: column;
          align-items: flex-start;
        }
        .chord-over {
          font-size: 12px;
          font-weight: 600;
          color: #F59E0B;
          min-height: 16px;
          padding-right: 4px;
        }
        .chart-row {
          display: flex;
          align-items: baseline;
          gap: 12px;
          font-size: 17px;
          font-weight: 600;
          color: #F4F4F5;
          letter-spacing: -0.01em;
        }
        .barline {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-weight: 400;
          color: #71717A;
        }
        .scrubber {
          height: 6px;
          border-radius: 999px;
          background: #22222A;
          position: relative;
          overflow: hidden;
          margin-bottom: 14px;
        }
        .scrubber-loop {
          position: absolute;
          left: 0%;
          width: 50%;
          top: 0;
          bottom: 0;
          background: rgba(245, 158, 11, 0.45);
          border-right: 2px solid #F59E0B;
        }
        .loops {
          display: flex;
          align-items: center;
          gap: 10px;
        }
        .loop-chip {
          display: inline-flex;
          align-items: center;
          gap: 8px;
          font-size: 12px;
          font-weight: 500;
          padding: 6px 12px;
          border-radius: 999px;
          border: 1px solid #2C2C36;
          background: #1C1C22;
          color: #E4E4E7;
          font-variant-numeric: tabular-nums;
        }
        .loop-chip.active {
          border-color: rgba(245, 158, 11, 0.42);
          background: rgba(245, 158, 11, 0.12);
          color: #F59E0B;
        }
        .loop-time {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 11px;
          opacity: 0.78;
        }
      </style>
    </head>
    <body>
      <div class="left">
        <div class="left-top">
          <div class="brand-row">
            <div class="mark-tile">
              <svg viewBox="0 0 64 64" width="38" height="38" fill="none">
                <path d="M7 14H16L22 38L31 14H37.5L25.5 50H16.5L7 14Z" fill="#F59E0B"/>
                <path d="M38.5 25L42.5 38L48 14H57L47.5 50H38.5L34.5 37L38.5 25Z" fill="#F59E0B"/>
              </svg>
            </div>
            <div class="wordmark">Whipleash</div>
          </div>

          <h1 class="tagline">
            Modular songbook for musicians and bands, from demos to gigs.
          </h1>

          <p class="meta-line">
            Lyrics · Chords · Tabs · Scores · PDFs · Loops · Stems · Audio to Tab · Setlists
          </p>
        </div>

        <div class="domain">whipleash.app</div>
      </div>

      <div class="card">
        <div class="card-head">
          <div class="song-title">Cadillac</div>
          <div class="song-meta">Max Impact · E Std · Key F · 176 BPM · 4/4</div>
        </div>

        <div class="rack-row">
          <div class="row-label">
            <span class="accent">Chorus</span>
            <span>Lyrics &amp; Chords</span>
          </div>
          <div class="lyric-lines">
            <div class="lyric-row">
              <span class="run"><span class="chord-over">C7</span><span>S.O.S., wish I could&nbsp;</span></span>
              <span class="run"><span class="chord-over">B7</span><span>take it&nbsp;</span></span>
              <span class="run"><span class="chord-over">Bb7</span><span>back</span></span>
            </div>
            <div class="lyric-row">
              <span class="run"><span class="chord-over">&nbsp;</span><span>That dark cold&nbsp;</span></span>
              <span class="run"><span class="chord-over">C7</span><span>night in a&nbsp;</span></span>
              <span class="run"><span class="chord-over">F7</span><span>Cadillac</span></span>
            </div>
          </div>
        </div>

        <div class="rack-row">
          <div class="row-label">
            <span class="accent">Band Roadmap</span>
            <span>Chorus</span>
          </div>
          <div class="chart-row">
            <span>C7</span>
            <span class="barline">|</span>
            <span>B7</span>
            <span class="barline">|</span>
            <span>Bb7</span>
            <span class="barline">|</span>
            <span>C7</span>
            <span class="barline">/</span>
            <span>F7</span>
          </div>
        </div>

        <div class="rack-row">
          <div class="row-label">
            <span>Backing Track</span>
            <span>176 BPM · 1×</span>
          </div>
          <div class="scrubber"><div class="scrubber-loop"></div></div>
          <div class="loops">
            <span class="loop-chip active">Chorus Hook <span class="loop-time">0:00–0:11.4</span></span>
            <span class="loop-chip">Guitar Turnaround <span class="loop-time">0:11.4–0:21.2</span></span>
          </div>
        </div>
      </div>
    </body>
  </html>`;

  await page.setContent(html, { waitUntil: 'load' });
  const rawOg = path.join(tmpDir, 'og-raw.png');
  await page.screenshot({ path: rawOg, type: 'png' });
  await page.close();

  const finalOg = path.join(PUBLIC_DIR, 'og-banner.png');
  const size = optimizePngToBudget(ffmpeg, rawOg, finalOg, MAX_OG_BYTES);
  console.log(`[capture-media] public/og-banner.png: ${(size / 1024).toFixed(1)} KB (${size} B)`);
  if (size > MAX_OG_BYTES) {
    throw new Error(`public/og-banner.png exceeds 150 KB (${size} bytes)`);
  }
}

async function composeThreeUpMobile(browser, ffmpeg, tmpDir, mobilePaths) {
  const dataUrls = mobilePaths.map(
    (p) => `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`,
  );
  const labels = ['Home & Sample Songs', 'Cadillac', 'Rehearsal Setlist'];

  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  const html = `<!doctype html>
  <html>
    <head>
      <meta charset="utf-8" />
      <style>
        * { box-sizing: border-box; margin: 0; padding: 0; }
        body {
          width: 1280px;
          height: 840px;
          background: #0E0E11;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 36px;
          padding: 28px 40px;
          font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .col {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 12px;
        }
        .phone {
          width: 344px;
          height: 744px;
          border-radius: 34px;
          padding: 10px;
          background: #1B1B22;
          border: 1px solid #32323D;
          overflow: hidden;
        }
        .phone img {
          width: 100%;
          height: 100%;
          border-radius: 24px;
          object-fit: cover;
          display: block;
        }
        .label {
          font-size: 14px;
          font-weight: 500;
          color: #A1A1AA;
        }
      </style>
    </head>
    <body>
      ${dataUrls
        .map(
          (src, idx) => `
        <div class="col">
          <div class="phone"><img src="${src}" alt="${labels[idx]}" /></div>
          <div class="label">${labels[idx]}</div>
        </div>`,
        )
        .join('')}
    </body>
  </html>`;

  await page.setContent(html, { waitUntil: 'load' });
  const rawComp = path.join(tmpDir, 'mobile-trio-raw.png');
  await page.screenshot({ path: rawComp, type: 'png' });
  await page.close();

  const outPath = path.join(MEDIA_DIR, 'mobile-ios-trio.png');
  const size = optimizePngToBudget(ffmpeg, rawComp, outPath, MAX_SCREENSHOT_BYTES, 1280);
  console.log(`[capture-media] docs/media/mobile-ios-trio.png: ${(size / 1024).toFixed(1)} KB (${size} B)`);
  if (size > MAX_SCREENSHOT_BYTES) {
    throw new Error(`docs/media/mobile-ios-trio.png exceeds 250 KB (${size} bytes)`);
  }
}

function buildDemoGif(ffmpeg, framePaths, outPath) {
  if (!ffmpeg) {
    throw new Error('ffmpeg is required to assemble docs/media/demo.gif');
  }

  const concatListPath = path.join(os.tmpdir(), `wl-gif-list-${process.pid}.txt`);
  const palettePath = path.join(os.tmpdir(), `wl-gif-pal-${process.pid}.png`);

  const lines = [];
  for (let i = 0; i < framePaths.length; i += 1) {
    const escaped = framePaths[i].replace(/\\/g, '/').replace(/'/g, "'\\''");
    lines.push(`file '${escaped}'`);
    lines.push('duration 1.5');
  }
  const lastEscaped = framePaths[framePaths.length - 1].replace(/\\/g, '/').replace(/'/g, "'\\''");
  lines.push(`file '${lastEscaped}'`);
  fs.writeFileSync(concatListPath, `${lines.join('\n')}\n`, 'utf8');

  try {
    execFileSync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-vf',
        'fps=2,scale=960:-1:flags=lanczos,palettegen=max_colors=192:stats_mode=diff',
        palettePath,
      ],
      { stdio: 'inherit' },
    );

    execFileSync(
      ffmpeg,
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-i',
        palettePath,
        '-lavfi',
        'fps=2,scale=960:-1:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3',
        '-loop',
        '0',
        outPath,
      ],
      { stdio: 'inherit' },
    );
  } finally {
    if (fs.existsSync(concatListPath)) fs.unlinkSync(concatListPath);
    if (fs.existsSync(palettePath)) fs.unlinkSync(palettePath);
  }

  const size = fs.statSync(outPath).size;
  console.log(
    `[capture-media] docs/media/demo.gif: ${(size / (1024 * 1024)).toFixed(2)} MB (${size} bytes)`,
  );
  if (size > MAX_GIF_BYTES) {
    throw new Error(`docs/media/demo.gif exceeds 3.5 MB (${size} bytes)`);
  }
}

async function main() {
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
  for (const legacy of LEGACY_MEDIA_FILES) {
    const legacyPath = path.join(MEDIA_DIR, legacy);
    if (fs.existsSync(legacyPath)) {
      fs.unlinkSync(legacyPath);
    }
  }

  const walkthroughArgIdx = process.argv.indexOf('--walkthrough-dir');
  const walkthroughDir =
    walkthroughArgIdx !== -1 && process.argv[walkthroughArgIdx + 1]
      ? path.resolve(process.argv[walkthroughArgIdx + 1])
      : null;
  if (walkthroughDir) {
    fs.mkdirSync(walkthroughDir, { recursive: true });
  }

  const ffmpeg = resolveFfmpegPath();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'whipleash-media-'));

  let server = null;
  let startedServer = false;
  try {
    try {
      await waitForServer(BASE_URL, 1500);
    } catch {
      server = startPreviewServer();
      startedServer = true;
      await waitForServer(BASE_URL, 25_000);
    }

    const browser = await chromium.launch({ headless: true });

    try {
      // 1. Matte OG Banner (1280x640, <= 150 KB)
      await generateOgBanner(browser, ffmpeg, tmpDir);
      if (walkthroughDir) {
        fs.copyFileSync(
          path.join(PUBLIC_DIR, 'og-banner.png'),
          path.join(walkthroughDir, 'og-banner.png'),
        );
      }

      // 2. Desktop Capture & Demo GIF Walkthrough (1440x900)
      const desktopCtx = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        serviceWorkers: 'block',
      });
      const page = await desktopCtx.newPage();
      const gifFrames = [];

      const captureGifFrame = async (name) => {
        const p = path.join(tmpDir, `gif-${gifFrames.length + 1}-${name}.png`);
        await page.screenshot({ path: p, type: 'png' });
        gifFrames.push(p);
        if (walkthroughDir) {
          const gifFramesDir = path.join(walkthroughDir, 'gif-frames');
          fs.mkdirSync(gifFramesDir, { recursive: true });
          fs.copyFileSync(p, path.join(gifFramesDir, path.basename(p)));
        }
        return p;
      };

      // Frame 1: Fresh-profile WelcomeModal (Cadillac + Cello Suite No. 1)
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.getByTestId('welcome-modal').waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForTimeout(350);
      await captureGifFrame('welcome');

      // Frame 2: Click Open Sample Song -> Cadillac (Dark Studio) + Side Reader PDF -> desktop-dark-workspace.png
      await page.getByTestId('welcome-explore-demo-btn').click();
      await page.waitForURL(/sample-song-wayfaring-stranger/);
      await page.getByTestId('audio-player-sample-block-ws-audio').waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByTestId('pdf-page-counter').waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForTimeout(800);

      // Pop out Band Lead Sheet (PDF) into Side Reader with Night Paper ON
      await page.getByTestId('block-popout-btn-sample-block-ws-pdf').click();
      await page.getByTestId('universal-popout-side-desktop').waitFor({ state: 'visible' });
      await page.waitForTimeout(500);
      const nightPaperBtn = page
        .getByTestId('universal-popout-side-desktop')
        .getByTestId('pdf-night-paper-toggle');
      if ((await nightPaperBtn.getAttribute('aria-pressed')) !== 'true') {
        await nightPaperBtn.click();
      }
      await page.waitForTimeout(350);
      // Frame Band Roadmap + Full Band Excerpt (waveform, Mix stems, Saved Loops, inline Audio to Tab) beside Side Reader PDF
      await page.evaluate(() => {
        const scroller = globalThis.document.querySelector('[data-stage-scroll-surface="true"]');
        const chordsCard = globalThis.document.querySelector('[data-block-id="sample-block-ws-chords"]');
        if (scroller && chordsCard) {
          const scrollerRect = scroller.getBoundingClientRect();
          const cardRect = chordsCard.getBoundingClientRect();
          scroller.scrollTop += cardRect.top - scrollerRect.top - 12;
        }
      });
      await page.waitForTimeout(350);
      const workspaceRaw = await captureGifFrame('cadillac-workspace');
      const workspaceOut = path.join(MEDIA_DIR, 'desktop-dark-workspace.png');
      const workspaceSize = optimizePngToBudget(ffmpeg, workspaceRaw, workspaceOut, MAX_SCREENSHOT_BYTES);
      console.log(
        `[capture-media] docs/media/desktop-dark-workspace.png: ${(workspaceSize / 1024).toFixed(1)} KB (${workspaceSize} B)`,
      );
      if (walkthroughDir) {
        fs.copyFileSync(workspaceOut, path.join(walkthroughDir, 'desktop-dark-workspace.png'));
      }

      // Frame 3: Desktop Mix stems popover open on Cadillac
      await page.getByTestId('audio-mix-stems-trigger-sample-block-ws-audio').click();
      await page.getByTestId('stem-mix-popover-sample-block-ws-audio').waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(300);
      await captureGifFrame('mix-stems');
      await page.getByTestId('stem-mix-close-sample-block-ws-audio').click();
      await page.waitForTimeout(200);
      await page.getByTestId('popout-dock-btn').click();
      await page.waitForTimeout(250);

      // Frame 4: + -> Search song info template modal
      await page.getByTestId('global-plus-btn').click();
      await page.getByTestId('global-plus-search-template').click();
      await page.getByTestId('new-song-modal').waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(300);
      await captureGifFrame('search-song-template');
      await page.keyboard.press('Escape');
      await page.waitForTimeout(250);

      // Frame 5: /audio-to-tab with built-in sample-guitar-riff.m4a -> desktop-audio-to-tab.png
      await page.goto(`${BASE_URL}/audio-to-tab`, { waitUntil: 'networkidle' });
      await page.getByTestId('audio-to-tab-dropzone').waitFor({ state: 'visible', timeout: 15_000 });
      await page.getByTestId('audio-to-tab-sample-riff-btn').click();
      await page.getByTestId('audio-trimmer-rack').waitFor({ state: 'visible', timeout: 20_000 });
      await page.waitForTimeout(700);
      const audioToTabRaw = await captureGifFrame('audio-to-tab');
      const audioToTabOut = path.join(MEDIA_DIR, 'desktop-audio-to-tab.png');
      const audioToTabSize = optimizePngToBudget(
        ffmpeg,
        audioToTabRaw,
        audioToTabOut,
        MAX_SCREENSHOT_BYTES,
      );
      console.log(
        `[capture-media] docs/media/desktop-audio-to-tab.png: ${(audioToTabSize / 1024).toFixed(1)} KB (${audioToTabSize} B)`,
      );
      if (walkthroughDir) {
        fs.copyFileSync(audioToTabOut, path.join(walkthroughDir, 'desktop-audio-to-tab.png'));
      }

      // Frame 6: Outdoor Light on Cello Suite No. 1 (Prelude) -> desktop-light-score.png
      await page.goto(`${BASE_URL}/songs/sample-song-cello-suite-prelude`, {
        waitUntil: 'networkidle',
      });
      await page.getByTestId('desktop-theme-toggle-btn').click();
      await page.waitForTimeout(250);
      await page.locator('[data-testid="score-alphatab-mount"] svg').first().waitFor({
        state: 'visible',
        timeout: 20_000,
      });
      await page.waitForTimeout(850);
      const lightScoreRaw = await captureGifFrame('light-score');
      const lightScoreOut = path.join(MEDIA_DIR, 'desktop-light-score.png');
      const lightScoreSize = optimizePngToBudget(
        ffmpeg,
        lightScoreRaw,
        lightScoreOut,
        MAX_SCREENSHOT_BYTES,
      );
      console.log(
        `[capture-media] docs/media/desktop-light-score.png: ${(lightScoreSize / 1024).toFixed(1)} KB (${lightScoreSize} B)`,
      );
      if (walkthroughDir) {
        fs.copyFileSync(lightScoreOut, path.join(walkthroughDir, 'desktop-light-score.png'));
      }

      // Restore Dark Studio for Setlist, Stage Mode & Settings frames
      await page.getByTestId('desktop-theme-toggle-btn').click();
      await page.waitForTimeout(250);

      // Frame 7: Rehearsal Setlist with E Std -> Drop D tuning switch
      await page.goto(`${BASE_URL}/setlists/sample-setlist-rehearsal`, {
        waitUntil: 'networkidle',
      });
      await page.waitForTimeout(450);
      await captureGifFrame('rehearsal-setlist');

      // Frame 8: Stage Mode launched from Rehearsal Setlist on Cadillac -> desktop-setlist-stage.png
      await page.goto(
        `${BASE_URL}/songs/sample-song-wayfaring-stranger?fromSetlist=sample-setlist-rehearsal&item=sample-sl-item-1`,
        { waitUntil: 'networkidle' },
      );
      await page.getByTestId('pdf-page-counter').waitFor({ state: 'visible', timeout: 15_000 });
      await page.keyboard.press('g');
      await page.getByTestId('stage-hud-desktop').waitFor({ state: 'visible', timeout: 10_000 });
      await page.waitForTimeout(500);
      await page.evaluate(() => {
        const scroller = globalThis.document.querySelector('[data-stage-scroll-surface="true"]');
        if (scroller) scroller.scrollTop = 0;
      });
      await page.waitForTimeout(300);
      const stageRaw = await captureGifFrame('setlist-stage');
      const stageOut = path.join(MEDIA_DIR, 'desktop-setlist-stage.png');
      const stageSize = optimizePngToBudget(ffmpeg, stageRaw, stageOut, MAX_SCREENSHOT_BYTES);
      console.log(
        `[capture-media] docs/media/desktop-setlist-stage.png: ${(stageSize / 1024).toFixed(1)} KB (${stageSize} B)`,
      );
      if (walkthroughDir) {
        fs.copyFileSync(stageOut, path.join(walkthroughDir, 'desktop-setlist-stage.png'));
      }

      // Exit Stage Mode
      await page.keyboard.press('g');
      await page.waitForTimeout(300);

      // Frame 9: Settings & Sync showing Device Storage + Whipleash v2.4.1 footer
      await page.goto(`${BASE_URL}/settings`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const scroller = globalThis.document.querySelector('.overflow-y-auto');
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
      await page.waitForTimeout(250);
      const settingsFrame = await captureGifFrame('settings');
      if (walkthroughDir) {
        fs.copyFileSync(settingsFrame, path.join(walkthroughDir, 'desktop-settings-v241.png'));
      }

      await desktopCtx.close();

      // 3. Mobile 375x812 Trio + Walkthrough Proofs
      if (walkthroughDir) {
        // Fresh-profile Mobile WelcomeModal (proving mobile Row 2 & Row 3 copy)
        const mobileWelcomeCtx = await browser.newContext({
          viewport: { width: 375, height: 812 },
          hasTouch: true,
          isMobile: true,
          serviceWorkers: 'block',
        });
        const mwPage = await mobileWelcomeCtx.newPage();
        await mwPage.goto(BASE_URL, { waitUntil: 'networkidle' });
        await mwPage.getByTestId('welcome-modal').waitFor({ state: 'visible', timeout: 15_000 });
        await mwPage.waitForTimeout(350);
        await mwPage.screenshot({
          path: path.join(walkthroughDir, 'mobile-welcome-modal.png'),
          type: 'png',
        });
        await mobileWelcomeCtx.close();
      }

      const mobileCtx = await browser.newContext({
        viewport: { width: 375, height: 812 },
        hasTouch: true,
        isMobile: true,
        serviceWorkers: 'block',
      });
      const mPage = await mobileCtx.newPage();
      await mPage.addInitScript(() => {
        localStorage.setItem('whipleash:guideSeen', '1');
        // Force deterministic wakeLock 'denied' state when testing Mobile Stage Sheet proof
        Object.defineProperty(navigator, 'wakeLock', {
          configurable: true,
          value: {
            request: async () => {
              throw new DOMException('Blocked by policy', 'NotAllowedError');
            },
          },
        });
      });

      await mPage.goto(BASE_URL, { waitUntil: 'networkidle' });
      await mPage.waitForTimeout(600);
      const m1 = path.join(tmpDir, 'm1-home.png');
      await mPage.screenshot({ path: m1, type: 'png' });

      await mPage.goto(`${BASE_URL}/songs/sample-song-wayfaring-stranger`, {
        waitUntil: 'networkidle',
      });
      await mPage.getByTestId('audio-player-sample-block-ws-audio').waitFor({ state: 'visible' });
      await mPage.waitForTimeout(600);
      const m2 = path.join(tmpDir, 'm2-song.png');
      await mPage.screenshot({ path: m2, type: 'png' });

      await mPage.goto(`${BASE_URL}/setlists/sample-setlist-rehearsal`, {
        waitUntil: 'networkidle',
      });
      await mPage.waitForTimeout(500);
      const m3 = path.join(tmpDir, 'm3-setlist.png');
      await mPage.screenshot({ path: m3, type: 'png' });
      if (walkthroughDir) {
        fs.copyFileSync(m3, path.join(walkthroughDir, 'mobile-rehearsal-setlist.png'));
      }

      // Walkthrough Proof: Mobile Stage Sheet (sentence-case Gig cue, Stay awake blocked + Retry, unclipped bottom controls)
      if (walkthroughDir) {
        await mPage.goto(
          `${BASE_URL}/songs/sample-song-wayfaring-stranger?fromSetlist=sample-setlist-rehearsal&item=sample-sl-item-1`,
          { waitUntil: 'networkidle' },
        );
        await mPage.getByTestId('mobile-stage-slot').waitFor({ state: 'visible', timeout: 10_000 });
        await mPage.getByTestId('mobile-stage-slot').click();
        await mPage.getByTestId('stage-mobile-title-btn').waitFor({ state: 'visible', timeout: 10_000 });
        await mPage.getByTestId('stage-mobile-title-btn').click();
        await mPage.getByTestId('stage-mobile-sheet').waitFor({ state: 'visible', timeout: 10_000 });
        await mPage.waitForTimeout(350);
        await mPage.screenshot({
          path: path.join(walkthroughDir, 'mobile-stage-sheet.png'),
          type: 'png',
        });
      }

      await mobileCtx.close();

      await composeThreeUpMobile(browser, ffmpeg, tmpDir, [m1, m2, m3]);
      if (walkthroughDir) {
        fs.copyFileSync(
          path.join(MEDIA_DIR, 'mobile-ios-trio.png'),
          path.join(walkthroughDir, 'mobile-ios-trio.png'),
        );
      }

      // 4. Assemble palette-optimized demo.gif (<= 3.5 MB)
      buildDemoGif(ffmpeg, gifFrames, path.join(MEDIA_DIR, 'demo.gif'));
    } finally {
      await browser.close();
    }
  } finally {
    if (startedServer && server) {
      stopPreviewServer(server);
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[capture-media] FAILED:', err);
  process.exit(1);
});
