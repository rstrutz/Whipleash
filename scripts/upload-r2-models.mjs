import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import * as ort from 'onnxruntime-web/wasm';

const ROOT_DIR = process.cwd();
const CACHE_DIR = path.join(ROOT_DIR, '.cache', 'r2-models');
const ENV_LOCAL_PATH = path.join(ROOT_DIR, '.env.local');
const ORT_DIST_DIR = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'dist');
const ORT_PKG_PATH = path.join(ROOT_DIR, 'node_modules', 'onnxruntime-web', 'package.json');

const MANIFEST_VERSION = 2;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const MANIFEST_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=86400';

const ortVersion = JSON.parse(fs.readFileSync(ORT_PKG_PATH, 'utf8')).version;

const UPSTREAM_MODELS = [
  {
    id: 'guitab_e25',
    r2Key: 'models/v2/guitab_e25.onnx',
    localName: 'guitab_e25.onnx',
    url: 'https://huggingface.co/danmor/guitab/resolve/main/guitab_e25.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'danmor/guitab',
    contentType: 'application/octet-stream',
    check: {
      inputs: { x: [1, 432, 288] },
      outputs: { tab: [1, 432, 6, 21], onset: [1, 432, 6] },
    },
  },
  {
    id: 'guitab_e24',
    r2Key: 'models/v2/guitab_e24.onnx',
    localName: 'guitab_e24.onnx',
    url: 'https://huggingface.co/danmor/guitab/resolve/main/guitab_e24.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'danmor/guitab',
    contentType: 'application/octet-stream',
    check: {
      inputs: { x: [1, 432, 288] },
      outputs: { tab: [1, 432, 6, 21], onset: [1, 432, 6] },
    },
  },
  {
    id: 'chord_model',
    r2Key: 'models/v2/chord_model.onnx',
    localName: 'chord_model.onnx',
    url: 'https://huggingface.co/danmor/guitab/resolve/main/chord_model.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'danmor/guitab',
    contentType: 'application/octet-stream',
    check: {
      inputs: { pcf: [1, 16, 6, 12], glob: [1, 16, 6] },
      outputs: { logits: [1, 16, 121] },
    },
  },
  {
    id: 'beat_this_final0',
    r2Key: 'models/v2/beat_this_final0_int8.onnx',
    localName: 'beat_this_final0_int8.onnx',
    url: 'https://huggingface.co/danmor/guitab/resolve/main/beat_this_final0_int8.onnx',
    license: 'MIT',
    source: 'danmor/guitab (CPJKU/beat_this)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { x: [1, 1500, 128] },
      outputs: { beat: [1, 1500], downbeat: [1, 1500] },
    },
  },
  {
    id: 'beat_this_small0',
    r2Key: 'models/v2/beat_this_small0_int8.onnx',
    localName: 'beat_this_small0_int8.onnx',
    url: 'https://huggingface.co/danmor/guitab/resolve/main/beat_this_small0_int8.onnx',
    license: 'MIT',
    source: 'danmor/guitab (CPJKU/beat_this)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { x: [1, 1500, 128] },
      outputs: { beat: [1, 1500], downbeat: [1, 1500] },
    },
  },
  {
    id: 'cqt156',
    r2Key: 'models/v2/cqt156.onnx',
    localName: 'cqt156.onnx',
    url: 'https://huggingface.co/mazun/rekord/resolve/main/cqt156.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'mazun/rekord',
    contentType: 'application/octet-stream',
    check: {
      inputs: { audio: [1, 109869] },
      outputs: { cqt_mag: [1, 156, 264] },
    },
  },
  {
    id: 'okarina_l',
    r2Key: 'models/v2/okarina_l.onnx',
    localName: 'okarina_l.onnx',
    url: 'https://huggingface.co/mazun/rekord/resolve/main/okarina_l.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'mazun/rekord',
    contentType: 'application/octet-stream',
    check: {
      inputs: { cqt_mag: [1, 156, 264] },
      outputs: {
        onset: [1, 3, 156, 88],
        sustain: [1, 3, 156, 88],
        offset: [1, 3, 156, 88],
      },
      isOkarina: true,
    },
  },
  {
    id: 'okarina_m',
    r2Key: 'models/v2/okarina_m.onnx',
    localName: 'okarina_m.onnx',
    url: 'https://huggingface.co/mazun/rekord/resolve/main/okarina_m.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'mazun/rekord',
    contentType: 'application/octet-stream',
    check: {
      inputs: { cqt_mag: [1, 156, 264] },
      outputs: {
        onset: [1, 3, 156, 88],
        sustain: [1, 3, 156, 88],
        offset: [1, 3, 156, 88],
      },
      isOkarina: true,
    },
  },
  {
    id: 'logmel',
    r2Key: 'models/v2/logmel.onnx',
    localName: 'logmel.onnx',
    url: 'https://huggingface.co/mazun/rekord/resolve/main/logmel.onnx',
    license: 'MIT',
    source: 'mazun/rekord (CPJKU/beat_this)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { audio: [22050] },
      outputs: { spect: [48, 128] },
    },
  },
];

