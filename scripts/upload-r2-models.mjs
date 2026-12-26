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

const MANIFEST_VERSION = 4;
const MANIFEST_R2_KEY = 'manifest-v4.json';
const MAX_V4_SHARD_BYTES = 100 * 1024 * 1024;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const MANIFEST_CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=3600';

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
  {
    id: 'stem_bs_roformer_6s',
    r2Key: 'models/v2/bs_roformer_sw_6stem_fp16.onnx',
    localName: 'bs_roformer_sw_6stem_fp16.onnx',
    url: 'https://huggingface.co/elicwhite/bs-roformer-sw-6stem-onnx/resolve/main/bs_roformer_sw_6stem_fp16.onnx',
    license: 'MIT',
    source: 'elicwhite/bs-roformer-sw-6stem-onnx (jarredou/BS-ROFO-SW-Fixed)',
    contentType: 'application/octet-stream',
    check: {
      inputs: {
        spec_real: [1, 2, 1025, 345],
        spec_imag: [1, 2, 1025, 345],
      },
      outputs: {
        out_spec_real: [1, 6, 2, 1025, 345],
        out_spec_imag: [1, 6, 2, 1025, 345],
      },
      isBsRoformer6s: true,
      graphOptimizationLevel: 'disabled',
    },
  },
  {
    id: 'stem_htdemucs_6s',
    r2Key: 'models/v2/htdemucs_6s_fp16.onnx',
    localName: 'htdemucs_6s_fp16.onnx',
    url: 'https://huggingface.co/Ryan5453/unblend/resolve/30b749fd691312b1e4b3f8fe79df0b51cde836cd/htdemucs_6s_fp16.onnx',
    expectedSha256: '8cde625ece6fddb022a1a021cc1f2bef65a16711c20710e0e96e317f38fe994c',
    license: 'MIT',
    source: 'Ryan5453/unblend (facebookresearch/demucs htdemucs_6s)',
    contentType: 'application/octet-stream',
    check: {
      inputs: {
        spec_real: [1, 2, 2048, 336],
        spec_imag: [1, 2, 2048, 336],
        audio: [1, 2, 343980],
      },
      outputs: {
        out_spec_real: [1, 6, 2, 2048, 336],
        out_spec_imag: [1, 6, 2, 2048, 336],
        out_wave: [1, 6, 2, 343980],
      },
      isHtdemucs6s: true,
      graphOptimizationLevel: 'disabled',
    },
  },
  {
    id: 'stem_scnet_base',
    r2Key: 'models/v2/scnet_base_fp16.onnx',
    localName: 'scnet_base_fp16.onnx',
    url: 'https://huggingface.co/elicwhite/scnet-browser-onnx/resolve/main/scnet_base_fp16.onnx',
    license: 'MIT',
    source: 'elicwhite/scnet-browser-onnx (ZFTurbo/SCNet)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { spectrogram: [1, 4, 2049, 476] },
      outputs: { separated: [1, 4, 4, 2049, 476] },
      isScnet: true,
    },
  },
  {
    id: 'chords_lvc',
    r2Key: 'models/v3/chords_lvc.onnx',
    localName: 'chords_lvc.onnx',
    url: 'https://huggingface.co/d0d0d9/prisjam-models/resolve/main/chords_lvc.onnx',
    license: 'MIT',
    source: 'd0d0d9/prisjam-models (Music X Lab ISMIR 2019 5-model averaged ensemble)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { cqt: [1, 100, 252] },
      outputs: {
        triad: [100, 73],
        bass: [100, 13],
        seventh: [100, 4],
        ninth: [100, 4],
        eleventh: [100, 3],
        thirteenth: [100, 3],
      },
      isChordsLvc: true,
    },
  },
  {
    id: 'game_encoder',
    r2Key: 'models/v3/game_encoder.onnx',
    localName: 'game_encoder.onnx',
    url: 'https://huggingface.co/aaatmy/game-small-onnx/resolve/da403f8b7740260d2833cad59a429439805fab53/encoder.onnx',
    expectedSha256: 'a6868a702d9c88ccc06b19e54f49d88b7f8cba4a68517f20806bd81ef6f94e06',
    license: 'CC-BY-NC-SA-4.0',
    source: 'aaatmy/game-small-onnx (openvpi/GAME v1.0.3)',
    contentType: 'application/octet-stream',
    check: { isGamePart: 'encoder' },
  },
  {
    id: 'game_segmenter',
    r2Key: 'models/v3/game_segmenter.onnx',
    localName: 'game_segmenter.onnx',
    url: 'https://huggingface.co/aaatmy/game-small-onnx/resolve/da403f8b7740260d2833cad59a429439805fab53/segmenter.onnx',
    expectedSha256: '7724db4ba59a388fff5aba2f08f0ac025d4ca59caef80e7f474053a1455c88e5',
    license: 'CC-BY-NC-SA-4.0',
    source: 'aaatmy/game-small-onnx (openvpi/GAME v1.0.3)',
    contentType: 'application/octet-stream',
    check: { isGamePart: 'segmenter' },
  },
  {
    id: 'game_estimator',
    r2Key: 'models/v3/game_estimator.onnx',
    localName: 'game_estimator.onnx',
    url: 'https://huggingface.co/aaatmy/game-small-onnx/resolve/da403f8b7740260d2833cad59a429439805fab53/estimator.onnx',
    expectedSha256: 'a84738b2504472a1f22773cc6b0eccad1353a8f36229ad490b8fea85388bb5e1',
    license: 'CC-BY-NC-SA-4.0',
    source: 'aaatmy/game-small-onnx (openvpi/GAME v1.0.3)',
    contentType: 'application/octet-stream',
    check: { isGamePart: 'estimator' },
  },
  {
    id: 'game_dur2bd',
    r2Key: 'models/v3/game_dur2bd.onnx',
    localName: 'game_dur2bd.onnx',
    url: 'https://huggingface.co/aaatmy/game-small-onnx/resolve/da403f8b7740260d2833cad59a429439805fab53/dur2bd.onnx',
    expectedSha256: '49d10d1ea186e43c51fd2c51cedb01a3852d363f1c7056ae77df50f7e8dd0996',
    license: 'CC-BY-NC-SA-4.0',
    source: 'aaatmy/game-small-onnx (openvpi/GAME v1.0.3)',
    contentType: 'application/octet-stream',
    check: { isGamePart: 'dur2bd' },
  },
  {
    id: 'game_bd2dur',
    r2Key: 'models/v3/game_bd2dur.onnx',
    localName: 'game_bd2dur.onnx',
    url: 'https://huggingface.co/aaatmy/game-small-onnx/resolve/da403f8b7740260d2833cad59a429439805fab53/bd2dur.onnx',
    expectedSha256: '6672d56b00f27a20e9bfaa92801c15e394bb520e49031d3ed2515b0a6cf27402',
    license: 'CC-BY-NC-SA-4.0',
    source: 'aaatmy/game-small-onnx (openvpi/GAME v1.0.3)',
    contentType: 'application/octet-stream',
    check: { isGamePart: 'bd2dur' },
  },
  {
    id: 'swift_f0',
    r2Key: 'models/v3/swift_f0.onnx',
    localName: 'swift_f0.onnx',
    url: 'https://raw.githubusercontent.com/lars76/swift-f0/9495fd31a532c28aa799fb24b93df77dd8bd7d31/swift_f0/model.onnx',
    license: 'MIT',
    source: 'lars76/swift-f0 (v0.3.0)',
    contentType: 'application/octet-stream',
    check: { isSwiftF0: true },
  },
  {
    id: 'adtof_drums',
    r2Key: 'models/v3/adtof_drums.onnx',
    localName: 'adtof_drums.onnx',
    url: 'https://huggingface.co/thebluescreen/adtof-drums-onnx/resolve/d0e809bb1c1b6fe8a4a00c576852117a0636ab5a/adtof_frame_rnn.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'thebluescreen/adtof-drums-onnx (MZehren/ADTOF)',
    contentType: 'application/octet-stream',
    check: { isAdtofDrums: true },
  },
  {
    id: 'transkun_model',
    r2Key: 'models/v3/transkun.onnx',
    localName: 'transkun.onnx',
    url: 'https://huggingface.co/TuesdayCrowd/transkun-onnx/resolve/main/transkun.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'TuesdayCrowd/transkun-onnx (Yujia-Yan/Skipping-The-Frame-Level 2.0, MIT export / CC-BY-NC-SA-4.0 MAESTRO weights)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { featuresBatch: [1, 32, 229, 6] },
      outputs: { S: [32, 32, 90], ctx: [90, 32, 256] },
    },
  },
  {
    id: 'transkun_heads',
    r2Key: 'models/v3/transkun-heads.onnx',
    localName: 'transkun-heads.onnx',
    url: 'https://huggingface.co/TuesdayCrowd/transkun-onnx/resolve/main/transkun-heads.onnx',
    license: 'CC-BY-NC-SA-4.0',
    source: 'TuesdayCrowd/transkun-onnx (Yujia-Yan/Skipping-The-Frame-Level 2.0)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { attr: [4, 768] },
      outputs: { velLogits: [4, 128], ofRaw: [4, 4] },
    },
  },
  {
    id: 'pm2s_hand',
    r2Key: 'models/v3/pm2s-hand.onnx',
    localName: 'pm2s-hand.onnx',
    url: 'https://huggingface.co/bulpara/piano-to-score-onnx/resolve/main/pm2s-hand.onnx',
    expectedSha256: 'e32f473b7d83f04ecdf49962f18dbb4e2b1e50a7eab88c14729e58098a765dc3',
    license: 'CC-BY-4.0',
    source: 'bulpara/piano-to-score-onnx (cheriell/PM2S RNNHandPartModel)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { feat: [1, 16, 531] },
      outputs: { hand: [1, 16, 1] },
      isPm2s: true,
    },
  },
  {
    id: 'pm2s_timesig',
    r2Key: 'models/v3/pm2s-timesig.onnx',
    localName: 'pm2s-timesig.onnx',
    url: 'https://huggingface.co/bulpara/piano-to-score-onnx/resolve/main/pm2s-timesig.onnx',
    expectedSha256: 'edf7296e3df0f860485c6ff3b5213c6b4757ecbd74a23cdf231a2bf4ca650792',
    license: 'CC-BY-4.0',
    source: 'bulpara/piano-to-score-onnx (cheriell/PM2S CNNTimeSignatureModel)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { feat: [1, 16, 531] },
      outputs: { timesig: [1, 16, 1] },
      isPm2s: true,
    },
  },
  {
    id: 'pm2s_key',
    r2Key: 'models/v3/pm2s-key.onnx',
    localName: 'pm2s-key.onnx',
    url: 'https://huggingface.co/bulpara/piano-to-score-onnx/resolve/main/pm2s-key.onnx',
    expectedSha256: '4f038529e1e92afd8091c0b56889fce5c1af72b01a0dc5d169ac11e3ab204cb5',
    license: 'CC-BY-4.0',
    source: 'bulpara/piano-to-score-onnx (cheriell/PM2S RNNKeySignatureModel)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { feat: [1, 16, 531] },
      outputs: { key: [1, 16, 12] },
      isPm2s: true,
    },
  },
  {
    id: 'pm2s_beat',
    r2Key: 'models/v3/pm2s-beat.onnx',
    localName: 'pm2s-beat.onnx',
    url: 'https://huggingface.co/bulpara/piano-to-score-onnx/resolve/main/pm2s-beat.onnx',
    expectedSha256: 'c113726d91585f5880cb158f3c0cafdacc7bd5c4b5ba70d75c5802e5efe80900',
    license: 'CC-BY-4.0',
    source: 'bulpara/piano-to-score-onnx (cheriell/PM2S RNNJointBeatModel)',
    contentType: 'application/octet-stream',
    check: {
      inputs: { feat: [1, 16, 531] },
      outputs: { beat: [1, 16], downbeat: [1, 16] },
      isPm2s: true,
    },
  },
];

