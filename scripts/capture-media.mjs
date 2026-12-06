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
 * Optimizes a PNG cleanly using ffmpeg 2-pass palette quantization when raw PNG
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
  return spawn(process.execPath, [viteBin, 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'], {
    cwd: ROOT_DIR,
    stdio: 'ignore',
  });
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
          background: radial-gradient(circle at 82% 20%, rgba(245, 158, 11, 0.16), transparent 46%),
                      linear-gradient(135deg, #0E0E11 0%, #141419 55%, #0B0B0E 100%);
          color: #F4F4F5;
          font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 64px 72px;
          overflow: hidden;
        }
        .left {
          width: 670px;
          display: flex;
          flex-direction: column;
          gap: 24px;
        }
        .brand-row {
          display: flex;
          align-items: center;
          gap: 18px;
        }
        .mark-tile {
          width: 68px;
          height: 68px;
          border-radius: 16px;
          background: #16161B;
          border: 1.5px solid #2C2C36;
          display: flex;
          align-items: center;
          justify-content: center;
        }
        .wordmark {
          font-size: 46px;
          font-weight: 800;
          letter-spacing: -1.4px;
          color: #F4F4F5;
        }
        .ver-badge {
          font-size: 15px;
          font-weight: 700;
          color: #F59E0B;
          background: rgba(245, 158, 11, 0.14);
          border: 1px solid rgba(245, 158, 11, 0.42);
          padding: 5px 12px;
          border-radius: 999px;
          margin-left: 4px;
        }
        .headline {
          font-size: 42px;
          font-weight: 700;
          line-height: 1.16;
          letter-spacing: -1px;
          color: #F4F4F5;
        }
        .headline span { color: #F59E0B; }
        .sub {
          font-size: 20px;
          line-height: 1.5;
          color: #A1A1AA;
          max-width: 620px;
        }
        .pills {
          display: flex;
          flex-wrap: wrap;
          gap: 10px;
          margin-top: 4px;
        }
        .pill {
          font-size: 14px;
          font-weight: 600;
          color: #E4E4E7;
          background: #1B1B22;
          border: 1px solid #2C2C36;
          border-radius: 10px;
          padding: 9px 14px;
        }
        .footer {
          font-size: 15px;
          color: #9898A3;
          display: flex;
          align-items: center;
          gap: 12px;
          margin-top: 8px;
        }
        .footer strong { color: #F59E0B; font-weight: 600; }
        .card {
          width: 416px;
          background: #16161B;
          border: 1px solid #2C2C36;
          border-radius: 20px;
          padding: 24px;
          box-shadow: 0 24px 60px rgba(0,0,0,0.45);
          display: flex;
          flex-direction: column;
          gap: 16px;
        }
        .card-head {
          display: flex;
          justify-content: space-between;
          align-items: center;
          border-bottom: 1px solid #272730;
          padding-bottom: 14px;
        }
        .song-title { font-size: 19px; font-weight: 700; }
        .song-meta { font-size: 12px; color: #A1A1AA; margin-top: 4px; }
        .chip {
          font-size: 12px;
          font-weight: 600;
          color: #F59E0B;
          background: rgba(245, 158, 11, 0.14);
          border: 1px solid rgba(245, 158, 11, 0.35);
          padding: 4px 10px;
          border-radius: 8px;
        }
        .block {
          background: #0E0E11;
          border: 1px solid #272730;
          border-radius: 12px;
          padding: 14px 16px;
        }
        .block-label {
          font-size: 11px;
          font-weight: 700;
          letter-spacing: 0.08em;
          text-transform: uppercase;
          color: #9898A3;
          margin-bottom: 8px;
        }
        .chords {
          display: flex;
          gap: 8px;
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 15px;
          font-weight: 700;
          color: #F59E0B;
        }
        .chord-box {
          background: #1B1B22;
          border: 1px solid #32323D;
          border-radius: 8px;
          padding: 6px 11px;
        }
        .wave {
          height: 8px;
          border-radius: 999px;
          background: #22222A;
          position: relative;
          overflow: hidden;
          margin-top: 8px;
        }
        .wave-fill {
          position: absolute;
          left: 18%;
          width: 44%;
          top: 0;
          bottom: 0;
          background: rgba(245, 158, 11, 0.55);
          border-left: 2px solid #F59E0B;
          border-right: 2px solid #F59E0B;
        }
        .loops {
          display: flex;
          gap: 8px;
          margin-top: 10px;
        }
        .loop-pill {
          font-size: 12px;
          font-weight: 600;
          padding: 5px 10px;
          border-radius: 8px;
          background: #22222A;
          color: #E4E4E7;
          border: 1px solid #32323D;
        }
        .loop-pill.active {
          background: rgba(245, 158, 11, 0.16);
          color: #F59E0B;
          border-color: rgba(245, 158, 11, 0.42);
        }
        .tab-lines {
          font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
          font-size: 12.5px;
          line-height: 1.5;
          color: #D4D4D8;
          white-space: pre;
        }
      </style>
    </head>
    <body>
      <div class="left">
        <div class="brand-row">
          <div class="mark-tile">
            <svg viewBox="0 0 64 64" width="44" height="44" fill="none">
              <path d="M7 14H16L22 38L31 14H37.5L25.5 50H16.5L7 14Z" fill="#F59E0B"/>
              <path d="M38.5 25L42.5 38L48 14H57L47.5 50H38.5L34.5 37L38.5 25Z" fill="#F59E0B"/>
            </svg>
          </div>
          <div class="wordmark">Whipleash</div>
          <span class="ver-badge">v2.0</span>
        </div>

        <div class="headline">
          Offline-first <span>songbook</span>,<br />score reader &amp; stage studio.
        </div>

        <p class="sub">
          Lyrics, chords, Guitar Pro &amp; MusicXML scores, PDFs, audio A–B loops, metronome, and Bluetooth-pedal Stage Mode — zero backend servers.
        </p>

        <div class="pills">
          <span class="pill">Live Transpose &amp; Capo</span>
          <span class="pill">alphaTab Interactive Scores</span>
          <span class="pill">Audio A–B Loops</span>
          <span class="pill">Dropbox &amp; Google Drive BYOC</span>
        </div>

        <div class="footer">
          <strong>whipleash.app</strong>
          <span>·</span>
          <span>Open-Source GNU AGPLv3</span>
          <span>·</span>
          <span>100% Local-First PWA</span>
        </div>
      </div>

      <div class="card">
        <div class="card-head">
          <div>
            <div class="song-title">Midnight Static</div>
            <div class="song-meta">E Std · Key Em · 118 BPM · 4/4</div>
          </div>
          <span class="chip">Stage Ready</span>
        </div>

        <div class="block">
          <div class="block-label">Chord Chart · Transpose +0</div>
          <div class="chords">
            <span class="chord-box">Em9</span>
            <span class="chord-box">Cmaj7</span>
            <span class="chord-box">Gmaj7</span>
            <span class="chord-box">Dadd9</span>
          </div>
        </div>

        <div class="block">
          <div class="block-label">Practice Audio · 0.75× Pitch-Locked</div>
          <div class="wave"><div class="wave-fill"></div></div>
          <div class="loops">
            <span class="loop-pill active">Verse Groove</span>
            <span class="loop-pill">Chorus Lift</span>
            <span class="loop-pill">118 BPM Click</span>
          </div>
        </div>

        <div class="block">
          <div class="block-label">Drop D Riff · Tab &amp; Score</div>
          <div class="tab-lines">G|------2-----|----0--2-----|
D|----0-------|---3---------|
A|--0---------|-------------|
D|-0----------|-0-----------|</div>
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
  console.log(`[capture-media] public/og-banner.png: ${(size / 1024).toFixed(1)} KB`);
  if (size > MAX_OG_BYTES) {
    throw new Error(`public/og-banner.png exceeds 150 KB (${size} bytes)`);
  }
}

async function composeThreeUpMobile(browser, ffmpeg, tmpDir, mobilePaths) {
  const dataUrls = mobilePaths.map(
    (p) => `data:image/png;base64,${fs.readFileSync(p).toString('base64')}`,
  );
  const labels = ['Home & Repertoire', 'Song Studio & Loops', 'Setlist & Tuning Alerts'];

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
          background: linear-gradient(135deg, #0E0E11 0%, #16161B 100%);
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
          background: #22222A;
          border: 1.5px solid #3C3C49;
          box-shadow: 0 24px 48px rgba(0,0,0,0.55);
          overflow: hidden;
        }
        .phone img {
          width: 100%;
          height: 100%;
          border-radius: 25px;
          object-fit: cover;
          display: block;
        }
        .label {
          font-size: 14px;
          font-weight: 600;
          color: #A1A1AA;
          letter-spacing: 0.01em;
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
  const rawComp = path.join(tmpDir, 'mobile-3up-raw.png');
  await page.screenshot({ path: rawComp, type: 'png' });
  await page.close();

  const outPath = path.join(MEDIA_DIR, 'mobile-3up-ios.png');
  const size = optimizePngToBudget(ffmpeg, rawComp, outPath, MAX_SCREENSHOT_BYTES, 1280);
  console.log(`[capture-media] docs/media/mobile-3up-ios.png: ${(size / 1024).toFixed(1)} KB`);
  if (size > MAX_SCREENSHOT_BYTES) {
    throw new Error(`docs/media/mobile-3up-ios.png exceeds 250 KB (${size} bytes)`);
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
  // Repeat last frame per ffmpeg concat demuxer spec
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
      // 1. OG Banner (1280x640, <= 150 KB)
      await generateOgBanner(browser, ffmpeg, tmpDir);

      // 2. Desktop Capture & Demo GIF Walkthrough (1440x900)
      const desktopCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const page = await desktopCtx.newPage();
      const gifFrames = [];

      const captureGifFrame = async (name) => {
        const p = path.join(tmpDir, `gif-${gifFrames.length + 1}-${name}.png`);
        await page.screenshot({ path: p, type: 'png' });
        gifFrames.push(p);
        return p;
      };

      // Frame 1: Fresh-profile WelcomeModal
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.getByTestId('welcome-modal').waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForTimeout(350);
      const welcomeFrame = await captureGifFrame('welcome');
      if (walkthroughDir) {
        fs.copyFileSync(welcomeFrame, path.join(walkthroughDir, 'phase8-desktop-welcome.png'));
      }

      // Frame 2: Click Explore Demo Song -> Midnight Static (Demo)
      await page.getByTestId('welcome-explore-demo-btn').click();
      await page.waitForURL(/sample-song-midnight-static/);
      await page.getByTestId('pdf-page-counter').waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForTimeout(700);
      await captureGifFrame('midnight-studio');

      // Frame 3: Pop out PDF Lead Chart into Side Reader -> also Screenshot #1 (desktop-song-studio.png)
      await page.getByTestId('block-popout-btn-sample-block-ms-pdf').click();
      await page.getByTestId('universal-popout-side-desktop').waitFor({ state: 'visible' });
      await page.waitForTimeout(700);
      const studioRaw = await captureGifFrame('side-reader');
      const studioSize = optimizePngToBudget(
        ffmpeg,
        studioRaw,
        path.join(MEDIA_DIR, 'desktop-song-studio.png'),
        MAX_SCREENSHOT_BYTES,
      );
      console.log(`[capture-media] docs/media/desktop-song-studio.png: ${(studioSize / 1024).toFixed(1)} KB`);

      // Frame 4: Switch to Outdoor High-Contrast Light & enter Stage Mode -> Screenshot #3 (outdoor-light-stage.png)
      await page.getByTestId('desktop-theme-toggle-btn').click();
      await page.waitForTimeout(350);
      await captureGifFrame('outdoor-light');

      await page.keyboard.press('g');
      await page.waitForTimeout(550);
      const stageRaw = await captureGifFrame('stage-mode');
      const stageSize = optimizePngToBudget(
        ffmpeg,
        stageRaw,
        path.join(MEDIA_DIR, 'outdoor-light-stage.png'),
        MAX_SCREENSHOT_BYTES,
      );
      console.log(`[capture-media] docs/media/outdoor-light-stage.png: ${(stageSize / 1024).toFixed(1)} KB`);

      // Exit Stage Mode & restore Dark Studio
      await page.keyboard.press('g');
      await page.waitForTimeout(300);
      await page.getByTestId('desktop-theme-toggle-btn').click();
      await page.waitForTimeout(300);

      // Frame 5: Amber Horizon (Demo) -> alphaTab 8-bar Drop D Score -> Screenshot #2 (desktop-score-split.png)
      await page.goto(`${BASE_URL}/songs/sample-song-amber-horizon`, { waitUntil: 'networkidle' });
      await page.locator('[data-testid="score-alphatab-mount"] svg').first().waitFor({
        state: 'visible',
        timeout: 20_000,
      });
      await page.waitForTimeout(800);
      const scoreRaw = await captureGifFrame('amber-score');
      const scoreSize = optimizePngToBudget(
        ffmpeg,
        scoreRaw,
        path.join(MEDIA_DIR, 'desktop-score-split.png'),
        MAX_SCREENSHOT_BYTES,
      );
      console.log(`[capture-media] docs/media/desktop-score-split.png: ${(scoreSize / 1024).toFixed(1)} KB`);

      // Frame 6: Friday Gig (Demo) Setlist with Drop D tuning alert
      await page.goto(`${BASE_URL}/setlists/sample-setlist-friday-gig`, {
        waitUntil: 'networkidle',
      });
      await page.waitForTimeout(450);
      await captureGifFrame('setlist');

      // Frame 7: Settings & Sync
      await page.goto(`${BASE_URL}/settings`, { waitUntil: 'networkidle' });
      await page.waitForTimeout(400);
      await page.evaluate(() => {
        const scroller = globalThis.document.querySelector('.overflow-y-auto');
        if (scroller) scroller.scrollTop = scroller.scrollHeight;
      });
      await page.waitForTimeout(250);
      const settingsFrame = await captureGifFrame('settings');
      if (walkthroughDir) {
        fs.copyFileSync(settingsFrame, path.join(walkthroughDir, 'phase8-desktop-settings.png'));
      }

      await desktopCtx.close();

      // 3. Mobile 375x812 3-Up Composite -> Screenshot #4 (mobile-3up-ios.png)
      const mobileCtx = await browser.newContext({
        viewport: { width: 375, height: 812 },
        hasTouch: true,
        isMobile: true,
      });
      const mPage = await mobileCtx.newPage();
      await mPage.addInitScript(() => {
        localStorage.setItem('whipleash:guideSeen', '1');
      });

      await mPage.goto(BASE_URL, { waitUntil: 'networkidle' });
      await mPage.waitForTimeout(600);
      const m1 = path.join(tmpDir, 'm1-home.png');
      await mPage.screenshot({ path: m1, type: 'png' });

      await mPage.goto(`${BASE_URL}/songs/sample-song-midnight-static`, {
        waitUntil: 'networkidle',
      });
      await mPage.getByTestId('audio-player-sample-block-ms-audio').waitFor({ state: 'visible' });
      await mPage.waitForTimeout(600);
      const m2 = path.join(tmpDir, 'm2-song.png');
      await mPage.screenshot({ path: m2, type: 'png' });
      if (walkthroughDir) {
        fs.copyFileSync(m2, path.join(walkthroughDir, 'phase8-mobile-song.png'));
      }

      await mPage.goto(`${BASE_URL}/setlists/sample-setlist-friday-gig`, {
        waitUntil: 'networkidle',
      });
      await mPage.waitForTimeout(500);
      const m3 = path.join(tmpDir, 'm3-setlist.png');
      await mPage.screenshot({ path: m3, type: 'png' });

      await mobileCtx.close();

      // Offline Mobile Demo Media Fallback screenshot for Walkthrough verification
      if (walkthroughDir) {
        const offlineCtx = await browser.newContext({
          viewport: { width: 375, height: 812 },
          hasTouch: true,
          isMobile: true,
        });
        const oPage = await offlineCtx.newPage();
        await oPage.route('**/demo-assets/**', (route) => route.abort('internetdisconnected'));
        await oPage.addInitScript(() => {
          localStorage.setItem('whipleash:guideSeen', '1');
        });
        await oPage.goto(`${BASE_URL}/songs/sample-song-midnight-static`, {
          waitUntil: 'domcontentloaded',
        });
        await oPage.getByTestId('demo-media-offline-card').first().waitFor({
          state: 'visible',
          timeout: 15_000,
        });
        await offlineCtx.setOffline(true);
        await oPage.waitForTimeout(300);
        await oPage.getByTestId('demo-media-offline-card').first().scrollIntoViewIfNeeded();
        await oPage.waitForTimeout(250);
        await oPage.screenshot({
          path: path.join(walkthroughDir, 'phase8-mobile-offline-fallback.png'),
          type: 'png',
        });
        await offlineCtx.close();
      }

      await composeThreeUpMobile(browser, ffmpeg, tmpDir, [m1, m2, m3]);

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
  console.error('[capture-media] FAIL:', err);
  process.exit(1);
});