const GUITAB_DSP_ASSET = {
  id: 'guitab_dsp',
  r2Key: 'models/v2/guitab-dsp.json',
  localName: 'guitab-dsp.json',
  url: 'https://raw.githubusercontent.com/DanieleMorotti/guitab/main/docs/assets/dsp.json',
  license: 'MIT',
  source: 'DanieleMorotti/guitab',
  contentType: 'application/json; charset=utf-8',
};

const ORT_WASM_ASSETS = [
  {
    id: 'ort_wasm_bin',
    r2Key: `ort/${ortVersion}/ort-wasm-simd-threaded.wasm`,
    srcPath: path.join(ORT_DIST_DIR, 'ort-wasm-simd-threaded.wasm'),
    license: 'MIT',
    source: `onnxruntime-web@${ortVersion}`,
    contentType: 'application/wasm',
  },
  {
    id: 'ort_webgpu_bin',
    r2Key: `ort/${ortVersion}/ort-wasm-simd-threaded.jsep.wasm`,
    srcPath: path.join(ORT_DIST_DIR, 'ort-wasm-simd-threaded.jsep.wasm'),
    license: 'MIT',
    source: `onnxruntime-web@${ortVersion}`,
    contentType: 'application/wasm',
  },
];

function loadEnvLocal() {
  const vars = {};
  if (fs.existsSync(ENV_LOCAL_PATH)) {
    const raw = fs.readFileSync(ENV_LOCAL_PATH, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq <= 0) continue;
      const k = trimmed.slice(0, eq).trim();
      const v = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
      vars[k] = v;
    }
  }
  return { ...vars, ...process.env };
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function awsUriEncode(str, encodeSlash = true) {
  return encodeURIComponent(str)
    .replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%2F/g, encodeSlash ? '%2F' : '/');
}

/**
 * Minimal zero-dependency ONNX ModelProto `metadata_props` (field 14) protobuf wire parser.
 * Reads key/value metadata entries (such as Okarina's `parts`, `thresholds_f8`, `thresholds_f16`,
 * `thresholds_off`) without loading external protobuf libraries.
 */