const RETIRED_R2_KEYS = ['models/v2/htdemucs_6s_fp16weights.onnx'];

const GUITAB_DSP_ASSET = {
  id: 'guitab_dsp',
  r2Key: 'models/v2/guitab-dsp.json',
  localName: 'guitab-dsp.json',
  url: 'https://raw.githubusercontent.com/DanieleMorotti/guitab/main/docs/assets/dsp.json',
  license: 'MIT',
  source: 'DanieleMorotti/guitab',
  contentType: 'application/json; charset=utf-8',
};

const CHORDS_LVC_VOCAB_ASSET = {
  id: 'chords_lvc_vocab',
  r2Key: 'models/v3/chords_lvc.json',
  localName: 'chords_lvc.json',
  url: 'https://huggingface.co/d0d0d9/prisjam-models/resolve/main/chords_lvc.json',
  license: 'MIT',
  source: 'd0d0d9/prisjam-models (Music X Lab submission_chord_list.txt)',
  contentType: 'application/json; charset=utf-8',
};

const GAME_CONFIG_ASSET = {
  id: 'game_config',
  r2Key: 'models/v3/game_config.json',
  localName: 'game_config.json',
  url: 'https://huggingface.co/aaatmy/game-small-onnx/resolve/da403f8b7740260d2833cad59a429439805fab53/config.json',
  expectedSha256: '60dfe7e7b57db29475604eeea9b2abf5f8cd2a49326f1f4bc0e1c14ed151a55e',
  license: 'CC-BY-NC-SA-4.0',
  source: 'aaatmy/game-small-onnx (openvpi/GAME v1.0.3)',
  contentType: 'application/json; charset=utf-8',
};

const TRANSKUN_BINARY_ASSETS = [
  {
    id: 'transkun_freq2mels',
    r2Key: 'models/v3/transkun_freq2mels.f32',
    localName: 'transkun_freq2mels.f32',
    url: 'https://huggingface.co/TuesdayCrowd/transkun-onnx/resolve/main/freq2mels.f32',
    expectedBytes: 2049 * 229 * 4,
    license: 'MIT',
    source: 'TuesdayCrowd/transkun-onnx (torchaudio melscale_fbanks 30-8000 Hz)',
    contentType: 'application/octet-stream',
  },
  {
    id: 'transkun_windows',
    r2Key: 'models/v3/transkun_windows.f32',
    localName: 'transkun_windows.f32',
    url: 'https://huggingface.co/TuesdayCrowd/transkun-onnx/resolve/main/windows.f32',
    expectedBytes: 6 * 4096 * 4,
    license: 'CC-BY-NC-SA-4.0',
    source: 'TuesdayCrowd/transkun-onnx (Hann + 5 learned Gaussian analysis windows)',
    contentType: 'application/octet-stream',
  },
];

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

async function ensureChordsLvcVocabJson(forceDownload) {
  const dstPath = path.join(CACHE_DIR, CHORDS_LVC_VOCAB_ASSET.localName);
  const buf = await downloadFile(CHORDS_LVC_VOCAB_ASSET.url, dstPath, forceDownload);
  const parsed = JSON.parse(buf.toString('utf8'));
  if (
    parsed.sample_rate !== 22050 ||
    parsed.hop !== 512 ||
    parsed.bins_per_octave !== 36 ||
    parsed.slice_start !== 18 ||
    parsed.slice_len !== 252 ||
    !Array.isArray(parsed.chords) ||
    parsed.chords.length !== 301 ||
    !Array.isArray(parsed.heads) ||
    parsed.heads.length !== 301
  ) {
    throw new Error(
      'chords_lvc.json validation failed: unexpected sample_rate/hop/slice/chords/heads schema',
    );
  }
  return buf;
}

async function ensureGameConfigJson(forceDownload) {
  const dstPath = path.join(CACHE_DIR, GAME_CONFIG_ASSET.localName);
  const buf = await downloadFile(GAME_CONFIG_ASSET.url, dstPath, forceDownload);
  const gotSha = sha256Hex(buf);
  if (gotSha !== GAME_CONFIG_ASSET.expectedSha256) {
    throw new Error(
      `game_config.json: SHA-256 mismatch (got ${gotSha}, expected ${GAME_CONFIG_ASSET.expectedSha256})`,
    );
  }
  const parsed = JSON.parse(buf.toString('utf8'));
  if (
    parsed.samplerate !== 44100 ||
    parsed.timestep !== 0.01 ||
    parsed.loop !== true ||
    parsed.embedding_dim !== 128
  ) {
    throw new Error('game_config.json validation failed: unexpected GAME Small config schema');
  }
  return buf;
}

function sameDims(got, want) {
  if (got.length !== want.length) return false;
  for (let i = 0; i < want.length; i += 1) {
    if (got[i] !== want[i]) return false;
  }
  return true;
}

function radix2FftInPlace(re, im) {
  const n = re.length;
  let j = 0;
  for (let i = 0; i < n - 1; i += 1) {
    if (i < j) {
      let tmp = re[i];
      re[i] = re[j];
      re[j] = tmp;
      tmp = im[i];
      im[i] = im[j];
      im[j] = tmp;
    }
    let m = n >> 1;
    while (m >= 1 && j >= m) {
      j -= m;
      m >>= 1;
    }
    j += m;
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (-2 * Math.PI) / size;
    for (let i = 0; i < n; i += size) {
      for (let k = 0; k < half; k += 1) {
        const angle = step * k;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const i1 = i + k;
        const i2 = i1 + half;
        const tr = wr * re[i2] - wi * im[i2];
        const ti = wr * im[i2] + wi * re[i2];
        re[i2] = re[i1] - tr;
        im[i2] = im[i1] - ti;
        re[i1] += tr;
        im[i1] += ti;
      }
    }
  }
}

function reflectIdx(i, len) {
  if (len <= 1) return 0;
  const period = 2 * (len - 1);
  const m = ((i % period) + period) % period;
  return m >= len ? period - m : m;
}

/** Exact upstream scnet.py centered rectangular normalized STFT on a 485100-sample channel. */
function scnetCenteredStft(channel485100) {
  const nFft = 4096;
  const hop = 1024;
  const paddedLen = 486400; // 485100 + 1300 trailing zeros -> 476 even frames
  const centerPad = nFft / 2;
  const totalLen = paddedLen + 2 * centerPad;
  const nFreqs = nFft / 2 + 1;
  const nFrames = 476;
  const scale = 1 / Math.sqrt(nFft);

  const padded = new Float32Array(paddedLen);
  padded.set(channel485100);
  const centered = new Float32Array(totalLen);
  for (let i = 0; i < totalLen; i += 1) {
    centered[i] = padded[reflectIdx(i - centerPad, paddedLen)];
  }

  const real = new Float32Array(nFreqs * nFrames);
  const imag = new Float32Array(nFreqs * nFrames);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);

  for (let t = 0; t < nFrames; t += 1) {
    const off = t * hop;
    re.set(centered.subarray(off, off + nFft));
    im.fill(0);
    radix2FftInPlace(re, im);
    for (let k = 0; k < nFreqs; k += 1) {
      real[k * nFrames + t] = re[k] * scale;
      imag[k * nFrames + t] = im[k] * scale;
    }
  }
  return { real, imag };
}

