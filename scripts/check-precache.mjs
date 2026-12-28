import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT_DIR = process.cwd();
const DIST_DIR = path.resolve(ROOT_DIR, 'dist');
const PUBLIC_DIR = path.resolve(ROOT_DIR, 'public');
const SW_PATH = path.join(DIST_DIR, 'sw.js');
const MANIFEST_PATH = path.join(DIST_DIR, 'manifest.webmanifest');

const REQUIRED_RUNTIME_CACHES = [
  'whipleash-pdf-worker-v1',
  'whipleash-alphatab-engine-v1',
  'whipleash-soundfont-v1',
  'whipleash-transcribe-v2',
];

const MAX_DEMO_ASSETS_BYTES = 250 * 1024; // 250 KB
const MAX_DEMO_COVER_BYTES = 30 * 1024; // 30 KB Safari-safe cover budget
const MAX_OG_BANNER_BYTES = 150 * 1024; // 150 KB
const MAX_CLOUDFLARE_STATIC_FILE_BYTES = 25 * 1024 * 1024; // 25 MiB Cloudflare Pages cap

const FORBIDDEN_PATTERNS = [
  { label: 'alphatab/', regex: /(?:^|\/)alphatab\//i },
  { label: 'demo-assets/', regex: /(?:^|\/)demo-assets\//i },
  { label: 'og-banner.png', regex: /(?:^|\/)og-banner\.png$/i },
  { label: 'pdf.worker', regex: /pdf\.worker/i },
  { label: 'transcribe-models/', regex: /(?:^|\/)transcribe-models\//i },
  { label: '.onnx', regex: /\.onnx$/i },
  { label: 'ort-wasm', regex: /ort-wasm/i },
  { label: 'onnxruntime-web', regex: /onnxruntime-web/i },
];

/**
 * Extracts balanced `[...]` array literal starting at `openBracketIdx`.
 */
function sliceBalancedArray(source, openBracketIdx) {
  let depth = 0;
  let inString = null;
  let escaped = false;

  for (let i = openBracketIdx; i < source.length; i += 1) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
    } else if (ch === '[') {
      depth += 1;
    } else if (ch === ']') {
      depth -= 1;
      if (depth === 0) {
        return { slice: source.slice(openBracketIdx, i + 1), endIdx: i + 1 };
      }
    }
  }

  return null;
}

/**
 * Extracts precache manifest array literals from both `generateSW` (`precacheAndRoute([...])`)
 * and minified `injectManifest` bundles (`[{"revision":...,"url":...},...]`).
 */
function extractPrecacheArrays(source) {
  const arrays = [];
  const marker = 'precacheAndRoute(';
  let searchIdx = 0;

  while (searchIdx < source.length) {
    const callIdx = source.indexOf(marker, searchIdx);
    if (callIdx === -1) break;

    let i = callIdx + marker.length;
    while (i < source.length && /\s/.test(source[i])) i += 1;

    if (source[i] !== '[') {
      searchIdx = i;
      continue;
    }

    const res = sliceBalancedArray(source, i);
    if (!res) break;
    arrays.push(res.slice);
    searchIdx = res.endIdx;
  }

  if (arrays.length > 0) {
    return arrays;
  }

  // Fallback for minified `injectManifest` bundles where `precacheAndRoute` is renamed:
  // Workbox injects `[{"revision":...,"url":...}]` (or `{url:...,revision:...}`) as an array literal.
  const injectedStartRegex =
    /\[\s*\{\s*(?:["']?revision["']?\s*:\s*(?:null|["'][^"']*["'])\s*,\s*["']?url["']?\s*:|["']?url["']?\s*:\s*["'][^"']+["']\s*,\s*["']?revision["']?\s*:)/g;
  let match;
  while ((match = injectedStartRegex.exec(source)) !== null) {
    const res = sliceBalancedArray(source, match.index);
    if (res) {
      arrays.push(res.slice);
      injectedStartRegex.lastIndex = res.endIdx;
    }
  }

  return arrays;
}

/**
 * Parses precache URLs out of a precacheAndRoute([...]) array literal.
 */
function extractUrlsFromArrayLiteral(arrayLiteral) {
  const urls = [];

  // 1. Object entries: { url: "...", revision: ... } or { "url": "..." }
  const objectUrlRegex = /(?:^|[{,\s])["']?url["']?\s*:\s*["']([^"']+)["']/g;
  let match;
  while ((match = objectUrlRegex.exec(arrayLiteral)) !== null) {
    urls.push(match[1]);
  }

  // 2. Fallback for bare string entries inside array: ["index.html", ...]
  if (urls.length === 0) {
    const bareStringRegex = /["']([^"']+)["']/g;
    while ((match = bareStringRegex.exec(arrayLiteral)) !== null) {
      urls.push(match[1]);
    }
  }

  return urls;
}

/**
 * Collects local JS files imported by dist/sw.js (via importScripts or AMD define).
 */
function collectImportedScripts(swSource) {
  const referenced = new Set();

  const importScriptsRegex = /importScripts\(([^)]+)\)/g;
  let m;
  while ((m = importScriptsRegex.exec(swSource)) !== null) {
    const strRegex = /["']([^"']+)["']/g;
    let s;
    while ((s = strRegex.exec(m[1])) !== null) {
      referenced.add(s[1]);
    }
  }

  const defineDepsRegex = /define\(\s*\[([^\]]*)\]/g;
  while ((m = defineDepsRegex.exec(swSource)) !== null) {
    const strRegex = /["']([^"']+)["']/g;
    let s;
    while ((s = strRegex.exec(m[1])) !== null) {
      referenced.add(s[1]);
    }
  }

  const resolvedFiles = [];
  for (const raw of referenced) {
    if (/^https?:\/\//i.test(raw)) continue;
    const normalized = raw.endsWith('.js') || raw.endsWith('.mjs') ? raw : `${raw}.js`;
    const candidate = path.resolve(DIST_DIR, normalized.replace(/^\//, ''));
    if (candidate.startsWith(DIST_DIR) && fs.existsSync(candidate)) {
      resolvedFiles.push(candidate);
    }
  }

  return resolvedFiles;
}

const ALLOWED_COOP_HEADER_PATHS = new Set(['/audio-to-tab', '/audio-to-tab/']);
const ALLOWED_COEP_HEADER_PATHS = new Set([
  '/audio-to-tab',
  '/audio-to-tab/',
  '/transcribe-models/*',
  '/alphatab/alphaTab.worker.mjs',
]);

const REQUIRED_NO_CACHE_HEADER_PATHS = [
  '/',
  '/index.html',
  '/sw.js',
  '/home',
  '/library',
  '/setlists',
  '/setlists/*',
  '/songs/*',
  '/song/*',
  '/settings',
  '/audio-to-tab',
  '/audio-to-tab/',
  '/privacy',
  '/terms',
  '/share-target',
  '/clip',
];

const NO_CACHE_HEADER_REGEX = /^Cache-Control\s*:\s*no-cache,\s*no-store,\s*must-revalidate$/i;

function verifyCloudflareHeadersFile(filePath, label, errors) {
  if (!fs.existsSync(filePath)) {
    errors.push(`Missing Cloudflare Pages ${label}.`);
    return;
  }

  const headers = fs.readFileSync(filePath, 'utf8');
  const sections = parseCloudflareHeadersSections(headers);
  const headersByPath = new Map();
  for (const sec of sections) {
    const existing = headersByPath.get(sec.path) ?? [];
    existing.push(...sec.headers);
    headersByPath.set(sec.path, existing);
  }

  for (const routePath of REQUIRED_NO_CACHE_HEADER_PATHS) {
    const routeHeaders = headersByPath.get(routePath) ?? [];
    if (!routeHeaders.some((h) => NO_CACHE_HEADER_REGEX.test(h))) {
      errors.push(
        `${label} must set Cache-Control: no-cache, no-store, must-revalidate on "${routePath}".`,
      );
    }
  }

  const assetHeaders = headersByPath.get('/assets/*') ?? [];
  const assetCacheControls = assetHeaders.filter((h) => /^Cache-Control\s*:/i.test(h));
  if (
    assetCacheControls.length !== 1 ||
    !/\bimmutable\b/i.test(assetCacheControls[0])
  ) {
    errors.push(
      `${label} must set exactly one immutable Cache-Control header on "/assets/*".`,
    );
  }

  const wildcardHeaders = headersByPath.get('/*') ?? [];
  if (wildcardHeaders.some((h) => /^Cache-Control\s*:/i.test(h))) {
    errors.push(
      `${label} must NOT set Cache-Control under "/*" (would duplicate or override /assets/* immutable caching).`,
    );
  }

  // Strict per-route COOP/COEP verification: required on /audio-to-tab and /audio-to-tab/, forbidden on all other app routes
  let audioToTabHasCoop = false;
  let audioToTabHasCoep = false;
  let audioToTabSlashHasCoop = false;
  let audioToTabSlashHasCoep = false;
  for (const sec of sections) {
    for (const h of sec.headers) {
      if (/^Cross-Origin-Opener-Policy\s*:\s*same-origin$/i.test(h)) {
        if (sec.path === '/audio-to-tab') audioToTabHasCoop = true;
        if (sec.path === '/audio-to-tab/') audioToTabSlashHasCoop = true;
        if (!ALLOWED_COOP_HEADER_PATHS.has(sec.path)) {
          errors.push(
            `${label} must NOT set Cross-Origin-Opener-Policy: same-origin on "${sec.path}" (strictly /audio-to-tab only; breaks OAuth popups on core routes).`,
          );
        }
      }
      if (/^Cross-Origin-Embedder-Policy\s*:/i.test(h)) {
        if (sec.path === '/audio-to-tab' && /require-corp/i.test(h)) {
          audioToTabHasCoep = true;
        }
        if (sec.path === '/audio-to-tab/' && /require-corp/i.test(h)) {
          audioToTabSlashHasCoep = true;
        }
        if (!ALLOWED_COEP_HEADER_PATHS.has(sec.path)) {
          errors.push(
            `${label} must NOT set Cross-Origin-Embedder-Policy on "${sec.path}" (breaks YouTube embeds and third-party resources on core routes).`,
          );
        }
      }
    }
  }
  if (!audioToTabHasCoop || !audioToTabHasCoep || !audioToTabSlashHasCoop || !audioToTabSlashHasCoep) {
    errors.push(
      `${label} must set both Cross-Origin-Opener-Policy: same-origin and Cross-Origin-Embedder-Policy: require-corp on /audio-to-tab and /audio-to-tab/.`,
    );
  }

  if (/Content-Security-Policy[^\n]*script-src/i.test(headers)) {
    errors.push(`${label} must NOT include an unhashed script-src CSP header.`);
  }

  // Microphone must remain allowed for same-origin features (Record riff, Voice Memos, Tuner)
  if (/Permissions-Policy:[^\n]*microphone=\(\)/i.test(headers)) {
    errors.push(
      `${label} must NOT block same-origin microphone access (microphone=()); use microphone=(self).`,
    );
  }
  if (!/Permissions-Policy:[^\n]*microphone=\(self\)/i.test(headers)) {
    errors.push(
      `${label} must explicitly allow same-origin microphone access via Permissions-Policy: microphone=(self).`,
    );
  }
  if (!/Permissions-Policy:[^\n]*camera=\(\)/i.test(headers)) {
    errors.push(`${label} must keep camera=() blocked in Permissions-Policy.`);
  }
}

function parseCloudflareHeadersSections(raw) {
  const sections = [];
  let current = null;
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!/^\s/.test(rawLine)) {
      current = { path: trimmed, headers: [] };
      sections.push(current);
    } else if (current) {
      current.headers.push(trimmed);
    }
  }
  return sections;
}
function walkFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function verifyPublicAssetsAndEdgeConfig(errors) {
  // 1. Demo Pack size budget (<= 250 KB total, covers <= 30 KB each)
  const demoDir = path.join(PUBLIC_DIR, 'demo-assets');
  const demoFiles = walkFiles(demoDir);
  if (demoFiles.length === 0) {
    errors.push('Missing public/demo-assets/* original Demo Pack files.');
  } else {
    let demoTotal = 0;
    for (const file of demoFiles) {
      const stat = fs.statSync(file);
      demoTotal += stat.size;
      const base = path.basename(file);
      if (base.endsWith('-cover.png') && stat.size > MAX_DEMO_COVER_BYTES) {
        errors.push(`Demo cover ${base} exceeds 30 KB limit (${stat.size} bytes).`);
      }
    }
    if (demoTotal > MAX_DEMO_ASSETS_BYTES) {
      errors.push(
        `public/demo-assets/ total size (${demoTotal} bytes) exceeds 250 KB (${MAX_DEMO_ASSETS_BYTES} bytes) budget.`,
      );
    }
  }

  // 2. Precache-excluded OG banner (<= 150 KB)
  const ogBannerPath = path.join(PUBLIC_DIR, 'og-banner.png');
  if (!fs.existsSync(ogBannerPath)) {
    errors.push('Missing public/og-banner.png (1280x640, <= 150 KB).');
  } else {
    const ogSize = fs.statSync(ogBannerPath).size;
    if (ogSize > MAX_OG_BANNER_BYTES) {
      errors.push(
        `public/og-banner.png (${ogSize} bytes) exceeds 150 KB (${MAX_OG_BANNER_BYTES} bytes) budget.`,
      );
    }
  }

  // 3. Dedicated maskable PWA icon distinct from pwa-512x512.png
  const any512 = path.join(PUBLIC_DIR, 'pwa-512x512.png');
  const mask512 = path.join(PUBLIC_DIR, 'pwa-maskable-512x512.png');
  if (!fs.existsSync(mask512)) {
    errors.push('Missing dedicated public/pwa-maskable-512x512.png.');
  } else if (fs.existsSync(any512)) {
    const bufAny = fs.readFileSync(any512);
    const bufMask = fs.readFileSync(mask512);
    if (bufAny.equals(bufMask)) {
      errors.push('public/pwa-maskable-512x512.png must not be byte-identical to pwa-512x512.png.');
    }
  }

  // 4. Static brand SVGs strictly LED-free (Guardrail #11)
  for (const svgName of ['logo-mark.svg', 'favicon.svg']) {
    const svgPath = path.join(PUBLIC_DIR, svgName);
    if (!fs.existsSync(svgPath)) {
      errors.push(`Missing static brand asset public/${svgName}.`);
      continue;
    }
    const content = fs.readFileSync(svgPath, 'utf8');
    if (/<circle\b|sync-status-led/i.test(content)) {
      errors.push(`public/${svgName} must remain strictly LED-free.`);
    }
  }

  // 5. Cloudflare Pages _redirects & _headers safety checks
  const redirectsPath = path.join(PUBLIC_DIR, '_redirects');
  if (!fs.existsSync(redirectsPath)) {
    errors.push('Missing Cloudflare Pages public/_redirects.');
  } else {
    const redirects = fs.readFileSync(redirectsPath, 'utf8').trim();
    if (!/^\/\*\s+\/index\.html\s+200$/m.test(redirects)) {
      errors.push('public/_redirects must contain SPA fallback rule: /* /index.html 200');
    }
  }

  verifyCloudflareHeadersFile(path.join(PUBLIC_DIR, '_headers'), 'public/_headers', errors);
  verifyCloudflareHeadersFile(path.join(DIST_DIR, '_headers'), 'dist/_headers', errors);

  // 6. Audio-to-Tab ORT JS glue & R2 weight hygiene (ZERO .onnx/.wasm in public/ or dist/, < 25 MiB Cloudflare Pages limit)
  const publicAllFiles = walkFiles(PUBLIC_DIR);
  for (const file of publicAllFiles) {
    const rel = path.relative(PUBLIC_DIR, file).replace(/\\/g, '/');
    if (rel.toLowerCase().endsWith('.onnx')) {
      errors.push(`public/${rel}: .onnx model weights are strictly forbidden in public/ (must live on Cloudflare R2).`);
    }
    const stat = fs.statSync(file);
    if (stat.size >= MAX_CLOUDFLARE_STATIC_FILE_BYTES) {
      errors.push(
        `public/${rel} (${stat.size} bytes) exceeds Cloudflare Pages 25 MiB per-file limit.`,
      );
    }
  }

  const distAllFiles = walkFiles(DIST_DIR);
  for (const file of distAllFiles) {
    const rel = path.relative(DIST_DIR, file).replace(/\\/g, '/');
    if (rel.toLowerCase().endsWith('.onnx')) {
      errors.push(`dist/${rel}: .onnx model weights are strictly forbidden in dist/ (must live on Cloudflare R2).`);
    }
    const stat = fs.statSync(file);
    if (stat.size >= MAX_CLOUDFLARE_STATIC_FILE_BYTES) {
      errors.push(
        `dist/${rel} (${stat.size} bytes) exceeds Cloudflare Pages 25 MiB per-file limit.`,
      );
    }
  }

  const transcribeDir = path.join(PUBLIC_DIR, 'transcribe-models');
  const transcribeFiles = walkFiles(transcribeDir);
  if (transcribeFiles.length === 0) {
    errors.push('Missing public/transcribe-models/ort/* JS glue assets (run npm run sync:transcribe).');
  } else {
    const requiredRelative = [
      path.join('ort', 'ort.wasm.min.mjs'),
      path.join('ort', 'ort-wasm-simd-threaded.mjs'),
      path.join('ort', 'ort.webgpu.min.mjs'),
      path.join('ort', 'ort-wasm-simd-threaded.jsep.mjs'),
    ];
    for (const rel of requiredRelative) {
      if (!fs.existsSync(path.join(transcribeDir, rel))) {
        errors.push(`Missing required transcription asset public/transcribe-models/${rel.replace(/\\/g, '/')}.`);
      }
    }
    for (const file of transcribeFiles) {
      const rel = path.relative(PUBLIC_DIR, file).replace(/\\/g, '/');
      if (rel.toLowerCase().endsWith('.wasm')) {
        errors.push(`public/${rel}: ORT .wasm binaries must be hosted on Cloudflare R2 (not bundled in public/).`);
      }
    }
  }
}

function main() {
  if (!fs.existsSync(SW_PATH)) {
    console.error(`[check:precache] FAIL: Built service worker not found at ${SW_PATH}`);
    process.exit(1);
  }

  const swSource = fs.readFileSync(SW_PATH, 'utf8');
  const filesToInspect = [SW_PATH, ...collectImportedScripts(swSource)];

  const allUrls = [];
  for (const filePath of filesToInspect) {
    const content = filePath === SW_PATH ? swSource : fs.readFileSync(filePath, 'utf8');
    const arrays = extractPrecacheArrays(content);
    for (const arr of arrays) {
      allUrls.push(...extractUrlsFromArrayLiteral(arr));
    }
  }

  if (allUrls.length === 0) {
    console.error('[check:precache] FAIL: No precache entries found in dist/sw.js (or imported chunks).');
    process.exit(1);
  }

  const errors = [];
  const seen = new Map();

  for (const rawUrl of allUrls) {
    const normalized = rawUrl.replace(/^\.\//, '').replace(/^\/+/, '');
    const count = (seen.get(normalized) ?? 0) + 1;
    seen.set(normalized, count);

    for (const rule of FORBIDDEN_PATTERNS) {
      if (rule.regex.test(normalized)) {
        errors.push(`Forbidden precache URL matched "${rule.label}": ${rawUrl}`);
      }
    }
  }

  for (const [url, count] of seen.entries()) {
    if (count > 1) {
      errors.push(`Duplicate precache URL (${count}x): ${url}`);
    }
  }

  verifyPublicAssetsAndEdgeConfig(errors);

  // Verify injectManifest runtime caches & share_target contract
  for (const cacheName of REQUIRED_RUNTIME_CACHES) {
    if (!swSource.includes(cacheName)) {
      errors.push(`Built dist/sw.js is missing required runtime cache "${cacheName}".`);
    }
  }
  if (!swSource.includes('/share-target')) {
    errors.push('Built dist/sw.js is missing POST /share-target interception handler.');
  }

  if (!fs.existsSync(MANIFEST_PATH)) {
    errors.push(`Built web manifest not found at ${MANIFEST_PATH}`);
  } else {
    try {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
      if (
        !manifest.share_target ||
        manifest.share_target.action !== '/share-target' ||
        manifest.share_target.method !== 'POST'
      ) {
        errors.push('dist/manifest.webmanifest must register POST /share-target.');
      }
    } catch {
      errors.push('dist/manifest.webmanifest is not valid JSON.');
    }
  }

  // Verify index.html & core route chunks never eagerly preload or import /transcribe-models/*
  const distIndexHtml = path.join(DIST_DIR, 'index.html');
  if (fs.existsSync(distIndexHtml)) {
    const html = fs.readFileSync(distIndexHtml, 'utf8');
    if (/transcribe-models|transcribe-engine/i.test(html)) {
      errors.push(
        'dist/index.html must NOT preload or reference transcribe-models/* on initial app load.',
      );
    }
  }
  const distAssetsDir = path.join(DIST_DIR, 'assets');
  for (const file of walkFiles(distAssetsDir)) {
    const base = path.basename(file);
    if (/transcribe\.worker/i.test(base)) {
      errors.push(`Transcription worker asset must NOT be emitted under dist/assets/: ${base}`);
      continue;
    }
    if (!base.endsWith('.js') && !base.endsWith('.mjs')) continue;
    const content = fs.readFileSync(file, 'utf8');
    // Static `from "...transcribe-models/..."` is strictly forbidden in ALL assets (including AudioToTabPage)
    // so mounting /audio-to-tab triggers 0 fetches to /transcribe-models/* before clicking Transcribe selection.
    if (/\bfrom\s*["'][^"']*transcribe-models\//i.test(content)) {
      errors.push(
        `Chunk dist/assets/${base} must NOT statically import transcribe-models/* (must load lazily on click).`,
      );
    }
    if (
      !base.startsWith('AudioToTabPage-') &&
      !base.startsWith('SongPage-') &&
      /import\s*\(\s*["'][^"']*transcribe-models\//i.test(content)
    ) {
      errors.push(
        `Core route chunk dist/assets/${base} must NOT dynamically import transcribe-models/* (0 KB bloat on regular routes).`,
      );
    }
  }

  if (errors.length > 0) {
    console.error('[check:precache] FAIL:');
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `[check:precache] PASS: ${allUrls.length} unique precache URLs, asset budgets, maskable icon, and Cloudflare headers verified cleanly.`,
  );
}

main();