function parseOnnxMetadataProps(buffer) {
  const props = {};
  const len = buffer.length;
  let pos = 0;

  function readVarint() {
    let result = 0n;
    let shift = 0n;
    while (pos < len) {
      const b = buffer[pos++];
      result |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return Number(result);
      shift += 7n;
    }
    throw new Error('Unexpected EOF while reading protobuf varint');
  }

  function parseStringStringEntry(start, end) {
    let p = start;
    let key = '';
    let val = '';
    while (p < end) {
      let tag = 0;
      let shift = 0;
      while (p < end) {
        const b = buffer[p++];
        tag |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      const fieldNum = tag >>> 3;
      const wireType = tag & 7;
      if (wireType !== 2) break;
      let strLen = 0;
      shift = 0;
      while (p < end) {
        const b = buffer[p++];
        strLen |= (b & 0x7f) << shift;
        if ((b & 0x80) === 0) break;
        shift += 7;
      }
      const str = buffer.subarray(p, p + strLen).toString('utf8');
      p += strLen;
      if (fieldNum === 1) key = str;
      else if (fieldNum === 2) val = str;
    }
    if (key) props[key] = val;
  }

  while (pos < len) {
    const tag = readVarint();
    const fieldNum = tag >>> 3;
    const wireType = tag & 7;
    if (wireType === 0) {
      readVarint();
    } else if (wireType === 1) {
      pos += 8;
    } else if (wireType === 2) {
      const byteLen = readVarint();
      if (fieldNum === 14) {
        parseStringStringEntry(pos, pos + byteLen);
      }
      pos += byteLen;
    } else if (wireType === 5) {
      pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wireType ${wireType} at byte ${pos}`);
    }
  }

  return props;
}

async function downloadFile(url, dstPath, forceDownload) {
  if (!forceDownload && fs.existsSync(dstPath) && fs.statSync(dstPath).size > 0) {
    return fs.readFileSync(dstPath);
  }
  console.log(`[r2:upload] Downloading ${path.basename(dstPath)} from ${url} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${res.status}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  fs.writeFileSync(dstPath, buf);
  return buf;
}

async function ensureGuitabDspJson(forceDownload) {
  const dstPath = path.join(CACHE_DIR, GUITAB_DSP_ASSET.localName);
  const rawDstPath = path.join(CACHE_DIR, 'guitab-dsp-raw.json');
  const rawBuf = await downloadFile(GUITAB_DSP_ASSET.url, rawDstPath, forceDownload);
  const full = JSON.parse(rawBuf.toString('utf8'));
  const trimmed = {
    sr: full.sr,
    hop: full.hop,
    n_bins: full.n_bins,
    bins_per_octave: full.bins_per_octave,
    cqt: full.cqt,
    halving: full.halving,
    chord_bigram: full.chord_bigram,
  };
  if (
    trimmed.sr !== 22050 ||
    trimmed.hop !== 256 ||
    trimmed.n_bins !== 288 ||
    trimmed.bins_per_octave !== 36 ||
    !trimmed.cqt?.rows?.length ||
    !trimmed.halving?.taps?.length ||
    !trimmed.chord_bigram?.count?.length
  ) {
    throw new Error('guitab-dsp.json validation failed: missing required CQT/halving/chord_bigram fields');
  }
  const serialized = Buffer.from(JSON.stringify(trimmed), 'utf8');
  fs.writeFileSync(dstPath, serialized);
  return serialized;
}

function sameDims(got, want) {
  if (got.length !== want.length) return false;
  for (let i = 0; i < want.length; i += 1) {
    if (got[i] !== want[i]) return false;
  }
  return true;
}

async function verifyOnnxModel(modelDef, buf) {
  const props = parseOnnxMetadataProps(buf);

  if (modelDef.check.isOkarina) {
    if (props.parts !== 'vocal,bass,other') {
      throw new Error(
        `${modelDef.localName}: unexpected ONNX metadata parts="${props.parts}" (expected "vocal,bass,other")`,
      );
    }
    for (const key of ['thresholds_f8', 'thresholds_f16', 'thresholds_off']) {
      if (!props[key]) {
        throw new Error(`${modelDef.localName}: missing ONNX metadata key "${key}"`);
      }
    }
  }

  const t0 = Date.now();
  const session = await ort.InferenceSession.create(new Uint8Array(buf), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });

  try {
    const feeds = {};
    for (const [inputName, dims] of Object.entries(modelDef.check.inputs)) {
      if (!session.inputNames.includes(inputName)) {
        throw new Error(
          `${modelDef.localName}: missing expected input "${inputName}" (found: ${session.inputNames.join(', ')})`,
        );
      }
      const total = dims.reduce((a, b) => a * b, 1);
      const data = new Float32Array(total);
      // Fill with deterministic low-amplitude sine/ramp so activation values are non-trivial
      for (let i = 0; i < total; i += 1) {
        data[i] = 0.05 * Math.sin(i * 0.017);
      }
      feeds[inputName] = new ort.Tensor('float32', data, dims);
    }

    const outputs = await session.run(feeds);
    for (const [outName, expectedDims] of Object.entries(modelDef.check.outputs)) {
      const tensor = outputs[outName];
      if (!tensor) {
        throw new Error(
          `${modelDef.localName}: missing expected output "${outName}" (found: ${Object.keys(outputs).join(', ')})`,
        );
      }
      const gotDims = Array.from(tensor.dims).map(Number);
      if (!sameDims(gotDims, expectedDims)) {
        throw new Error(
          `${modelDef.localName}: output "${outName}" shape [${gotDims.join(',')}] !== expected [${expectedDims.join(',')}]`,
        );
      }
      const arr = tensor.data;
      for (let i = 0; i < Math.min(arr.length, 4096); i += 1) {
        if (!Number.isFinite(arr[i])) {
          throw new Error(`${modelDef.localName}: output "${outName}" contains non-finite value at index ${i}`);
        }
      }
      tensor.dispose?.();
    }
    for (const t of Object.values(feeds)) {
      t.dispose?.();
    }
  } finally {
    await session.release();
  }

  const ms = Date.now() - t0;
  console.log(
    `[r2:verify] PASS ${modelDef.localName} (${(buf.length / 1048576).toFixed(2)} MiB, ${ms} ms)`,
  );

  if (modelDef.check.isOkarina) {
    return {
      f8: JSON.parse(props.thresholds_f8),
      f16: JSON.parse(props.thresholds_f16),
      off: JSON.parse(props.thresholds_off),
    };
  }
  return null;
}

async function r2SignedFetch({
  endpoint,
  bucket,
  key,
  accessKeyId,
  secretAccessKey,
  method,
  body,
  contentType,
  cacheControl,
}) {
  const base = endpoint.replace(/\/+$/, '');
  const encodedKey = key
    .replace(/^\/+/, '')
    .split('/')
    .map((seg) => awsUriEncode(seg, true))
    .join('/');
  const encodedBucket = awsUriEncode(bucket, true);
  const url = `${base}/${encodedBucket}/${encodedKey}`;
  const parsed = new URL(url);

  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'auto';
  const service = 's3';
  const payloadHash = body ? sha256Hex(body) : sha256Hex(Buffer.alloc(0));

  const headers = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  if (contentType) headers['content-type'] = contentType;
  if (cacheControl) headers['cache-control'] = cacheControl;

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k].trim()}\n`).join('');
  const signedHeaders = sortedKeys.join(';');

  const canonicalRequest = [
    method,
    parsed.pathname,
    '',
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(Buffer.from(canonicalRequest, 'utf8')),
  ].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  const authHeader = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const fetchHeaders = { ...headers, authorization: authHeader };
  delete fetchHeaders.host;

  return fetch(url, {
    method,
    headers: fetchHeaders,
    body: body ?? undefined,
  });
}

async function uploadObjectToR2(cfg, { r2Key, buf, contentType, cacheControl, skipExisting }) {
  if (skipExisting) {
    const head = await r2SignedFetch({ ...cfg, key: r2Key, method: 'HEAD' });
    if (head.ok) {
      const remoteLen = Number(head.headers.get('content-length') || 0);
      if (remoteLen === buf.length) {
        console.log(`[r2:upload] SKIP unchanged ${r2Key} (${(buf.length / 1048576).toFixed(2)} MiB)`);
        return;
      }
    }
  }

  console.log(`[r2:upload] PUT ${r2Key} (${(buf.length / 1048576).toFixed(2)} MiB)...`);
  const res = await r2SignedFetch({
    ...cfg,
    key: r2Key,
    method: 'PUT',
    body: buf,
    contentType,
    cacheControl,
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`R2 PUT failed for ${r2Key}: HTTP ${res.status} ${errText.slice(0, 300)}`);
  }
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const skipExisting = process.argv.includes('--skip-existing');
  const forceDownload = process.argv.includes('--force-download');

  const env = loadEnvLocal();
  const r2Cfg = {
    endpoint: env.R2_ENDPOINT,
    bucket: env.R2_BUCKET || 'whipleash-models',
    accessKeyId: env.R2_ACCESS_KEY_ID,
    secretAccessKey: env.R2_SECRET_ACCESS_KEY,
  };
  const publicBaseUrl = (env.VITE_TRANSCRIBE_MODELS_URL || 'https://models.whipleash.app').replace(
    /\/+$/,
    '',
  );

  if (!dryRun && (!r2Cfg.endpoint || !r2Cfg.accessKeyId || !r2Cfg.secretAccessKey)) {
    throw new Error('Missing R2_ENDPOINT, R2_ACCESS_KEY_ID, or R2_SECRET_ACCESS_KEY in .env.local');
  }

  // Configure ORT Node WASM backend explicitly via file:// URL (Windows ESM-safe)
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = `${pathToFileURL(ORT_DIST_DIR).href}/`;
  ort.env.wasm.wasmBinary = fs.readFileSync(path.join(ORT_DIST_DIR, 'ort-wasm-simd-threaded.wasm'));
  ort.env.logLevel = 'error';

  fs.mkdirSync(CACHE_DIR, { recursive: true });

  const uploadQueue = [];
  const manifestFiles = {};
  const okarinaThresholds = {};

  // 1. Download & ONNX-verify all 9 neural checkpoints
  for (const model of UPSTREAM_MODELS) {
    const dstPath = path.join(CACHE_DIR, model.localName);
    const buf = await downloadFile(model.url, dstPath, forceDownload);
    const thresholds = await verifyOnnxModel(model, buf);
    if (thresholds) {
      okarinaThresholds[model.id] = thresholds;
    }
    const sha256 = sha256Hex(buf);
    manifestFiles[model.id] = {
      path: model.r2Key,
      sizeBytes: buf.length,
      sha256,
      license: model.license,
      source: model.source,
    };
    uploadQueue.push({
      r2Key: model.r2Key,
      buf,
      contentType: model.contentType,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    });
  }

  // 2. Download & trim guitab-dsp.json
  const dspBuf = await ensureGuitabDspJson(forceDownload);
  manifestFiles[GUITAB_DSP_ASSET.id] = {
    path: GUITAB_DSP_ASSET.r2Key,
    sizeBytes: dspBuf.length,
    sha256: sha256Hex(dspBuf),
    license: GUITAB_DSP_ASSET.license,
    source: GUITAB_DSP_ASSET.source,
  };
  uploadQueue.push({
    r2Key: GUITAB_DSP_ASSET.r2Key,
    buf: dspBuf,
    contentType: GUITAB_DSP_ASSET.contentType,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
  });

  // 3. Collect ORT 1.31.1 WASM binaries (hosted on R2 to stay strictly under Cloudflare Pages 25 MiB cap)
  for (const wasmAsset of ORT_WASM_ASSETS) {
    if (!fs.existsSync(wasmAsset.srcPath)) {
      throw new Error(`Missing ORT WASM binary at ${wasmAsset.srcPath}`);
    }
    const buf = fs.readFileSync(wasmAsset.srcPath);
    manifestFiles[wasmAsset.id] = {
      path: wasmAsset.r2Key,
      sizeBytes: buf.length,
      sha256: sha256Hex(buf),
      license: wasmAsset.license,
      source: wasmAsset.source,
    };
    uploadQueue.push({
      r2Key: wasmAsset.r2Key,
      buf,
      contentType: wasmAsset.contentType,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    });
  }

  const manifest = {
    version: MANIFEST_VERSION,
    ortVersion,
    generatedAt: new Date().toISOString(),
    files: manifestFiles,
    okarinaThresholds,
  };
  const manifestBuf = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(CACHE_DIR, 'manifest.json'), manifestBuf);

  console.log('\n[r2:verify] Verified all 9 ONNX models + guitab-dsp.json + 2 ORT WASM binaries.');
  console.log('[r2:verify] Extracted Okarina metadata thresholds:', JSON.stringify(okarinaThresholds));

  if (dryRun) {
    console.log('[r2:upload] --dry-run set; skipping R2 upload.');
    return;
  }

  // 4. Upload all immutable assets first, then manifest.json last
  for (const item of uploadQueue) {
    await uploadObjectToR2(r2Cfg, { ...item, skipExisting });
  }
  await uploadObjectToR2(r2Cfg, {
    r2Key: 'manifest.json',
    buf: manifestBuf,
    contentType: 'application/json; charset=utf-8',
    cacheControl: MANIFEST_CACHE_CONTROL,
    skipExisting: false,
  });

  // 5. Verify live CDN manifest + CORS & CORP headers
  const liveUrl = `${publicBaseUrl}/manifest.json`;
  for (const origin of ['https://whipleash.app', 'http://127.0.0.1:4173']) {
    const liveRes = await fetch(liveUrl, {
      headers: { Origin: origin },
      cache: 'no-store',
    });
    if (!liveRes.ok) {
      throw new Error(`Live CDN check failed for ${liveUrl}: HTTP ${liveRes.status}`);
    }
    const acao = liveRes.headers.get('access-control-allow-origin');
    const corp = liveRes.headers.get('cross-origin-resource-policy');
    const cc = liveRes.headers.get('cache-control');
    if (!acao) {
      throw new Error(`Missing Access-Control-Allow-Origin on ${liveUrl} for Origin ${origin}`);
    }
    if (corp !== 'cross-origin') {
      throw new Error(`Expected Cross-Origin-Resource-Policy: cross-origin, got "${corp}"`);
    }
    const liveJson = await liveRes.json();
    if (liveJson.version !== MANIFEST_VERSION || Object.keys(liveJson.files || {}).length !== 12) {
      throw new Error(`Unexpected live manifest payload at ${liveUrl}`);
    }
    console.log(`[r2:live] OK ${liveUrl} (Origin=${origin} -> ACAO=${acao}, CORP=${corp}, CC=${cc})`);
  }

  console.log('\n[r2:upload] COMPLETE: 12 immutable assets + manifest.json live on R2.');
}

main().catch((err) => {
  console.error('[r2:upload] FAIL:', err);
  process.exit(1);
});