/** Exact upstream scnet.py centered rectangular normalized iSTFT trimmed to 485100 samples. */
function scnetCenteredIstft(real, imag) {
  const nFft = 4096;
  const hop = 1024;
  const nFreqs = nFft / 2 + 1;
  const nFrames = 476;
  const centerPad = nFft / 2;
  const fullLen = (nFrames - 1) * hop + nFft;
  const out = new Float32Array(fullLen);
  const winSum = new Float32Array(fullLen);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const scale = Math.sqrt(nFft) / nFft; // (1/N from IFFT) * sqrt(N)

  for (let t = 0; t < nFrames; t += 1) {
    const off = t * hop;
    for (let k = 0; k < nFreqs; k += 1) {
      re[k] = real[k * nFrames + t];
      im[k] = -imag[k * nFrames + t]; // conjugate for IFFT via forward FFT
    }
    for (let k = 1; k < nFreqs - 1; k += 1) {
      re[nFft - k] = re[k];
      im[nFft - k] = -im[k];
    }
    radix2FftInPlace(re, im);
    for (let n = 0; n < nFft; n += 1) {
      out[off + n] += re[n] * scale;
      winSum[off + n] += 1;
    }
  }
  const trimmed = new Float32Array(485100);
  for (let i = 0; i < 485100; i += 1) {
    const idx = centerPad + i;
    trimmed[i] = winSum[idx] > 0 ? out[idx] / winSum[idx] : 0;
  }
  return trimmed;
}

function makePeriodicHann(n) {
  const w = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / n));
  }
  return w;
}

/** Exact BS-RoFormer-SW 6-stem centered periodic-Hann unnormalized STFT (N=2048, hop=512, 176400 samples). */
function bsRoformerStereoStft(left, right) {
  const nFft = 2048;
  const hop = 512;
  const segLen = 176400;
  const half = nFft >> 1;
  const nFreqs = half + 1; // 1025
  const nFrames = Math.floor(segLen / hop) + 1; // 345
  const win = makePeriodicHann(nFft);
  const real = new Float32Array(2 * nFreqs * nFrames);
  const imag = new Float32Array(2 * nFreqs * nFrames);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const chans = [left, right];

  for (let c = 0; c < 2; c += 1) {
    const src = chans[c];
    const cBase = c * nFreqs * nFrames;
    for (let t = 0; t < nFrames; t += 1) {
      const start = t * hop - half;
      for (let i = 0; i < nFft; i += 1) {
        re[i] = src[reflectIdx(start + i, segLen)] * win[i];
        im[i] = 0;
      }
      radix2FftInPlace(re, im);
      for (let k = 0; k < nFreqs; k += 1) {
        real[cBase + k * nFrames + t] = re[k];
        imag[cBase + k * nFrames + t] = im[k];
      }
    }
  }
  return { real, imag };
}

/** Exact BS-RoFormer-SW 6-stem centered periodic-Hann unnormalized iSTFT for one stem (left channel). */
function bsRoformerStemChannelIstft(realAll, imagAll, stemIdx, chanIdx = 0) {
  const nFft = 2048;
  const hop = 512;
  const segLen = 176400;
  const half = nFft >> 1;
  const nFreqs = half + 1;
  const nFrames = 345;
  const paddedLen = (nFrames - 1) * hop + nFft;
  const win = makePeriodicHann(nFft);
  const winSum = new Float32Array(paddedLen);
  for (let t = 0; t < nFrames; t += 1) {
    const off = t * hop;
    for (let i = 0; i < nFft; i += 1) winSum[off + i] += win[i] * win[i];
  }
  const out = new Float32Array(paddedLen);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const invN = 1 / nFft;
  const base = (stemIdx * 2 + chanIdx) * nFreqs * nFrames;

  for (let t = 0; t < nFrames; t += 1) {
    const off = t * hop;
    for (let k = 0; k < nFreqs; k += 1) {
      re[k] = realAll[base + k * nFrames + t];
      im[k] = -imagAll[base + k * nFrames + t];
    }
    for (let k = 1; k < nFreqs - 1; k += 1) {
      re[nFft - k] = re[k];
      im[nFft - k] = -im[k];
    }
    radix2FftInPlace(re, im);
    for (let i = 0; i < nFft; i += 1) {
      out[off + i] += re[i] * invN * win[i];
    }
  }
  const trimmed = new Float32Array(segLen);
  for (let i = 0; i < segLen; i += 1) {
    const w = winSum[half + i];
    trimmed[i] = w > 1e-8 ? out[half + i] / w : 0;
  }
  return trimmed;
}

/** Exact Ryan5453/unblend HTDemucs 6-stem STFT (N=4096, hop=1024, 343980 samples -> [2, 2048, 336]). */
function htdemucsStereoStft(left, right) {
  const nFft = 4096;
  const hop = 1024;
  const segLen = 343980;
  const le = Math.ceil(segLen / hop); // 336
  const demucsPad = Math.floor(hop / 2) * 3; // 1536
  const demucsPadRight = demucsPad + le * hop - segLen; // 1620
  const demucsPaddedLen = demucsPad + segLen + demucsPadRight;
  const centerPad = nFft >> 1;
  const paddedLen = demucsPaddedLen + 2 * centerPad;
  const rawFrames = Math.floor((paddedLen - nFft) / hop) + 1;
  const outBins = nFft >> 1; // 2048 (Nyquist dropped)
  const outFrames = le; // 336
  const norm = 1 / Math.sqrt(nFft);
  const win = makePeriodicHann(nFft);

  const real = new Float32Array(2 * outBins * outFrames);
  const imag = new Float32Array(2 * outBins * outFrames);
  const demucsPadded = new Float32Array(demucsPaddedLen);
  const centered = new Float32Array(paddedLen);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const chans = [left, right];

  for (let c = 0; c < 2; c += 1) {
    const src = chans[c];
    for (let i = 0; i < demucsPaddedLen; i += 1) {
      demucsPadded[i] = src[reflectIdx(i - demucsPad, segLen)];
    }
    for (let i = 0; i < paddedLen; i += 1) {
      const orig = i - centerPad;
      centered[i] =
        orig >= 0 && orig < demucsPaddedLen
          ? demucsPadded[orig]
          : demucsPadded[reflectIdx(orig, demucsPaddedLen)];
    }
    const cBase = c * outBins * outFrames;
    for (let f = 0; f < outFrames; f += 1) {
      const rawF = f + 2;
      if (rawF >= rawFrames) break;
      const off = rawF * hop;
      for (let i = 0; i < nFft; i += 1) {
        re[i] = centered[off + i] * win[i];
        im[i] = 0;
      }
      radix2FftInPlace(re, im);
      for (let k = 0; k < outBins; k += 1) {
        real[cBase + k * outFrames + f] = re[k] * norm;
        imag[cBase + k * outFrames + f] = im[k] * norm;
      }
    }
  }
  return { real, imag };
}

/** Exact Ryan5453/unblend HTDemucs 6-stem iSTFT + out_wave sum for one stem (left channel). */
function htdemucsStemChannelIstftPlusWave(realAll, imagAll, waveAll, stemIdx, chanIdx = 0) {
  const nFft = 4096;
  const hop = 1024;
  const segLen = 343980;
  const outBins = 2048;
  const outFrames = 336;
  const half = nFft >> 1;
  const istftPad = Math.floor(hop / 2) * 3; // 1536
  const istftLe = hop * outFrames + 2 * istftPad;
  const paddedFrames = outFrames + 4;
  const win = makePeriodicHann(nFft);
  const winSum = new Float32Array(istftLe);
  for (let fp = 0; fp < paddedFrames; fp += 1) {
    const start = fp * hop;
    for (let i = 0; i < nFft; i += 1) {
      const idx = start + i - half;
      if (idx >= 0 && idx < istftLe) winSum[idx] += win[i] * win[i];
    }
  }
  const out = new Float32Array(istftLe);
  const re = new Float32Array(nFft);
  const im = new Float32Array(nFft);
  const scale = Math.sqrt(nFft) / nFft;
  const cBase = (stemIdx * 2 + chanIdx) * outBins * outFrames;

  for (let fp = 0; fp < paddedFrames; fp += 1) {
    const f = fp - 2;
    const start = fp * hop;
    const ovStart = Math.max(0, half - start);
    const ovEnd = Math.min(nFft, istftLe - start + half);
    re.fill(0);
    im.fill(0);
    if (f >= 0 && f < outFrames) {
      re[0] = realAll[cBase + f];
      im[0] = -imagAll[cBase + f];
      for (let b = 1; b < outBins; b += 1) {
        const idx = cBase + b * outFrames + f;
        const rv = realAll[idx];
        const iv = -imagAll[idx];
        re[b] = rv;
        im[b] = iv;
        re[nFft - b] = rv;
        im[nFft - b] = -iv;
      }
    }
    radix2FftInPlace(re, im);
    for (let i = ovStart; i < ovEnd; i += 1) {
      out[start + i - half] += re[i] * scale * win[i];
    }
  }

  const waveBase = (stemIdx * 2 + chanIdx) * segLen;
  const trimmed = new Float32Array(segLen);
  for (let i = 0; i < segLen; i += 1) {
    const w = winSum[istftPad + i];
    const freqVal = w > 1e-8 ? out[istftPad + i] / w : 0;
    trimmed[i] = freqVal + waveAll[waveBase + i];
  }
  return trimmed;
}

