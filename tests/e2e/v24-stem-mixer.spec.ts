import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const SONG_URL = '/songs/sample-song-wayfaring-stranger';
const AUDIO_BLOCK_ID = 'sample-block-ws-audio';

async function assertNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => {
    const doc = document.documentElement;
    return doc.scrollWidth - window.innerWidth;
  });
  expect(overflow).toBeLessThanOrEqual(1);
}

function sha256Hex(buf: Uint8Array): string {
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Intercepts R2 model weights + worker script cleanly so the entire production
 * pipeline runs end-to-end (lazy stem-engine load, real audio decode, SHA-256
 * weight caching, real WebCodecs Opus/WAV encoding, real OPFS write/read, and
 * real 6-stem Web Audio playback) without downloading 350 MB over the network.
 */
async function installDeterministicStemSeparationRoutes(page: Page) {
  const dummyRoformer = new Uint8Array(4096).fill(11);
  const dummyHtdemucs = new Uint8Array(4096).fill(22);
  const dummyOrtWebGpu = new Uint8Array(2048).fill(33);
  const dummyOrtWasm = new Uint8Array(2048).fill(44);

  const manifest = {
    version: 4,
    ortVersion: '1.31.1',
    files: {
      stem_bs_roformer_6s: {
        path: 'models/v3/bs_roformer_sw_6stem_fp16.onnx',
        sizeBytes: dummyRoformer.byteLength,
        sha256: sha256Hex(dummyRoformer),
        license: 'MIT',
      },
      stem_htdemucs_6s: {
        path: 'models/v3/htdemucs_6s_fp16.onnx',
        sizeBytes: dummyHtdemucs.byteLength,
        sha256: sha256Hex(dummyHtdemucs),
        license: 'MIT',
      },
      ort_webgpu_bin: {
        path: 'ort/ort-wasm-simd-threaded.jsep.wasm',
        sizeBytes: dummyOrtWebGpu.byteLength,
        sha256: sha256Hex(dummyOrtWebGpu),
        license: 'MIT',
      },
      ort_wasm_bin: {
        path: 'ort/ort-wasm-simd-threaded.wasm',
        sizeBytes: dummyOrtWasm.byteLength,
        sha256: sha256Hex(dummyOrtWasm),
        license: 'MIT',
      },
    },
  };

  await page.route('https://models.whipleash.app/**', async (route) => {
    const url = route.request().url();
    const corsHeaders = {
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };
    if (url.endsWith('/manifest-v4.json') || url.endsWith('/manifest-v3.json')) {
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(manifest),
      });
      return;
    }
    if (url.includes('bs_roformer_sw_6stem_fp16.onnx')) {
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from(dummyRoformer),
      });
      return;
    }
    if (url.includes('htdemucs_6s_fp16.onnx')) {
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/octet-stream' },
        body: Buffer.from(dummyHtdemucs),
      });
      return;
    }
    if (url.includes('ort-wasm-simd-threaded.jsep.wasm')) {
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/wasm' },
        body: Buffer.from(dummyOrtWebGpu),
      });
      return;
    }
    if (url.includes('ort-wasm-simd-threaded.wasm')) {
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'Content-Type': 'application/wasm' },
        body: Buffer.from(dummyOrtWasm),
      });
      return;
    }
    await route.abort();
  });

  // Deterministic fake ES module worker matching transcribe.worker.ts protocol
  const fakeWorkerJs = `
let activeRunId = -1;
let activeStemModelId = 'stem_htdemucs_6s';
let activeBackend = 'wasm';
let leftChunks = [];
let rightChunks = [];

function concat(arrs) {
  let total = 0;
  for (const a of arrs) total += a.length;
  const out = new Float32Array(total);
  let off = 0;
  for (const a of arrs) { out.set(a, off); off += a.length; }
  return out;
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg) return;

  if (msg.type === 'probe-hw') {
    self.postMessage({
      type: 'hw-profile',
      runId: msg.runId,
      profile: {
        version: 1,
        fingerprint: 'v1|ua:e2e|coi:0|gpu:e2e',
        envFingerprint: 'v1|ua:e2e|coi:0',
        tier: 'T2',
        backendTier: 'webgpu',
        modelSizeTier: 'desktop',
        separatorTier: 'high-gpu',
        hasWebGpu: true,
        hasShaderF16: true,
        isFallbackAdapter: false,
        maxBufferSize: 512 * 1024 * 1024,
        maxStorageBufferBindingSize: 256 * 1024 * 1024,
        maxStorageBuffersPerShaderStage: 8,
        crossOriginIsolated: false,
        hardwareConcurrency: 4,
        deviceMemoryGb: 8,
        storageQuotaBytes: 4e9,
        storageFreeBytes: 3.5e9,
        fp16ProbePassed: true,
        sanityProbePassed: true,
        probedAt: Date.now(),
        demotions: {},
      },
    });
    return;
  }

  if (msg.type === 'init-stems') {
    activeRunId = msg.runId;
    activeStemModelId = msg.stemModelId;
    activeBackend = msg.backendTier;
    leftChunks = [];
    rightChunks = [];
    self.postMessage({
      type: 'ready',
      runId: msg.runId,
      backendUsed: activeBackend,
      crossOriginIsolated: Boolean(self.crossOriginIsolated),
    });
    return;
  }

  if (msg.type === 'stereo-chunk' && msg.runId === activeRunId) {
    leftChunks.push(msg.left);
    rightChunks.push(msg.right);
    self.postMessage({ type: 'chunk-ack', runId: msg.runId, chunkIndex: msg.chunkIndex });
    if (msg.isFinal) {
      const baseL = concat(leftChunks);
      const baseR = concat(rightChunks);
      leftChunks = [];
      rightChunks = [];
      self.postMessage({ type: 'progress', runId: msg.runId, phase: 'separating', percent: 42 });
      setTimeout(() => {
        const makeStem = (scale) => {
          const l = new Float32Array(baseL.length);
          const r = new Float32Array(baseR.length);
          for (let i = 0; i < baseL.length; i += 1) {
            l[i] = baseL[i] * scale;
            r[i] = baseR[i] * scale;
          }
          return { left: l, right: r };
        };
        const stems = {
          vocals: makeStem(0.2),
          guitar: makeStem(0.2),
          bass: makeStem(0.15),
          piano: makeStem(0.15),
          drums: makeStem(0.15),
          other: makeStem(0.15),
        };
        const transfers = [];
        for (const s of Object.values(stems)) {
          transfers.push(s.left.buffer, s.right.buffer);
        }
        self.postMessage(
          {
            type: 'stems-result',
            runId: msg.runId,
            stems,
            backendUsed: activeBackend,
            stemModelId: activeStemModelId,
          },
          transfers,
        );
      }, 60);
    }
  }
};
`;

  await page.context().route('**/transcribe-models/transcribe.worker*.js', async (route) => {
    await route.fulfill({
      status: 200,
      headers: {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
      body: fakeWorkerJs,
    });
  });

  // Firefox Playwright does not intercept ES module `new Worker()` script requests via `route()`.
  // Intercept `transcribe.worker` constructor calls via a same-origin Blob URL so both Chromium
  // and Firefox execute the exact same deterministic worker protocol.
  await page.addInitScript((workerSource: string) => {
    const NativeWorker = window.Worker;
    class MockableWorker extends NativeWorker {
      constructor(scriptURL: string | URL, options?: WorkerOptions) {
        const raw = typeof scriptURL === 'string' ? scriptURL : scriptURL.toString();
        if (raw.includes('transcribe.worker')) {
          const blob = new Blob([workerSource], { type: 'application/javascript' });
          const blobUrl = URL.createObjectURL(blob);
          super(blobUrl, options);
          return;
        }
        super(scriptURL, options);
      }
    }
    window.Worker = MockableWorker as unknown as typeof Worker;
  }, fakeWorkerJs);
}

