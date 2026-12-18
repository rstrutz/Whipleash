import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT_DIR = process.cwd();
const ORT_SRC_DIST = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'dist');
const TARGET_DIR = path.join(ROOT_DIR, 'public', 'transcribe-models');
const ORT_TARGET_DIR = path.join(TARGET_DIR, 'ort');
const MANIFEST_PATH = path.join(TARGET_DIR, 'manifest.json');

// Safely under Cloudflare Pages' 25 MiB (26,214,400 bytes) per-file static asset limit
const MAX_STATIC_ASSET_BYTES = 24 * 1024 * 1024;
const MANIFEST_VERSION = 1;

const ORT_FILES_TO_COPY = [
  { from: 'ort.wasm.min.mjs', to: 'ort/ort.wasm.min.mjs', tier: 'wasm' },
  { from: 'ort-wasm-simd-threaded.mjs', to: 'ort/ort-wasm-simd-threaded.mjs', tier: 'wasm' },
  { from: 'ort-wasm-simd-threaded.wasm', to: 'ort/ort-wasm-simd-threaded.wasm', tier: 'wasm' },
  { from: 'ort.webgpu.min.mjs', to: 'ort/ort.webgpu.min.mjs', tier: 'webgpu' },
  {
    from: 'ort-wasm-simd-threaded.jsep.mjs',
    to: 'ort/ort-wasm-simd-threaded.jsep.mjs',
    tier: 'webgpu',
  },
  {
    from: 'ort-wasm-simd-threaded.jsep.wasm',
    to: 'ort/ort-wasm-simd-threaded.jsep.wasm',
    tier: 'webgpu',
  },
];

const MODEL_FILES = [
  {
    fileName: 'basic-pitch-nmp.onnx',
    url: 'https://raw.githubusercontent.com/spotify/basic-pitch/main/basic_pitch/saved_models/icassp_2022/nmp.onnx',
    sha256: '2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec',
    license: 'Apache-2.0',
  },
  {
    fileName: 'beat-this-small0-int8.onnx',
    url: 'https://huggingface.co/danmor/guitab/resolve/main/beat_this_small0_int8.onnx',
    sha256: '115a9fd4384e90a64cd43febb406f7379eb1383e026bbcbb9e2421caccaf9d5f',
    license: 'MIT',
  },
];

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    sizeBytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
  };
}

async function ensureModelFiles(forceFetch) {
  fs.mkdirSync(TARGET_DIR, { recursive: true });
  const results = [];

  for (const model of MODEL_FILES) {
    const dstPath = path.join(TARGET_DIR, model.fileName);
    const needsDownload = forceFetch || !fs.existsSync(dstPath);

    if (needsDownload) {
      console.log(`[sync:transcribe] Fetching ${model.fileName} from ${model.url} ...`);
      const res = await fetch(model.url, { redirect: 'follow' });
      if (!res.ok) {
        throw new Error(`Failed to fetch ${model.fileName}: HTTP ${res.status} (${model.url})`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(dstPath, buf);
    }

    const { sizeBytes, sha256 } = sha256File(dstPath);
    if (sha256 !== model.sha256) {
      throw new Error(
        `SHA-256 mismatch for ${model.fileName}: expected ${model.sha256}, got ${sha256}. Re-run with --fetch to restore.`,
      );
    }
    if (sizeBytes <= 0 || sizeBytes > MAX_STATIC_ASSET_BYTES) {
      throw new Error(
        `${model.fileName} size (${sizeBytes} bytes) is outside valid Cloudflare Pages budget (<= ${MAX_STATIC_ASSET_BYTES} bytes).`,
      );
    }

    results.push({
      path: model.fileName,
      sizeBytes,
      sha256,
      tier: 'common',
      license: model.license,
    });
  }

  return results;
}

function syncOrtRuntimeFiles() {
  if (!fs.existsSync(ORT_SRC_DIST)) {
    throw new Error(`Missing onnxruntime-web dist directory at ${ORT_SRC_DIST}`);
  }

  fs.mkdirSync(ORT_TARGET_DIR, { recursive: true });
  const results = [];

  for (const item of ORT_FILES_TO_COPY) {
    const srcPath = path.join(ORT_SRC_DIST, item.from);
    const dstPath = path.join(TARGET_DIR, item.to);

    if (!fs.existsSync(srcPath)) {
      throw new Error(`Required onnxruntime-web runtime file missing: ${srcPath}`);
    }

    fs.copyFileSync(srcPath, dstPath);
    const { sizeBytes, sha256 } = sha256File(dstPath);
    if (sizeBytes <= 0 || sizeBytes > MAX_STATIC_ASSET_BYTES) {
      throw new Error(
        `${item.to} size (${sizeBytes} bytes) exceeds Cloudflare Pages per-file budget (<= ${MAX_STATIC_ASSET_BYTES} bytes).`,
      );
    }

    results.push({
      path: item.to,
      sizeBytes,
      sha256,
      tier: item.tier,
      license: 'MIT',
    });
  }

  return results;
}

async function main() {
  const forceFetch = process.argv.includes('--fetch');
  const modelEntries = await ensureModelFiles(forceFetch);
  const ortEntries = syncOrtRuntimeFiles();

  const ortPkgPath = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'package.json');
  const ortVersion = JSON.parse(fs.readFileSync(ortPkgPath, 'utf8')).version;

  const manifest = {
    version: MANIFEST_VERSION,
    ortVersion,
    files: [...modelEntries, ...ortEntries],
  };

  fs.writeFileSync(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(
    `[sync:transcribe] Verified ${modelEntries.length} ONNX models and synced ${ortEntries.length} ORT v${ortVersion} runtime assets to public/transcribe-models/.`,
  );
}

main().catch((err) => {
  console.error('[sync:transcribe] FAIL:', err);
  process.exit(1);
});