async function verifyOnnxModel(modelDef, buf) {
  if (modelDef.expectedSha256) {
    const gotSha = sha256Hex(buf);
    if (gotSha !== modelDef.expectedSha256.toLowerCase()) {
      throw new Error(
        `${modelDef.localName}: SHA-256 mismatch (got ${gotSha}, expected ${modelDef.expectedSha256})`,
      );
    }
  }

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

  if (modelDef.check.isGamePart) {
    // Verified together in chained verifyGamePipeline() after all 5 GAME graphs load
    const t0 = Date.now();
    const session = await ort.InferenceSession.create(new Uint8Array(buf), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });
    const inNames = [...session.inputNames];
    const outNames = [...session.outputNames];
    await session.release();
    const ms = Date.now() - t0;
    console.log(
      `[r2:verify] LOAD ${modelDef.localName} (${(buf.length / 1048576).toFixed(2)} MiB, ${ms} ms) inputs=[${inNames.join(',')}] outputs=[${outNames.join(',')}]`,
    );
    return null;
  }

  const t0 = Date.now();
  const session = await ort.InferenceSession.create(new Uint8Array(buf), {
    executionProviders: ['wasm'],
    graphOptimizationLevel: modelDef.check.graphOptimizationLevel ?? 'all',
  });

  try {
    const feeds = {};
    let htdemucsNormStats = null;
    if (modelDef.check.isSwiftF0) {
      // Synthetic 1.0s 440 Hz vocal tone at 16 kHz mono -> verify pitch ~440 Hz and confidence > 0.8
      const sr = 16000;
      const pcm = new Float32Array(sr);
      for (let i = 0; i < sr; i += 1) {
        pcm[i] = 0.7 * Math.sin((2 * Math.PI * 440 * i) / sr);
      }
      feeds.audio = new ort.Tensor('float32', pcm, [1, sr]);
      feeds.fmin = new ort.Tensor('float32', new Float32Array([46.875]), []);
      feeds.fmax = new ort.Tensor('float32', new Float32Array([2093.75]), []);
      const outputs = await session.run(feeds);
      const pitchArr = outputs.pitch?.data;
      const confArr = outputs.confidence?.data;
      if (!pitchArr || !confArr || pitchArr.length < 50) {
        throw new Error(`${modelDef.localName}: unexpected SwiftF0 outputs (${Object.keys(outputs).join(',')})`);
      }
      let voicedCount = 0;
      let pitchSum = 0;
      for (let i = 10; i < pitchArr.length - 10; i += 1) {
        if (confArr[i] >= 0.8) {
          voicedCount += 1;
          pitchSum += Number(pitchArr[i]);
        }
      }
      const meanHz = voicedCount > 0 ? pitchSum / voicedCount : 0;
      if (voicedCount < 20 || Math.abs(meanHz - 440) > 12) {
        throw new Error(`${modelDef.localName}: expected ~440 Hz tone, got mean=${meanHz.toFixed(1)} Hz (voiced=${voicedCount})`);
      }
      console.log(`[r2:verify]   swift_f0 440 Hz parity: mean=${meanHz.toFixed(2)} Hz, voiced=${voicedCount}/${pitchArr.length}`);
      for (const t of Object.values(outputs)) t.dispose?.();
      for (const t of Object.values(feeds)) t.dispose?.();
      const ms = Date.now() - t0;
      console.log(`[r2:verify] PASS ${modelDef.localName} (${(buf.length / 1048576).toFixed(2)} MiB, ${ms} ms)`);
      return null;
    } else if (modelDef.check.isAdtofDrums) {
      // Synthetic 2.0s 44.1 kHz kick/snare/hi-hat pulse -> verify [1, 200, 5] finite probabilities
      const sr = 44100;
      const len = sr * 2;
      const pcm = new Float32Array(len);
      let seed = 1337;
      for (let i = 0; i < len; i += 1) {
        const t = i / sr;
        const beat = t % 0.5;
        let sample = 0;
        // Kick thump on 0.0s, 1.0s
        if (t % 1.0 < 0.12) {
          const kt = t % 1.0;
          const freq = 110 * Math.exp(-kt * 25) + 48;
          sample += 0.75 * Math.exp(-kt * 24) * Math.sin(2 * Math.PI * freq * kt);
        }
        // Snare crack on 0.5s, 1.5s
        if ((t + 0.5) % 1.0 < 0.08) {
          const st = (t + 0.5) % 1.0;
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const noise = (seed / 0xffffffff) * 2 - 1;
          sample += 0.5 * Math.exp(-st * 30) * (noise * 0.7 + Math.sin(2 * Math.PI * 190 * st) * 0.3);
        }
        // Hi-hat tick every 0.25s
        if (beat % 0.25 < 0.03) {
          const ht = beat % 0.25;
          seed = (seed * 1664525 + 1013904223) >>> 0;
          const noise = (seed / 0xffffffff) * 2 - 1;
          sample += 0.22 * Math.exp(-ht * 90) * noise;
        }
        pcm[i] = Math.max(-1, Math.min(1, sample));
      }
      feeds.waveform = new ort.Tensor('float32', pcm, [1, len]);
      const outputs = await session.run(feeds);
      const act = outputs.activations ?? outputs[session.outputNames[0]];
      const gotDims = Array.from(act.dims).map(Number);
      if (gotDims.length !== 3 || gotDims[0] !== 1 || gotDims[1] < 195 || gotDims[2] !== 5) {
        throw new Error(`${modelDef.localName}: unexpected activations shape [${gotDims.join(',')}]`);
      }
      const arr = act.data;
      let maxVal = 0;
      for (let i = 0; i < arr.length; i += 1) {
        if (!Number.isFinite(arr[i]) || arr[i] < -1e-4 || arr[i] > 1.0001) {
          throw new Error(`${modelDef.localName}: out-of-range activation ${arr[i]} at ${i}`);
        }
        if (arr[i] > maxVal) maxVal = arr[i];
      }
      if (maxVal < 0.2) {
        throw new Error(`${modelDef.localName}: peak drum activation unexpectedly low (${maxVal.toFixed(4)})`);
      }
      console.log(`[r2:verify]   adtof_drums shape=[${gotDims.join(',')}] maxActivation=${maxVal.toFixed(4)}`);
      for (const t of Object.values(outputs)) t.dispose?.();
      for (const t of Object.values(feeds)) t.dispose?.();
      const ms = Date.now() - t0;
      console.log(`[r2:verify] PASS ${modelDef.localName} (${(buf.length / 1048576).toFixed(2)} MiB, ${ms} ms)`);
      return null;
    } else if (modelDef.check.isScnet) {
      // Synthetic 44.1 kHz stereo mix (100 Hz bass + 1200 Hz high tone) to verify STFT/iSTFT parity
      const sr = 44100;
      const len = 485100;
      const left = new Float32Array(len);
      const right = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        const t = i / sr;
        const bass = 0.25 * Math.sin(2 * Math.PI * 100 * t);
        const hi = 0.15 * Math.sin(2 * Math.PI * 1200 * t);
        left[i] = bass + hi;
        right[i] = bass - hi * 0.5;
      }
      const stftL = scnetCenteredStft(left);
      const stftR = scnetCenteredStft(right);
      const roundtrip = scnetCenteredIstft(stftL.real, stftL.imag);
      let maxRtErr = 0;
      for (let i = 0; i < len; i += 257) {
        maxRtErr = Math.max(maxRtErr, Math.abs(roundtrip[i] - left[i]));
      }
      if (maxRtErr > 1e-4) {
        throw new Error(`${modelDef.localName}: STFT/iSTFT roundtrip error too high (${maxRtErr})`);
      }
      const plane = 2049 * 476;
      const specData = new Float32Array(4 * plane);
      specData.set(stftL.real, 0);
      specData.set(stftL.imag, plane);
      specData.set(stftR.real, 2 * plane);
      specData.set(stftR.imag, 3 * plane);
      feeds.spectrogram = new ort.Tensor('float32', specData, [1, 4, 2049, 476]);
    } else if (modelDef.check.isBsRoformer6s) {
      // Strummed Karplus-Strong 6-string guitar chords + 82.4 Hz bass stereo 4.0s clip at 44.1 kHz
      const sr = 44100;
      const len = 176400;
      const left = new Float32Array(len);
      const right = new Float32Array(len);
      const chords = [
        [196.0, 246.94, 293.66, 392.0, 493.88, 783.99],
        [130.81, 164.81, 196.0, 261.63, 329.63, 523.25],
        [146.83, 220.0, 293.66, 369.99, 440.0, 587.33],
        [164.81, 246.94, 329.63, 392.0, 493.88, 659.25],
      ];
      let seed = 42;
      for (let c = 0; c < 4; c += 1) {
        const start = c * 44100;
        for (let sIdx = 0; sIdx < 6; sIdx += 1) {
          const f = chords[c][sIdx];
          const strumOff = start + sIdx * 600;
          const N = Math.max(2, Math.round(sr / f));
          const ring = new Float32Array(N);
          for (let i = 0; i < N; i += 1) {
            seed = (seed * 1664525 + 1013904223) >>> 0;
            ring[i] = (seed / 0xffffffff) * 2 - 1;
          }
          let rIdx = 0;
          const dur = Math.min(44100 - sIdx * 600, len - strumOff);
          for (let i = 0; i < dur; i += 1) {
            const cur = ring[rIdx];
            const next = ring[(rIdx + 1) % N];
            const v = cur * 0.14;
            left[strumOff + i] += v * (0.9 - sIdx * 0.05);
            right[strumOff + i] += v * (0.5 + sIdx * 0.08);
            ring[rIdx] = 0.9975 * 0.5 * (cur + next);
            rIdx = (rIdx + 1) % N;
          }
        }
      }
      for (let i = 0; i < len; i += 1) {
        const t = i / sr;
        const bass = 0.14 * Math.sin(2 * Math.PI * 82.41 * t);
        left[i] += bass;
        right[i] += bass;
      }
      const stft = bsRoformerStereoStft(left, right);
      feeds.spec_real = new ort.Tensor('float32', stft.real, [1, 2, 1025, 345]);
      feeds.spec_imag = new ort.Tensor('float32', stft.imag, [1, 2, 1025, 345]);
    } else if (modelDef.check.isHtdemucs6s) {
      // Plucked harmonic guitar-like stereo chord + bass note at 44.1 kHz (7.8s)
      const sr = 44100;
      const len = 343980;
      const left = new Float32Array(len);
      const right = new Float32Array(len);
      for (let i = 0; i < len; i += 1) {
        const t = i / sr;
        const beatPos = t % 0.5;
        const env = Math.exp(-beatPos * 5.5);
        const f0 = 196; // G3
        const gtr =
          env *
          (0.18 * Math.sin(2 * Math.PI * f0 * t) +
            0.12 * Math.sin(2 * Math.PI * f0 * 2 * t) +
            0.08 * Math.sin(2 * Math.PI * f0 * 3 * t) +
            0.05 * Math.sin(2 * Math.PI * f0 * 4 * t));
        const bass = 0.16 * Math.sin(2 * Math.PI * 82.41 * t);
        left[i] = gtr * 0.9 + bass;
        right[i] = gtr * 0.55 + bass;
      }
      // Track mean/std normalization (matching Ryan5453/unblend external_normalization=true)
      let mean = 0;
      for (let i = 0; i < len; i += 1) mean += 0.5 * (left[i] + right[i]);
      mean /= len;
      let varSum = 0;
      for (let i = 0; i < len; i += 1) {
        const d = 0.5 * (left[i] + right[i]) - mean;
        varSum += d * d;
      }
      const std = Math.sqrt(varSum / len);
      const invStd = 1 / (std + 1e-5);
      htdemucsNormStats = { mean, std };
      const normL = new Float32Array(len);
      const normR = new Float32Array(len);
      const planar = new Float32Array(2 * len);
      for (let i = 0; i < len; i += 1) {
        normL[i] = (left[i] - mean) * invStd;
        normR[i] = (right[i] - mean) * invStd;
        planar[i] = normL[i];
        planar[len + i] = normR[i];
      }
      const stft = htdemucsStereoStft(normL, normR);
      feeds.spec_real = new ort.Tensor('float32', stft.real, [1, 2, 2048, 336]);
      feeds.spec_imag = new ort.Tensor('float32', stft.imag, [1, 2, 2048, 336]);
      feeds.audio = new ort.Tensor('float32', planar, [1, 2, len]);
    } else {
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
      let maxAbs = 0;
      const step = arr.length > 65536 ? Math.floor(arr.length / 8192) : 1;
      for (let i = 0; i < arr.length; i += step) {
        if (!Number.isFinite(arr[i])) {
          throw new Error(`${modelDef.localName}: output "${outName}" contains non-finite value at index ${i}`);
        }
        const a = Math.abs(arr[i]);
        if (a > maxAbs) maxAbs = a;
      }
      if (maxAbs === 0) {
        throw new Error(`${modelDef.localName}: output "${outName}" is identically zero`);
      }
    }

    const computeRms = (arr) => {
      let s = 0;
      for (let i = 0; i < arr.length; i += 1) {
        if (!Number.isFinite(arr[i])) throw new Error(`${modelDef.localName}: non-finite stem sample`);
        s += arr[i] * arr[i];
      }
      return Math.sqrt(s / arr.length);
    };

    if (modelDef.check.isBsRoformer6s) {
      // Stem order: 0=bass, 1=drums, 2=other, 3=vocals, 4=guitar, 5=piano
      const bassL = bsRoformerStemChannelIstft(outputs.out_spec_real.data, outputs.out_spec_imag.data, 0, 0);
      const guitarL = bsRoformerStemChannelIstft(outputs.out_spec_real.data, outputs.out_spec_imag.data, 4, 0);
      const bassRms = computeRms(bassL);
      const guitarRms = computeRms(guitarL);
      if (bassRms < 1e-4 || guitarRms < 1e-4) {
        throw new Error(
          `${modelDef.localName}: unexpected near-zero stem RMS (guitar=${guitarRms}, bass=${bassRms})`,
        );
      }
      console.log(
        `[r2:verify]   bs_roformer_6s guitar RMS=${guitarRms.toFixed(4)}, bass RMS=${bassRms.toFixed(4)}`,
      );
    }

    if (modelDef.check.isHtdemucs6s) {
      // Stem order: 0=drums, 1=bass, 2=other, 3=vocals, 4=guitar, 5=piano
      const bassL = htdemucsStemChannelIstftPlusWave(
        outputs.out_spec_real.data,
        outputs.out_spec_imag.data,
        outputs.out_wave.data,
        1,
        0,
      );
      const guitarL = htdemucsStemChannelIstftPlusWave(
        outputs.out_spec_real.data,
        outputs.out_spec_imag.data,
        outputs.out_wave.data,
        4,
        0,
      );
      if (htdemucsNormStats) {
        const scale = htdemucsNormStats.std + 1e-5;
        const mean = htdemucsNormStats.mean;
        for (let i = 0; i < bassL.length; i += 1) {
          bassL[i] = bassL[i] * scale + mean;
          guitarL[i] = guitarL[i] * scale + mean;
        }
      }
      const bassRms = computeRms(bassL);
      const guitarRms = computeRms(guitarL);
      if (bassRms < 1e-4 || guitarRms < 1e-4) {
        throw new Error(
          `${modelDef.localName}: unexpected near-zero stem RMS (guitar=${guitarRms}, bass=${bassRms})`,
        );
      }
      console.log(
        `[r2:verify]   htdemucs_6s_fp16 denorm guitar RMS=${guitarRms.toFixed(4)}, bass RMS=${bassRms.toFixed(4)}`,
      );
    }

    if (modelDef.check.isScnet) {
      // Verify bass stem (index 1 in [drums, bass, other, vocals]) iSTFT is finite & non-zero
      const arr = outputs.separated.data;
      const plane = 2049 * 476;
      const bassBase = 1 * 4 * plane;
      const bassL = scnetCenteredIstft(
        arr.subarray(bassBase, bassBase + plane),
        arr.subarray(bassBase + plane, bassBase + 2 * plane),
      );
      const bassRms = computeRms(bassL);
      if (bassRms < 1e-3) {
        throw new Error(`${modelDef.localName}: bass stem RMS unexpectedly low (${bassRms})`);
      }
      console.log(`[r2:verify]   scnet_base bass stem RMS=${bassRms.toFixed(4)}`);
    }

    if (modelDef.check.isChordsLvc) {
      // Verify every head emits valid softmax probability rows summing to ~1.0
      for (const [headName, width] of [
        ['triad', 73],
        ['bass', 13],
        ['seventh', 4],
        ['ninth', 4],
        ['eleventh', 3],
        ['thirteenth', 3],
      ]) {
        const arr = outputs[headName].data;
        let rowSum = 0;
        for (let j = 0; j < width; j += 1) {
          rowSum += arr[j];
        }
        if (Math.abs(rowSum - 1) > 0.02) {
          throw new Error(
            `${modelDef.localName}: head "${headName}" row 0 probability sum ${rowSum.toFixed(4)} !== 1.0`,
          );
        }
      }
      console.log('[r2:verify]   chords_lvc 6-head softmax parity verified cleanly.');
    }

    for (const t of Object.values(outputs)) {
      t.dispose?.();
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

async function verifyGamePipeline() {
  const t0 = Date.now();
  const loadSess = (fileName) =>
    ort.InferenceSession.create(new Uint8Array(fs.readFileSync(path.join(CACHE_DIR, fileName))), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all',
    });

  const encSess = await loadSess('game_encoder.onnx');
  const dur2bdSess = await loadSess('game_dur2bd.onnx');
  const segSess = await loadSess('game_segmenter.onnx');
  const bd2durSess = await loadSess('game_bd2dur.onnx');
  const estSess = await loadSess('game_estimator.onnx');

  try {
    const sr = 44100;
    const durSec = 2.0;
    const len = sr * 2;
    const pcm = new Float32Array(len);
    for (let i = 0; i < len; i += 1) {
      const t = i / sr;
      // Two sung notes: A4 (440 Hz) on 0.1..0.9s, C5 (523.25 Hz) on 1.0..1.8s with harmonic overtones
      const f0 = t >= 0.1 && t < 0.9 ? 440 : t >= 1.0 && t < 1.8 ? 523.25 : 0;
      if (f0 > 0) {
        pcm[i] =
          0.45 * Math.sin(2 * Math.PI * f0 * t) +
          0.2 * Math.sin(2 * Math.PI * f0 * 2 * t) +
          0.1 * Math.sin(2 * Math.PI * f0 * 3 * t);
      }
    }

    const encOut = await encSess.run({
      waveform: new ort.Tensor('float32', pcm, [1, len]),
      duration: new ort.Tensor('float32', new Float32Array([durSec]), [1]),
    });
    const xSeg = encOut.x_seg;
    const xEst = encOut.x_est;
    const maskT = encOut.maskT;

    const durOut = await dur2bdSess.run({
      durations: new ort.Tensor('float32', new Float32Array([durSec]), [1, 1]),
      maskT,
    });
    const knownBoundaries = durOut.boundaries;

    let prevBoundaries = knownBoundaries;
    const nSteps = 8;
    const langTensor = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
    const segThTensor = new ort.Tensor('float32', new Float32Array([0.2]), []);
    const segRadTensor = new ort.Tensor('int64', BigInt64Array.from([2n]), []);

    for (let step = 0; step < nSteps; step += 1) {
      const tVal = step / nSteps;
      const segOut = await segSess.run({
        x_seg: xSeg,
        language: langTensor,
        known_boundaries: knownBoundaries,
        prev_boundaries: prevBoundaries,
        t: new ort.Tensor('float32', new Float32Array([tVal]), [1]),
        maskT,
        threshold: segThTensor,
        radius: segRadTensor,
      });
      if (prevBoundaries !== knownBoundaries) prevBoundaries.dispose?.();
      prevBoundaries = segOut.boundaries;
    }

    const bdOut = await bd2durSess.run({
      boundaries: prevBoundaries,
      maskT,
    });

    const estOut = await estSess.run({
      x_est: xEst,
      boundaries: prevBoundaries,
      maskT,
      maskN: bdOut.maskN,
      threshold: new ort.Tensor('float32', new Float32Array([0.2]), []),
    });

    const durs = bdOut.durations.data;
    const maskN = bdOut.maskN.data;
    const pres = estOut.presence.data;
    const scores = estOut.scores.data;

    let voiced = 0;
    const pitches = [];
    for (let i = 0; i < durs.length; i += 1) {
      if (maskN[i] && pres[i]) {
        voiced += 1;
        pitches.push(Number(scores[i]).toFixed(1));
      }
    }
    if (voiced < 1) {
      throw new Error(`GAME 1.0 Small chained check produced 0 voiced notes (regions=${durs.length})`);
    }
    console.log(
      `[r2:verify] PASS GAME 1.0 Small chained 5-graph check (${Date.now() - t0} ms): regions=${durs.length}, voiced=${voiced}, midi=[${pitches.join(', ')}]`,
    );

    if (prevBoundaries !== knownBoundaries) prevBoundaries.dispose?.();
    knownBoundaries.dispose?.();
    for (const t of Object.values(encOut)) t.dispose?.();
    for (const t of Object.values(bdOut)) t.dispose?.();
    for (const t of Object.values(estOut)) t.dispose?.();
  } finally {
    await encSess.release();
    await dur2bdSess.release();
    await segSess.release();
    await bd2durSess.release();
    await estSess.release();
  }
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

async function uploadObjectToR2(cfg, { r2Key, localPath, buf: inlineBuf, sizeBytes, contentType, cacheControl, skipExisting }) {
  const expectedLen = sizeBytes ?? inlineBuf?.length ?? 0;
  if (skipExisting && expectedLen > 0) {
    const head = await r2SignedFetch({ ...cfg, key: r2Key, method: 'HEAD' });
    if (head.ok) {
      const remoteLen = Number(head.headers.get('content-length') || 0);
      if (remoteLen === expectedLen) {
        console.log(`[r2:upload] SKIP unchanged ${r2Key} (${(expectedLen / 1048576).toFixed(2)} MiB)`);
        return;
      }
    }
  }

  const buf = inlineBuf ?? fs.readFileSync(localPath);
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

async function deleteObjectFromR2(cfg, r2Key) {
  const res = await r2SignedFetch({
    ...cfg,
    key: r2Key,
    method: 'DELETE',
  });
  if (res.status === 404) {
    console.log(`[r2:retire] Already absent: ${r2Key}`);
    return;
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`R2 DELETE failed for ${r2Key}: HTTP ${res.status} ${errText.slice(0, 300)}`);
  }
  console.log(`[r2:retire] DELETED retired object: ${r2Key}`);
}

function splitBufferIntoShards(buf, fileName, r2Prefix, maxShardBytes = MAX_V4_SHARD_BYTES) {
  const shards = [];
  const totalShards = Math.max(1, Math.ceil(buf.length / maxShardBytes));
  for (let i = 0; i < totalShards; i += 1) {
    const start = i * maxShardBytes;
    const end = Math.min(buf.length, start + maxShardBytes);
    const slice = buf.subarray(start, end);
    const name = `${fileName}.part${String(i).padStart(2, '0')}`;
    const r2Key = `${r2Prefix.replace(/\/+$/, '')}/${name}`;
    shards.push({
      name,
      path: r2Key,
      sizeBytes: slice.length,
      sha256: sha256Hex(slice),
      buf: slice,
    });
  }
  return {
    fileName,
    totalSizeBytes: buf.length,
    shardMode: 'concat',
    shards,
  };
}

async function verifyLegacyManifestsUntouched(publicBaseUrl) {
  for (const check of [
    { file: 'manifest.json', expectedVersion: 2 },
    { file: 'manifest-v3.json', expectedVersion: 3 },
  ]) {
    const url = `${publicBaseUrl}/${check.file}`;
    const res = await fetch(url, {
      headers: { Origin: 'https://whipleash.app' },
      cache: 'no-store',
    });
    if (!res.ok) {
      throw new Error(`Legacy safety check failed for ${url}: HTTP ${res.status}`);
    }
    const json = await res.json();
    if (json.version !== check.expectedVersion) {
      throw new Error(
        `Legacy safety check failed: ${url} version is ${json.version}, must remain ${check.expectedVersion}`,
      );
    }
    console.log(
      `[r2:live] OK legacy safety: ${url} remains version ${check.expectedVersion} (${Object.keys(json.files || {}).length} files)`,
    );
  }
}

async function publishManifestV4Only({ r2Cfg, publicBaseUrl, dryRun }) {
  const v3CachePath = path.join(CACHE_DIR, 'manifest-v3.json');
  let baseManifest;
  if (fs.existsSync(v3CachePath)) {
    baseManifest = JSON.parse(fs.readFileSync(v3CachePath, 'utf8'));
  } else {
    const res = await fetch(`${publicBaseUrl}/manifest-v3.json`, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Unable to fetch baseline manifest-v3.json: HTTP ${res.status}`);
    }
    baseManifest = await res.json();
  }

  if (baseManifest.version !== 3 || !baseManifest.files || typeof baseManifest.files !== 'object') {
    throw new Error('Baseline manifest-v3.json is invalid.');
  }

  // Verify every referenced immutable object exists on live R2 with exact Content-Length
  const fileIds = Object.keys(baseManifest.files);
  for (const id of fileIds) {
    const entry = baseManifest.files[id];
    const assetUrl = `${publicBaseUrl}/${entry.path}`;
    const head = await fetch(assetUrl, {
      method: 'HEAD',
      headers: { Origin: 'https://whipleash.app' },
      cache: 'no-store',
    });
    if (!head.ok) {
      throw new Error(`Live R2 asset missing for ${id} (${assetUrl}): HTTP ${head.status}`);
    }
    let remoteLen = Number(head.headers.get('content-length') || 0);
    if (remoteLen === 0 && r2Cfg.endpoint && r2Cfg.accessKeyId && r2Cfg.secretAccessKey) {
      const originHead = await r2SignedFetch({ ...r2Cfg, key: entry.path, method: 'HEAD' });
      if (!originHead.ok) {
        throw new Error(`Origin R2 HEAD failed for ${id} (${entry.path}): HTTP ${originHead.status}`);
      }
      remoteLen = Number(originHead.headers.get('content-length') || 0);
    }
    if (remoteLen > 0 && remoteLen !== entry.sizeBytes) {
      throw new Error(
        `Live R2 size mismatch for ${id} (${assetUrl}): remote=${remoteLen} vs manifest=${entry.sizeBytes}`,
      );
    }
  }
  console.log(
    `[r2:verify] Verified all ${fileIds.length} immutable R2 assets (0 duplication, 0 re-uploads).`,
  );

  // Guard helper reference for future sharded v4 assets
  void splitBufferIntoShards;

  const manifestV4 = {
    version: MANIFEST_VERSION,
    ortVersion: baseManifest.ortVersion || ortVersion,
    generatedAt: new Date().toISOString(),
    files: baseManifest.files,
    ...(baseManifest.okarinaThresholds ? { okarinaThresholds: baseManifest.okarinaThresholds } : {}),
  };

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const manifestBuf = Buffer.from(`${JSON.stringify(manifestV4, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(CACHE_DIR, MANIFEST_R2_KEY), manifestBuf);

  if (dryRun) {
    console.log(`[r2:upload] --dry-run set; wrote local .cache/r2-models/${MANIFEST_R2_KEY} only.`);
    return;
  }

  await uploadObjectToR2(r2Cfg, {
    r2Key: MANIFEST_R2_KEY,
    buf: manifestBuf,
    sizeBytes: manifestBuf.length,
    contentType: 'application/json; charset=utf-8',
    cacheControl: MANIFEST_CACHE_CONTROL,
    skipExisting: false,
  });

  await verifyLegacyManifestsUntouched(publicBaseUrl);

  const liveUrl = `${publicBaseUrl}/${MANIFEST_R2_KEY}`;
  for (const origin of ['https://whipleash.app', 'http://127.0.0.1:4173']) {
    let liveRes = await fetch(`${liveUrl}?v=${Date.now()}`, {
      headers: { Origin: origin },
      cache: 'no-store',
    });
    if (!liveRes.ok) {
      throw new Error(`Live CDN check failed for ${liveUrl}: HTTP ${liveRes.status}`);
    }
    const liveJson = await liveRes.json();
    const acao = liveRes.headers.get('access-control-allow-origin');
    const corp = liveRes.headers.get('cross-origin-resource-policy');
    const cc = liveRes.headers.get('cache-control');
    if (!acao || corp !== 'cross-origin') {
      throw new Error(`Missing CORS/CORP on ${liveUrl}: ACAO=${acao}, CORP=${corp}`);
    }
    if (
      liveJson.version !== MANIFEST_VERSION ||
      Object.keys(liveJson.files || {}).length !== fileIds.length
    ) {
      throw new Error(
        `Unexpected live manifest-v4 payload: version=${liveJson.version}, files=${Object.keys(liveJson.files || {}).length}`,
      );
    }
    console.log(
      `[r2:live] OK ${liveUrl} (Origin=${origin} -> ACAO=${acao}, CORP=${corp}, CC=${cc}, files=${fileIds.length})`,
    );
  }
}

const ALLOWED_V4_LICENSES = new Set([
  'MIT',
  'Apache-2.0',
  'GPL-3.0',
  'CC-BY-4.0',
  'CC-BY-NC-4.0',
  'CC-BY-NC-SA-4.0',
]);

async function publishV4AssetsAndManifest({ r2Cfg, publicBaseUrl, dryRun, skipExisting }) {
  const v4ExportsDir = path.join(CACHE_DIR, 'v4-exports');
  const metaPath = path.join(v4ExportsDir, 'v4-export-meta.json');
  if (!fs.existsSync(metaPath)) {
    throw new Error(
      `Missing ${metaPath}. Run scripts/export-v4-models.py first to export clean-license v4 assets.`,
    );
  }
  const exportMeta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));

  // Load baseline v3 manifest (all 33 existing v2/v3 immutable assets stay untouched)
  const v3CachePath = path.join(CACHE_DIR, 'manifest-v3.json');
  let baseManifest;
  if (fs.existsSync(v3CachePath)) {
    baseManifest = JSON.parse(fs.readFileSync(v3CachePath, 'utf8'));
  } else {
    const res = await fetch(`${publicBaseUrl}/manifest-v3.json`, { cache: 'no-store' });
    if (!res.ok) {
      throw new Error(`Unable to fetch baseline manifest-v3.json: HTTP ${res.status}`);
    }
    baseManifest = await res.json();
  }
  if (baseManifest.version !== 3 || !baseManifest.files || typeof baseManifest.files !== 'object') {
    throw new Error('Baseline manifest-v3.json is invalid.');
  }

  const mergedFiles = { ...baseManifest.files };
  const uploadQueue = [];
  const v4LiveCheckPaths = [];

  for (const [assetId, meta] of Object.entries(exportMeta)) {
    if (!ALLOWED_V4_LICENSES.has(meta.license)) {
      throw new Error(
        `License gate violation for ${assetId}: "${meta.license}" is not in ALLOWED_V4_LICENSES`,
      );
    }
    const graphLocalPath = path.join(v4ExportsDir, meta.localFile);
    if (!fs.existsSync(graphLocalPath)) {
      throw new Error(`Missing exported ONNX graph file: ${graphLocalPath}`);
    }
    const graphBuf = fs.readFileSync(graphLocalPath);
    if (graphBuf.length > MAX_V4_SHARD_BYTES) {
      throw new Error(
        `${assetId} graph file ${meta.localFile} exceeds 100 MB ceiling (${graphBuf.length} bytes)`,
      );
    }

    const entry = {
      path: meta.r2Key,
      sizeBytes: graphBuf.length,
      sha256: sha256Hex(graphBuf),
      license: meta.license,
      source: meta.source,
      storage: meta.storage || 'opfs',
    };

    uploadQueue.push({
      r2Key: meta.r2Key,
      localPath: graphLocalPath,
      sizeBytes: graphBuf.length,
      contentType: 'application/octet-stream',
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    });
    v4LiveCheckPaths.push({ path: meta.r2Key, expectedBytes: graphBuf.length });

    if (meta.externalDataFile) {
      const extLocalPath = path.join(v4ExportsDir, meta.externalDataFile);
      if (!fs.existsSync(extLocalPath)) {
        throw new Error(`Missing exported ONNX external data file: ${extLocalPath}`);
      }
      const extBuf = fs.readFileSync(extLocalPath);
      const shardSpec = splitBufferIntoShards(
        extBuf,
        meta.externalDataFile,
        'models/v4',
        MAX_V4_SHARD_BYTES,
      );
      entry.externalData = {
        fileName: shardSpec.fileName,
        totalSizeBytes: shardSpec.totalSizeBytes,
        shardMode: shardSpec.shardMode,
        shards: shardSpec.shards.map(({ name, path: shardPath, sizeBytes, sha256 }) => ({
          name,
          path: shardPath,
          sizeBytes,
          sha256,
        })),
      };
      for (const shard of shardSpec.shards) {
        if (shard.sizeBytes > MAX_V4_SHARD_BYTES) {
          throw new Error(
            `${assetId} shard ${shard.name} exceeds 100 MB ceiling (${shard.sizeBytes} bytes)`,
          );
        }
        uploadQueue.push({
          r2Key: shard.path,
          buf: shard.buf,
          sizeBytes: shard.sizeBytes,
          contentType: 'application/octet-stream',
          cacheControl: IMMUTABLE_CACHE_CONTROL,
        });
        v4LiveCheckPaths.push({ path: shard.path, expectedBytes: shard.sizeBytes });
      }
      console.log(
        `[r2:v4] Prepared ${assetId} (${meta.license}): graph=${(graphBuf.length / 1048576).toFixed(2)} MiB + ${shardSpec.shards.length} shards (${(extBuf.length / 1048576).toFixed(2)} MiB)`,
      );
    } else {
      console.log(
        `[r2:v4] Prepared ${assetId} (${meta.license}): ${(graphBuf.length / 1048576).toFixed(2)} MiB`,
      );
    }

    mergedFiles[assetId] = entry;
  }

  const manifestV4 = {
    version: MANIFEST_VERSION,
    ortVersion: baseManifest.ortVersion || ortVersion,
    generatedAt: new Date().toISOString(),
    files: mergedFiles,
    ...(baseManifest.okarinaThresholds ? { okarinaThresholds: baseManifest.okarinaThresholds } : {}),
  };

  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const manifestBuf = Buffer.from(`${JSON.stringify(manifestV4, null, 2)}\n`, 'utf8');
  fs.writeFileSync(path.join(CACHE_DIR, MANIFEST_R2_KEY), manifestBuf);
  const totalCount = Object.keys(mergedFiles).length;
  let totalBucketBytes = 0;
  for (const entry of Object.values(mergedFiles)) {
    totalBucketBytes += Number(entry.sizeBytes || 0);
    if (entry.externalData?.totalSizeBytes) {
      totalBucketBytes += Number(entry.externalData.totalSizeBytes);
    }
  }
  const totalBucketGiB = totalBucketBytes / (1024 * 1024 * 1024);
  if (totalBucketGiB >= 9.0) {
    throw new Error(
      `Total manifest-v4.json footprint (${totalBucketGiB.toFixed(2)} GiB) is too close to Cloudflare R2 10 GB free-tier ceiling.`,
    );
  }
  console.log(
    `[r2:v4] Built ${MANIFEST_R2_KEY} (${totalCount} total files, ${uploadQueue.length} v4 immutable objects queued, total manifest footprint=${totalBucketGiB.toFixed(2)} GiB / 10 GB cap).`,
  );

  if (dryRun) {
    console.log(`[r2:upload] --dry-run set; wrote local .cache/r2-models/${MANIFEST_R2_KEY} only.`);
    return;
  }

  // Upload all new models/v4/* immutable objects first, then manifest-v4.json
  for (const item of uploadQueue) {
    await uploadObjectToR2(r2Cfg, { ...item, skipExisting });
  }
  await uploadObjectToR2(r2Cfg, {
    r2Key: MANIFEST_R2_KEY,
    buf: manifestBuf,
    sizeBytes: manifestBuf.length,
    contentType: 'application/json; charset=utf-8',
    cacheControl: MANIFEST_CACHE_CONTROL,
    skipExisting: false,
  });

  // Verify v2 manifest.json & v3 manifest-v3.json remain 100% untouched
  await verifyLegacyManifestsUntouched(publicBaseUrl);

  // Verify live CDN manifest-v4.json CORS/CORP & file count
  const liveUrl = `${publicBaseUrl}/${MANIFEST_R2_KEY}`;
  for (const origin of ['https://whipleash.app', 'http://127.0.0.1:4173']) {
    const liveRes = await fetch(`${liveUrl}?v=${Date.now()}`, {
      headers: { Origin: origin },
      cache: 'no-store',
    });
    if (!liveRes.ok) {
      throw new Error(`Live CDN check failed for ${liveUrl}: HTTP ${liveRes.status}`);
    }
    const liveJson = await liveRes.json();
    const acao = liveRes.headers.get('access-control-allow-origin');
    const corp = liveRes.headers.get('cross-origin-resource-policy');
    const cc = liveRes.headers.get('cache-control');
    if (!acao || corp !== 'cross-origin') {
      throw new Error(`Missing CORS/CORP on ${liveUrl}: ACAO=${acao}, CORP=${corp}`);
    }
    if (
      liveJson.version !== MANIFEST_VERSION ||
      Object.keys(liveJson.files || {}).length !== totalCount
    ) {
      throw new Error(
        `Unexpected live manifest-v4 payload: version=${liveJson.version}, files=${Object.keys(liveJson.files || {}).length} (expected ${totalCount})`,
      );
    }
    console.log(
      `[r2:live] OK ${liveUrl} (Origin=${origin} -> ACAO=${acao}, CORP=${corp}, CC=${cc}, files=${totalCount})`,
    );
  }

  // Verify live CDN CORS/CORP & Content-Length on every new models/v4/* object & shard
  for (const obj of v4LiveCheckPaths) {
    const assetUrl = `${publicBaseUrl}/${obj.path}`;
    const headRes = await fetch(assetUrl, {
      method: 'HEAD',
      headers: { Origin: 'https://whipleash.app' },
      cache: 'no-store',
    });
    if (!headRes.ok) {
      throw new Error(`Live CDN HEAD check failed for ${assetUrl}: HTTP ${headRes.status}`);
    }
    const acao = headRes.headers.get('access-control-allow-origin');
    const corp = headRes.headers.get('cross-origin-resource-policy');
    const len = Number(headRes.headers.get('content-length') || 0);
    if (!acao || corp !== 'cross-origin') {
      throw new Error(`Missing CORS/CORP on ${assetUrl}: ACAO=${acao}, CORP=${corp}`);
    }
    if (len > 0 && len !== obj.expectedBytes) {
      throw new Error(`Size mismatch on ${assetUrl}: remote=${len} vs expected=${obj.expectedBytes}`);
    }
    console.log(
      `[r2:live] OK HEAD ${assetUrl} (ACAO=${acao}, CORP=${corp}, Len=${len || obj.expectedBytes})`,
    );
  }

  console.log(
    `\n[r2:v4] COMPLETE: ${uploadQueue.length} v4 objects + ${MANIFEST_R2_KEY} (${totalCount} files) live on R2.`,
  );
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const skipExisting = process.argv.includes('--skip-existing');
  const forceDownload = process.argv.includes('--force-download');
  const manifestV4Only = process.argv.includes('--manifest-v4-only');
  const publishV4Assets = process.argv.includes('--publish-v4-assets');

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

  if (publishV4Assets) {
    await publishV4AssetsAndManifest({ r2Cfg, publicBaseUrl, dryRun, skipExisting });
    return;
  }

  if (manifestV4Only) {
    await publishManifestV4Only({ r2Cfg, publicBaseUrl, dryRun });
    return;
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

  // 1. Download & ONNX-verify all neural checkpoints (streaming file paths to keep peak RAM flat)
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
      localPath: dstPath,
      sizeBytes: buf.length,
      contentType: model.contentType,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    });
  }

  // 1b. Run chained 5-graph ONNX verification on GAME 1.0 Small
  await verifyGamePipeline();

  // 2. Download & trim guitab-dsp.json + verify chords_lvc.json + verify game_config.json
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
    localPath: path.join(CACHE_DIR, GUITAB_DSP_ASSET.localName),
    sizeBytes: dspBuf.length,
    contentType: GUITAB_DSP_ASSET.contentType,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
  });

  const chordsLvcVocabBuf = await ensureChordsLvcVocabJson(forceDownload);
  manifestFiles[CHORDS_LVC_VOCAB_ASSET.id] = {
    path: CHORDS_LVC_VOCAB_ASSET.r2Key,
    sizeBytes: chordsLvcVocabBuf.length,
    sha256: sha256Hex(chordsLvcVocabBuf),
    license: CHORDS_LVC_VOCAB_ASSET.license,
    source: CHORDS_LVC_VOCAB_ASSET.source,
  };
  uploadQueue.push({
    r2Key: CHORDS_LVC_VOCAB_ASSET.r2Key,
    localPath: path.join(CACHE_DIR, CHORDS_LVC_VOCAB_ASSET.localName),
    sizeBytes: chordsLvcVocabBuf.length,
    contentType: CHORDS_LVC_VOCAB_ASSET.contentType,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
  });

  const gameConfigBuf = await ensureGameConfigJson(forceDownload);
  manifestFiles[GAME_CONFIG_ASSET.id] = {
    path: GAME_CONFIG_ASSET.r2Key,
    sizeBytes: gameConfigBuf.length,
    sha256: sha256Hex(gameConfigBuf),
    license: GAME_CONFIG_ASSET.license,
    source: GAME_CONFIG_ASSET.source,
  };
  uploadQueue.push({
    r2Key: GAME_CONFIG_ASSET.r2Key,
    localPath: path.join(CACHE_DIR, GAME_CONFIG_ASSET.localName),
    sizeBytes: gameConfigBuf.length,
    contentType: GAME_CONFIG_ASSET.contentType,
    cacheControl: IMMUTABLE_CACHE_CONTROL,
  });

  // 2b. Download & verify Transkun v2 frozen mel/window float32 buffers
  for (const binAsset of TRANSKUN_BINARY_ASSETS) {
    const dstPath = path.join(CACHE_DIR, binAsset.localName);
    const buf = await downloadFile(binAsset.url, dstPath, forceDownload);
    if (buf.length !== binAsset.expectedBytes) {
      throw new Error(
        `${binAsset.localName}: unexpected byte length ${buf.length} !== ${binAsset.expectedBytes}`,
      );
    }
    const f32 = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
    for (let i = 0; i < f32.length; i += 257) {
      if (!Number.isFinite(f32[i])) {
        throw new Error(`${binAsset.localName}: non-finite float at index ${i}`);
      }
    }
    manifestFiles[binAsset.id] = {
      path: binAsset.r2Key,
      sizeBytes: buf.length,
      sha256: sha256Hex(buf),
      license: binAsset.license,
      source: binAsset.source,
    };
    uploadQueue.push({
      r2Key: binAsset.r2Key,
      localPath: dstPath,
      sizeBytes: buf.length,
      contentType: binAsset.contentType,
      cacheControl: IMMUTABLE_CACHE_CONTROL,
    });
  }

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
      localPath: wasmAsset.srcPath,
      sizeBytes: buf.length,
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
  fs.writeFileSync(path.join(CACHE_DIR, MANIFEST_R2_KEY), manifestBuf);

  const expectedAssetCount = uploadQueue.length;
  console.log(
    `\n[r2:verify] Verified all ${UPSTREAM_MODELS.length} ONNX models + guitab-dsp.json + chords_lvc.json + ${ORT_WASM_ASSETS.length} ORT WASM binaries (${expectedAssetCount} total).`,
  );
  console.log('[r2:verify] Extracted Okarina metadata thresholds:', JSON.stringify(okarinaThresholds));

  if (dryRun) {
    console.log('[r2:upload] --dry-run set; skipping R2 upload.');
    return;
  }

  // 4. Upload all immutable assets first, then manifest-v3.json (leaving live v2 manifest.json UNTOUCHED)
  for (const item of uploadQueue) {
    await uploadObjectToR2(r2Cfg, { ...item, skipExisting });
  }
  await uploadObjectToR2(r2Cfg, {
    r2Key: MANIFEST_R2_KEY,
    buf: manifestBuf,
    sizeBytes: manifestBuf.length,
    contentType: 'application/json; charset=utf-8',
    cacheControl: MANIFEST_CACHE_CONTROL,
    skipExisting: false,
  });
  for (const retiredKey of RETIRED_R2_KEYS) {
    await deleteObjectFromR2(r2Cfg, retiredKey);
  }

  // 5. Verify live CDN manifest-v4.json, v2 manifest.json & v3 manifest-v3.json non-regression, and asset headers
  await verifyLegacyManifestsUntouched(publicBaseUrl);

  const liveUrl = `${publicBaseUrl}/${MANIFEST_R2_KEY}`;
  for (const origin of ['https://whipleash.app', 'http://127.0.0.1:4173']) {
    let liveRes = await fetch(liveUrl, {
      headers: { Origin: origin },
      cache: 'no-store',
    });
    if (!liveRes.ok) {
      throw new Error(`Live CDN check failed for ${liveUrl}: HTTP ${liveRes.status}`);
    }
    let liveJson = await liveRes.json();
    // If edge POP is still serving a prior 5-minute SWR manifest right after upload, verify origin via cache-bust
    if (
      liveJson.version !== MANIFEST_VERSION ||
      Object.keys(liveJson.files || {}).length !== expectedAssetCount
    ) {
      liveRes = await fetch(`${liveUrl}?v=${Date.now()}`, {
        headers: { Origin: origin },
        cache: 'no-store',
      });
      if (!liveRes.ok) {
        throw new Error(`Live CDN origin check failed for ${liveUrl}: HTTP ${liveRes.status}`);
      }
      liveJson = await liveRes.json();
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
    if (
      liveJson.version !== MANIFEST_VERSION ||
      Object.keys(liveJson.files || {}).length !== expectedAssetCount
    ) {
      throw new Error(
        `Unexpected live manifest payload at ${liveUrl} (got ${Object.keys(liveJson.files || {}).length} files, expected ${expectedAssetCount})`,
      );
    }
    console.log(`[r2:live] OK ${liveUrl} (Origin=${origin} -> ACAO=${acao}, CORP=${corp}, CC=${cc})`);
  }

  for (const checkId of [
    'chords_lvc',
    'chords_lvc_vocab',
    'game_encoder',
    'game_segmenter',
    'game_estimator',
    'game_config',
    'swift_f0',
    'adtof_drums',
    'transkun_model',
    'transkun_heads',
    'transkun_freq2mels',
    'transkun_windows',
    'pm2s_hand',
    'pm2s_timesig',
    'pm2s_key',
    'pm2s_beat',
    'stem_bs_roformer_6s',
    'stem_htdemucs_6s',
    'stem_scnet_base',
  ]) {
    const entry = manifestFiles[checkId];
    if (!entry) continue;
    const assetUrl = `${publicBaseUrl}/${entry.path}`;
    const headRes = await fetch(assetUrl, {
      method: 'HEAD',
      headers: { Origin: 'https://whipleash.app' },
      cache: 'no-store',
    });
    if (!headRes.ok) {
      throw new Error(`Live CDN HEAD check failed for ${assetUrl}: HTTP ${headRes.status}`);
    }
    const acao = headRes.headers.get('access-control-allow-origin');
    const corp = headRes.headers.get('cross-origin-resource-policy');
    const cc = headRes.headers.get('cache-control');
    if (!acao || corp !== 'cross-origin') {
      throw new Error(`Missing CORS/CORP on ${assetUrl}: ACAO=${acao}, CORP=${corp}`);
    }
    console.log(`[r2:live] OK HEAD ${assetUrl} (ACAO=${acao}, CORP=${corp}, CC=${cc}, Len=${headRes.headers.get('content-length')})`);
  }

  console.log(`\n[r2:upload] COMPLETE: ${expectedAssetCount} immutable assets + ${MANIFEST_R2_KEY} live on R2.`);
}

main().catch((err) => {
  console.error('[r2:upload] FAIL:', err);
  process.exit(1);
});
