import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const ROOT_DIR = process.cwd();
const ORT_SRC_DIST = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'dist');
const TARGET_DIR = path.join(ROOT_DIR, 'public', 'transcribe-models');
const ORT_TARGET_DIR = path.join(TARGET_DIR, 'ort');

// Same-origin JS glue files stay tiny (< 256 KB each) so Worker dynamic imports & Emscripten
// pthread workers stay strictly same-origin under COEP: require-corp, while large .wasm binaries
// (including 28.15 MiB JSEP WASM) and all .onnx weights live lazily on Cloudflare R2.
const MAX_GLUE_FILE_BYTES = 256 * 1024;

const ORT_JS_FILES_TO_COPY = [
  'ort.wasm.min.mjs',
  'ort-wasm-simd-threaded.mjs',
  'ort.webgpu.min.mjs',
  'ort-wasm-simd-threaded.jsep.mjs',
];

function cleanupLegacyLocalAssets() {
  if (!fs.existsSync(TARGET_DIR)) return;

  for (const entry of fs.readdirSync(TARGET_DIR, { withFileTypes: true })) {
    const full = path.join(TARGET_DIR, entry.name);
    if (entry.isFile() && (entry.name.endsWith('.onnx') || entry.name === 'manifest.json')) {
      fs.rmSync(full, { force: true });
    }
  }

  if (fs.existsSync(ORT_TARGET_DIR)) {
    const keepSet = new Set(ORT_JS_FILES_TO_COPY);
    for (const entry of fs.readdirSync(ORT_TARGET_DIR, { withFileTypes: true })) {
      const full = path.join(ORT_TARGET_DIR, entry.name);
      if (entry.isFile() && !keepSet.has(entry.name)) {
        fs.rmSync(full, { force: true });
      }
    }
  }
}

function syncOrtJsGlueFiles() {
  if (!fs.existsSync(ORT_SRC_DIST)) {
    throw new Error(`Missing onnxruntime-web dist directory at ${ORT_SRC_DIST}`);
  }

  cleanupLegacyLocalAssets();
  fs.mkdirSync(ORT_TARGET_DIR, { recursive: true });

  let totalBytes = 0;
  for (const fileName of ORT_JS_FILES_TO_COPY) {
    const srcPath = path.join(ORT_SRC_DIST, fileName);
    const dstPath = path.join(ORT_TARGET_DIR, fileName);

    if (!fs.existsSync(srcPath)) {
      throw new Error(`Required onnxruntime-web runtime file missing: ${srcPath}`);
    }

    fs.copyFileSync(srcPath, dstPath);
    const sizeBytes = fs.statSync(dstPath).size;
    if (sizeBytes <= 0 || sizeBytes > MAX_GLUE_FILE_BYTES) {
      throw new Error(
        `ort/${fileName} size (${sizeBytes} bytes) is outside expected JS glue budget (<= ${MAX_GLUE_FILE_BYTES} bytes).`,
      );
    }
    totalBytes += sizeBytes;
  }

  const ortPkgPath = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'package.json');
  const ortVersion = JSON.parse(fs.readFileSync(ortPkgPath, 'utf8')).version;

  console.log(
    `[sync:transcribe] Synced ${ORT_JS_FILES_TO_COPY.length} ORT v${ortVersion} JS glue files (${Math.round(totalBytes / 1024)} KB) to public/transcribe-models/ort/ (0 local .onnx/.wasm).`,
  );
}

try {
  syncOrtJsGlueFiles();
} catch (err) {
  console.error('[sync:transcribe] FAIL:', err);
  process.exit(1);
}