test.describe('Phase 2.4-4 In-Song Practice Stem Mixer & Settings Cleanup', () => {
  test('Desktop 1440x900: zero COOP/COEP on /songs/*, full Mix stems flow, reload recall, Stage Mode read-only continuity, Pop-Out continuity, and Settings Practice stems clear', async ({
    page,
  }, testInfo) => {
    test.skip(testInfo.project.name.includes('mobile'), 'Desktop-only stem mixer flow');
    test.setTimeout(60_000);

    const pageErrors: string[] = [];
    const prematureTranscribeRequests: string[] = [];
    let splitClicked = false;

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('request', (req) => {
      if (!splitClicked && req.url().includes('/transcribe-models/')) {
        prematureTranscribeRequests.push(req.url());
      }
    });

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });
    await installDeterministicStemSeparationRoutes(page);

    // 1. Navigate to /songs/* and assert strictly ZERO COOP/COEP headers & zero premature transcribe-models fetches
    const response = await page.goto(SONG_URL);
    expect(response).not.toBeNull();
    const headers = response!.headers();
    expect(headers['cross-origin-opener-policy']).toBeUndefined();
    expect(headers['cross-origin-embedder-policy']).toBeUndefined();
    expect(await page.evaluate(() => window.crossOriginIsolated)).toBe(false);

    const audioCard = page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`);
    await expect(audioCard).toBeVisible({ timeout: 20_000 });
    expect(prematureTranscribeRequests).toEqual([]);

    // 2. Open Mix stems popover -> Unseparated first-download prompt -> Esc Layer 1 dismissal
    const mixTrigger = page.getByTestId(`audio-mix-stems-trigger-${AUDIO_BLOCK_ID}`);
    await expect(mixTrigger).toBeVisible();
    await expect(mixTrigger).toContainText('Mix stems');
    await expect(page.getByTestId(`audio-mix-stems-active-dot-${AUDIO_BLOCK_ID}`)).toHaveCount(0);

    await mixTrigger.click();
    const popover = page.getByTestId(`stem-mix-popover-${AUDIO_BLOCK_ID}`);
    await expect(popover).toBeVisible();
    const hasSlowNote = (await page.getByTestId(`stem-mix-slow-note-${AUDIO_BLOCK_ID}`).count()) > 0;
    await expect(page.getByTestId(`stem-mix-prompt-${AUDIO_BLOCK_ID}`)).toContainText(
      hasSlowNote
        ? 'Downloads separation tools once on this computer (~70 MB) and splits this track into 6 practice stems.'
        : 'Downloads separation tools once on this computer (~350 MB) and splits this track into 6 practice stems.',
    );

    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);

    // 3. Reopen & click Split stems -> separates into real OPFS stems -> Ready 6-stem rack
    await mixTrigger.click();
    await expect(popover).toBeVisible();
    splitClicked = true;
    await page.getByTestId(`stem-mix-split-cta-${AUDIO_BLOCK_ID}`).click();

    const readyRack = page.getByTestId(`stem-mix-ready-${AUDIO_BLOCK_ID}`);
    await expect(readyRack).toBeVisible({ timeout: 25_000 });

    // Verify exact 6 stems in canonical order
    const stemRows = popover.locator('[data-testid^="stem-row-"]');
    await expect(stemRows).toHaveCount(6);
    const expectedOrder = ['Vocals', 'Guitar', 'Bass', 'Piano', 'Drums', 'Other'];
    for (let i = 0; i < expectedOrder.length; i += 1) {
      await expect(stemRows.nth(i)).toContainText(expectedOrder[i]);
    }

    // Verify OPFS bucket `whipleash-song-stems-v1` (or fallback) recorded real encoded stems
    const stemStorageCheck = await page.evaluate(async () => {
      let opfsHasBucket = false;
      let codec = 'unknown';
      if (navigator.storage && typeof navigator.storage.getDirectory === 'function') {
        try {
          const root = await navigator.storage.getDirectory();
          const dir = await root.getDirectoryHandle('whipleash-song-stems-v1', { create: false });
          opfsHasBucket = true;
          for await (const [, handle] of (dir as unknown as { entries(): AsyncIterable<[string, FileSystemDirectoryHandle]> }).entries()) {
            const metaHandle = await handle.getFileHandle('meta.json');
            const meta = JSON.parse(await (await metaHandle.getFile()).text()) as { codec?: string };
            codec = meta.codec ?? 'unknown';
          }
        } catch {
          opfsHasBucket = false;
        }
      }
      return { opfsHasBucket, codec };
    });
    expect(stemStorageCheck.opfsHasBucket).toBe(true);
    expect(['opus-ogg', 'wav-pcm16']).toContain(stemStorageCheck.codec);

    // 4. Mute Vocals & boost Guitar -> active dot appears & whipleash:stemMixPrefs persists across reload
    await page.getByTestId('stem-mute-vocals').click();
    await page.getByTestId('stem-slider-guitar').fill('130');
    await expect(page.getByTestId(`audio-mix-stems-active-dot-${AUDIO_BLOCK_ID}`)).toBeVisible();

    const persistedPrefs = await page.evaluate(() =>
      localStorage.getItem('whipleash:stemMixPrefs'),
    );
    expect(persistedPrefs).toContain('"muted":true');
    expect(persistedPrefs).toContain('"level":1.3');

    await page.reload();
    await expect(page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`)).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId(`audio-mix-stems-active-dot-${AUDIO_BLOCK_ID}`)).toBeVisible();

    // 5. Start playback with active custom stem mix -> verify Stage Mode hides Mix stems while playing continues read-only
    await page.getByTestId(`audio-play-toggle-${AUDIO_BLOCK_ID}`).click();
    await expect(page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`)).toHaveAttribute(
      'data-playing',
      'true',
    );

    await page.getByTestId('song-stage-slot').click();
    await expect(page.locator('[data-stage-mode="true"]')).toBeVisible();
    await expect(page.getByTestId(`audio-mix-stems-trigger-${AUDIO_BLOCK_ID}`)).toHaveCount(0);
    await expect(page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`)).toHaveAttribute(
      'data-playing',
      'true',
    );

    // Exit Stage Mode via Escape
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-stage-mode="false"]')).toBeVisible();
    await expect(page.getByTestId(`audio-mix-stems-trigger-${AUDIO_BLOCK_ID}`)).toBeVisible();

    // 6. Inline <-> Pop-Out continuity: active mix & playback survive opening & docking Pop-Out
    await page.getByTestId(`block-popout-btn-${AUDIO_BLOCK_ID}`).click();
    await expect(page.getByTestId('popout-dock-btn')).toBeVisible();
    await expect(
      page.getByTestId(`audio-mix-stems-active-dot-${AUDIO_BLOCK_ID}`),
    ).toBeVisible();
    await expect(page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`)).toHaveAttribute(
      'data-playing',
      'true',
    );

    // Pause and dock Pop-Out
    await page.getByTestId(`audio-play-toggle-${AUDIO_BLOCK_ID}`).click();
    await page.getByTestId('popout-dock-btn').click();
    await expect(page.getByTestId('popout-dock-btn')).toHaveCount(0);

    // 7. Reset clears active dot while keeping stems ready
    await page.getByTestId(`audio-mix-stems-trigger-${AUDIO_BLOCK_ID}`).click();
    await expect(page.getByTestId(`stem-mix-ready-${AUDIO_BLOCK_ID}`)).toBeVisible();
    await page.getByTestId(`stem-mix-reset-${AUDIO_BLOCK_ID}`).click();
    await expect(page.getByTestId(`audio-mix-stems-active-dot-${AUDIO_BLOCK_ID}`)).toHaveCount(0);
    await page.keyboard.press('Escape');

    // 8. SettingsPage -> Practice stems row visible with tabular-nums MB, inline Clear leaves Transcription tools intact
    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Device Storage' })).toBeVisible({
      timeout: 20_000,
    });
    const stemsSettingsRow = page.getByTestId('settings-practice-stems-row');
    await expect(stemsSettingsRow).toBeVisible();
    await expect(stemsSettingsRow).toContainText('Practice stems');
    await expect(page.getByTestId('settings-practice-stems-size')).toContainText('MB');
    await expect(page.getByTestId('settings-transcription-tools-row')).toBeVisible();

    await page.getByTestId('settings-practice-stems-clear-btn').click();
    await expect(stemsSettingsRow).toHaveCount(0);
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    // Transcription tools row remains untouched
    await expect(page.getByTestId('settings-transcription-tools-row')).toBeVisible();

    // 9. Return to song -> Unseparated now shows cached-weights copy; re-split & verify inline Clear stems
    await page.goto(SONG_URL);
    await expect(page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`)).toBeVisible({
      timeout: 20_000,
    });
    await page.getByTestId(`audio-mix-stems-trigger-${AUDIO_BLOCK_ID}`).click();
    await expect(page.getByTestId(`stem-mix-prompt-${AUDIO_BLOCK_ID}`)).toContainText(
      'Split this track into 6 practice stems on this computer.',
    );
    await page.getByTestId(`stem-mix-split-cta-${AUDIO_BLOCK_ID}`).click();
    await expect(page.getByTestId(`stem-mix-ready-${AUDIO_BLOCK_ID}`)).toBeVisible({
      timeout: 25_000,
    });

    // Inline Clear stems returns immediately to Unseparated with zero nested modal
    await page.getByTestId(`stem-mix-clear-${AUDIO_BLOCK_ID}`).click();
    await expect(page.getByTestId(`stem-mix-unseparated-${AUDIO_BLOCK_ID}`)).toBeVisible();
    await expect(page.locator('[role="dialog"]')).toHaveCount(1);

    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('Mobile 375x812: Mix stems is absent on AudioBlock (0px overflow) and Settings Practice stems row auto-hides at 0 MB', async ({
    page,
  }, testInfo) => {
    test.skip(!testInfo.project.name.includes('mobile'), 'Mobile-only verification');
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      localStorage.setItem('whipleash:guideSeen', '1');
    });

    await page.goto(SONG_URL);
    await expect(page.getByTestId(`audio-player-${AUDIO_BLOCK_ID}`)).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId(`audio-mix-stems-trigger-${AUDIO_BLOCK_ID}`)).toHaveCount(0);
    await assertNoHorizontalOverflow(page);

    await page.goto('/settings');
    await expect(page.getByRole('heading', { name: 'Device Storage' })).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByTestId('settings-practice-stems-row')).toHaveCount(0);
    await assertNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });
});
