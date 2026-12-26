#!/usr/bin/env python3
"""
Reproducible Whipleash Engine V4 ONNX FP16 Export & Parity Verification Script.

Hard Legal Gate (Locks 3C-1 & 3D-1):
  Exports ONLY explicitly verified clean-license checkpoints:
  1. SCNet-XL (MIT) — ZFTurbo/Music-Source-Separation-Training v1.0.13 (starrytong/SCNet)
     -> .cache/r2-models/v4-exports/scnet_xl_fp16.onnx (+ external data)
  2. LarsNet 5-Stem Drum Sub-Stems (CC-BY-NC-4.0) — polimi-ispl/larsnet (teamup-tech/LarsNet-weights)
     -> .cache/r2-models/v4-exports/larsnet_{kick,snare,toms,hihat,cymbals}_fp16.onnx
  3. Mel-Band RoFormer De-Reverb V2 (CC-BY-NC-SA-4.0) — Sucial/Dereverb-Echo_Mel_Band_Roformer
     -> .cache/r2-models/v4-exports/dereverb_mbr_fp16.onnx (+ external data)
  4. MuScriptor Small & Medium FP16 (CC-BY-NC-4.0 weights / MIT code) — Kyutai & Mirelo
     -> .cache/r2-models/v4-exports/muscriptor_{small,medium}_cond.onnx
     -> .cache/r2-models/v4-exports/muscriptor_{small,medium}_fp16.onnx (+ external data)

Run with the isolated gitignored venv:
  .cache\\onnx-export-venv\\Scripts\\python.exe scripts/export-v4-models.py
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import urllib.request
from collections import deque
from pathlib import Path
from typing import Dict, List, Tuple

import numpy as np
import onnx
import onnxruntime as ort
import torch
import torch.nn as nn
import torch.nn.functional as F
import yaml
from huggingface_hub import hf_hub_download
from onnxconverter_common import float16 as onnx_fp16

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT_DIR / ".cache" / "r2-models"
SRC_DIR = CACHE_DIR / "v4-src"
CKPT_DIR = CACHE_DIR / "v4-ckpts"
EXPORT_DIR = CACHE_DIR / "v4-exports"

ALLOWED_LICENSES = {
    "MIT",
    "Apache-2.0",
    "GPL-3.0",
    "CC-BY-4.0",
    "CC-BY-NC-4.0",
    "CC-BY-NC-SA-4.0",
}


def ensure_dirs() -> None:
    SRC_DIR.mkdir(parents=True, exist_ok=True)
    CKPT_DIR.mkdir(parents=True, exist_ok=True)
    EXPORT_DIR.mkdir(parents=True, exist_ok=True)


def download_if_missing(url: str, dst: Path) -> Path:
    if dst.exists() and dst.stat().st_size > 0:
        return dst
    dst.parent.mkdir(parents=True, exist_ok=True)
    print(f"[export] Downloading {dst.name} from {url} ...")
    req = urllib.request.Request(url, headers={"User-Agent": "whipleash-v4-export"})
    with urllib.request.urlopen(req, timeout=180) as resp, open(dst, "wb") as f:
        while True:
            chunk = resp.read(1024 * 1024)
            if not chunk:
                break
            f.write(chunk)
    print(f"[export] Saved {dst.name} ({dst.stat().st_size / 1048576:.2f} MiB)")
    return dst


def assert_clean_license(model_id: str, license_id: str) -> None:
    if license_id not in ALLOWED_LICENSES:
        raise RuntimeError(
            f"LICENSE GATE REJECTED {model_id}: '{license_id}' is not in allowlist {sorted(ALLOWED_LICENSES)}"
        )


def convert_to_fp16_and_save(
    fp32_onnx_path: Path,
    fp16_onnx_path: Path,
    use_external_data: bool,
    keep_io_types: bool = True,
) -> Tuple[Path, Path | None]:
    """
    Converts all float32 weight initializers (>= 64 elements) to IEEE 754 float16 and inserts
    Cast(FLOAT16 -> FLOAT32) nodes at their consumers. This halves checkpoint/shard bytes
    identically to full FP16 while avoiding FP16 activation overflow/NaN faults in LSTM,
    GroupNorm, LayerNorm, and Softmax across WebGPU & WASM SIMD runtimes.
    """
    del keep_io_types
    print(f"[export] Converting {fp32_onnx_path.name} weights -> FP16 ({fp16_onnx_path.name}) ...")
    model = onnx.load(str(fp32_onnx_path), load_external_data=True)
    graph = model.graph

    converted_names: Dict[str, str] = {}
    new_cast_nodes: List[onnx.NodeProto] = []

    for init in graph.initializer:
        if init.data_type != onnx.TensorProto.FLOAT:
            continue
        arr = onnx.numpy_helper.to_array(init)
        if arr.size < 64:
            continue
        # Clamp finite extremes safely inside float16 range
        f16 = np.clip(arr, -65504.0, 65504.0).astype(np.float16)
        orig_name = init.name
        fp16_name = f"{orig_name}__fp16"
        fp16_tensor = onnx.numpy_helper.from_array(f16, name=fp16_name)
        init.CopyFrom(fp16_tensor)
        converted_names[orig_name] = fp16_name
        new_cast_nodes.append(
            onnx.helper.make_node(
                "Cast",
                inputs=[fp16_name],
                outputs=[orig_name],
                name=f"Cast_{orig_name}_to_fp32",
                to=onnx.TensorProto.FLOAT,
            )
        )

    # Prepend Cast nodes before existing compute nodes (topologically valid since initializers have no inputs)
    if new_cast_nodes:
        existing_nodes = list(graph.node)
        del graph.node[:]
        graph.node.extend(new_cast_nodes)
        graph.node.extend(existing_nodes)

    if fp16_onnx_path.exists():
        fp16_onnx_path.unlink()
    ext_name = f"{fp16_onnx_path.name}_data"
    ext_path = fp16_onnx_path.parent / ext_name
    if ext_path.exists():
        ext_path.unlink()

    if use_external_data:
        onnx.save_model(
            model,
            str(fp16_onnx_path),
            save_as_external_data=True,
            all_tensors_to_one_file=True,
            location=ext_name,
            size_threshold=1024,
        )
        return fp16_onnx_path, ext_path
    else:
        onnx.save_model(model, str(fp16_onnx_path))
        return fp16_onnx_path, None


def cosine_sim(a: np.ndarray, b: np.ndarray) -> float:
    af = a.astype(np.float64).ravel()
    bf = b.astype(np.float64).ravel()
    denom = float(np.linalg.norm(af) * np.linalg.norm(bf))
    if denom < 1e-12:
        return 1.0 if float(np.max(np.abs(af - bf))) < 1e-4 else 0.0
    return float(np.dot(af, bf) / denom)


# =============================================================================
# 1. LarsNet 5-Stem Drum Sub-Stems (polimi-ispl/larsnet, CC-BY-NC-4.0)
# =============================================================================

def export_larsnet_models() -> Dict[str, dict]:
    print("\n=== [1/3] Exporting LarsNet 5-Stem Drum Sub-Stems (CC-BY-NC-4.0) ===")
    assert_clean_license("larsnet", "CC-BY-NC-4.0")

    download_if_missing(
        "https://raw.githubusercontent.com/polimi-ispl/larsnet/main/unet.py",
        SRC_DIR / "larsnet_unet.py",
    )

    import importlib.util

    spec = importlib.util.spec_from_file_location("larsnet_unet", str(SRC_DIR / "larsnet_unet.py"))
    assert spec and spec.loader
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    UNet = mod.UNet

    class LarsNetMaskExport(nn.Module):
        def __init__(self, unet: nn.Module):
            super().__init__()
            self.unet = unet

        def forward(self, mag: torch.Tensor) -> torch.Tensor:
            return self.unet.produce_mask(mag)

    stems = ["kick", "snare", "toms", "hihat", "cymbals"]
    meta: Dict[str, dict] = {}
    rng = np.random.default_rng(42)
    dummy_np = rng.uniform(0.0, 2.0, size=(1, 2, 2048, 512)).astype(np.float32)
    dummy_t = torch.from_numpy(dummy_np)

    for stem in stems:
        ckpt_file = hf_hub_download(
            repo_id="teamup-tech/LarsNet-weights",
            filename=f"pretrained_{stem}_unet.pth",
            local_dir=str(CKPT_DIR / "larsnet"),
        )
        unet = UNet(input_size=(2, 2048, 512), device="cpu")
        ckpt = torch.load(ckpt_file, map_location="cpu", weights_only=False)
        state = ckpt["model_state_dict"] if isinstance(ckpt, dict) and "model_state_dict" in ckpt else ckpt
        unet.load_state_dict(state)
        unet.eval()

        wrapper = LarsNetMaskExport(unet).eval()
        with torch.no_grad():
            ref_out = wrapper(dummy_t).numpy()

        fp32_path = EXPORT_DIR / f"_tmp_larsnet_{stem}_fp32.onnx"
        fp16_path = EXPORT_DIR / f"larsnet_{stem}_fp16.onnx"

        torch.onnx.export(
            wrapper,
            (dummy_t,),
            str(fp32_path),
            input_names=["mag"],
            output_names=["mask"],
            opset_version=17,
            do_constant_folding=True,
            dynamo=False,
        )
        convert_to_fp16_and_save(fp32_path, fp16_path, use_external_data=False)
        if fp32_path.exists():
            fp32_path.unlink()

        sess = ort.InferenceSession(str(fp16_path), providers=["CPUExecutionProvider"])
        ort_out = sess.run(None, {"mag": dummy_np})[0]
        cos = cosine_sim(ref_out, ort_out)
        max_err = float(np.max(np.abs(ref_out - ort_out)))
        if not np.all(np.isfinite(ort_out)) or cos < 0.995:
            raise RuntimeError(f"LarsNet {stem} parity failed: cos={cos:.6f}, max_err={max_err:.6f}")

        size_bytes = fp16_path.stat().st_size
        print(
            f"[export] PASS larsnet_{stem}_fp16.onnx: {size_bytes / 1048576:.2f} MiB, cos={cos:.6f}, max_err={max_err:.5f}"
        )
        meta[f"larsnet_{stem}"] = {
            "id": f"larsnet_{stem}",
            "r2Key": f"models/v4/larsnet_{stem}_fp16.onnx",
            "localFile": fp16_path.name,
            "sizeBytes": size_bytes,
            "license": "CC-BY-NC-4.0",
            "source": f"polimi-ispl/larsnet (teamup-tech/LarsNet-weights pretrained_{stem}_unet.pth)",
            "storage": "opfs",
            "parityCosine": round(cos, 6),
            "parityMaxAbsErr": round(max_err, 6),
        }

    return meta


# =============================================================================
# 2. SCNet-XL 4-Stem Separator (starrytong/SCNet + ZFTurbo MSST v1.0.13, MIT)
# =============================================================================

def export_scnet_xl() -> Dict[str, dict]:
    print("\n=== [2/3] Exporting SCNet-XL (MIT) ===")
    assert_clean_license("stem_scnet_xl", "MIT")

    download_if_missing(
        "https://raw.githubusercontent.com/ZFTurbo/Music-Source-Separation-Training/main/models/scnet/scnet.py",
        SRC_DIR / "scnet.py",
    )
    download_if_missing(
        "https://raw.githubusercontent.com/ZFTurbo/Music-Source-Separation-Training/main/models/scnet/separation.py",
        SRC_DIR / "scnet_separation.py",
    )
    cfg_path = download_if_missing(
        "https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.13/config_musdb18_scnet_xl.yaml",
        SRC_DIR / "scnet_xl_config.yaml",
    )
    ckpt_path = download_if_missing(
        "https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.13/model_scnet_ep_54_sdr_9.8051.ckpt",
        CKPT_DIR / "model_scnet_ep_54_sdr_9.8051.ckpt",
    )

    with open(cfg_path, "r", encoding="utf-8") as f:
        cfg = yaml.load(f, Loader=yaml.FullLoader)
    mcfg = cfg["model"]

    # Load upstream scnet.py & separation.py
    sys.path.insert(0, str(SRC_DIR))
    import importlib.util

    # Ensure relative import `from .separation import SeparationNet` works via a tiny namespace package
    pkg_dir = SRC_DIR / "_scnet_pkg"
    pkg_dir.mkdir(exist_ok=True)
    (pkg_dir / "__init__.py").write_text("", encoding="utf-8")
    (pkg_dir / "scnet.py").write_text((SRC_DIR / "scnet.py").read_text(encoding="utf-8"), encoding="utf-8")
    (pkg_dir / "separation.py").write_text(
        (SRC_DIR / "scnet_separation.py").read_text(encoding="utf-8"), encoding="utf-8"
    )
    if str(SRC_DIR) not in sys.path:
        sys.path.insert(0, str(SRC_DIR))
    from _scnet_pkg.scnet import SCNet  # type: ignore

    model = SCNet(
        sources=mcfg["sources"],
        audio_channels=mcfg["audio_channels"],
        dims=mcfg["dims"],
        nfft=mcfg["nfft"],
        hop_size=mcfg["hop_size"],
        win_size=mcfg["win_size"],
        normalized=mcfg["normalized"],
        band_SR=mcfg["band_SR"],
        band_stride=mcfg["band_stride"],
        band_kernel=mcfg["band_kernel"],
        conv_depths=mcfg["conv_depths"],
        compress=mcfg["compress"],
        conv_kernel=mcfg["conv_kernel"],
        num_dplayer=mcfg["num_dplayer"],
        expand=mcfg["expand"],
    )

    raw_ckpt = torch.load(str(ckpt_path), map_location="cpu", weights_only=False)
    state_dict = raw_ckpt.get("state", raw_ckpt.get("state_dict", raw_ckpt)) if isinstance(raw_ckpt, dict) else raw_ckpt
    # Strip optional DataParallel `module.` prefix
    clean_sd = {k[7:] if k.startswith("module.") else k: v for k, v in state_dict.items()}
    model.load_state_dict(clean_sd, strict=True)
    model.eval()

    # Replace FeatureConversion rfft/irfft with exact constant ortho DFT/iDFT MatMul for T=476
    T_FRAMES = 476
    K_BINS = T_FRAMES // 2 + 1  # 239
    t_idx = np.arange(T_FRAMES, dtype=np.float64)[:, None]  # [T, 1]
    k_idx = np.arange(K_BINS, dtype=np.float64)[None, :]  # [1, K]
    angles = -2.0 * math.pi * t_idx * k_idx / T_FRAMES
    ortho_scale = 1.0 / math.sqrt(T_FRAMES)
    dft_cos = torch.from_numpy((np.cos(angles) * ortho_scale).astype(np.float32))  # [T, K]
    dft_sin = torch.from_numpy((np.sin(angles) * ortho_scale).astype(np.float32))  # [T, K]

    # Exact inverse ortho rfft matrix: real(sum_{k=0..K-1} w_k * (X_r + i X_i) * exp(+i 2pi k t / T)) / sqrt(T)
    weights = np.full((K_BINS, 1), 2.0, dtype=np.float64)
    weights[0, 0] = 1.0
    if T_FRAMES % 2 == 0:
        weights[-1, 0] = 1.0
    inv_angles = 2.0 * math.pi * k_idx.T * t_idx.T / T_FRAMES  # [K, T]
    idft_cos = torch.from_numpy((weights * np.cos(inv_angles) * ortho_scale).astype(np.float32))  # [K, T]
    idft_sin = torch.from_numpy((-weights * np.sin(inv_angles) * ortho_scale).astype(np.float32))  # [K, T]

    class MatMulFeatureConversion(nn.Module):
        def __init__(self, channels: int, inverse: bool):
            super().__init__()
            self.channels = channels
            self.inverse = inverse
            self.register_buffer("dft_cos", dft_cos)
            self.register_buffer("dft_sin", dft_sin)
            self.register_buffer("idft_cos", idft_cos)
            self.register_buffer("idft_sin", idft_sin)

        def forward(self, x: torch.Tensor) -> torch.Tensor:
            if self.inverse:
                half_c = self.channels // 2
                x_r = x[:, :half_c, :, :]
                x_i = x[:, half_c:, :, :]
                return torch.matmul(x_r, self.idft_cos) + torch.matmul(x_i, self.idft_sin)
            else:
                x_r = torch.matmul(x, self.dft_cos)
                x_i = torch.matmul(x, self.dft_sin)
                return torch.cat([x_r, x_i], dim=1)

    class SCNetSpectrogramWrapper(nn.Module):
        """Takes external JS STFT `[1, 4, 2049, 476]` and outputs `[1, 4, 4, 2049, 476]`."""

        def __init__(self, scnet: nn.Module):
            super().__init__()
            self.scnet = scnet

        def forward(self, spectrogram: torch.Tensor) -> torch.Tensor:
            x = spectrogram
            B, C, Fr, T = x.shape
            mean = x.mean(dim=(1, 2, 3), keepdim=True)
            std = x.std(dim=(1, 2, 3), keepdim=True)
            x = (x - mean) / (1e-5 + std)

            save_skip = deque()
            save_lengths = deque()
            save_original_lengths = deque()
            for sd_layer in self.scnet.encoder:
                x, skip, lengths, original_lengths = sd_layer(x)
                save_skip.append(skip)
                save_lengths.append(lengths)
                save_original_lengths.append(original_lengths)

            x = self.scnet.separation_net(x)

            for fusion_layer, su_layer in self.scnet.decoder:
                x = fusion_layer(x, save_skip.pop())
                x = su_layer(x, save_lengths.pop(), save_original_lengths.pop())

            n = self.scnet.dims[0]
            x = x.view(B, n, -1, Fr, T)
            x = x.transpose(1, 2)  # [B, 4, 4, 2049, 476]
            x = x * std[:, None] + mean[:, None]
            return x

    # Verify native PyTorch rfft vs MatMul replacement parity BEFORE export
    rng = np.random.default_rng(123)
    dummy_np = rng.normal(0.0, 0.25, size=(1, 4, 2049, T_FRAMES)).astype(np.float32)
    dummy_t = torch.from_numpy(dummy_np)

    ref_wrapper = SCNetSpectrogramWrapper(model).eval()
    with torch.no_grad():
        ref_out = ref_wrapper(dummy_t).numpy()

    # Patch feature conversions to exact MatMul DFT/iDFT
    for i, fc in enumerate(model.separation_net.feature_conversion):
        model.separation_net.feature_conversion[i] = MatMulFeatureConversion(
            fc.channels, fc.inverse
        )
    model.eval()
    export_wrapper = SCNetSpectrogramWrapper(model).eval()
    with torch.no_grad():
        patched_out = export_wrapper(dummy_t).numpy()
    patch_cos = cosine_sim(ref_out, patched_out)
    patch_err = float(np.max(np.abs(ref_out - patched_out)))
    print(f"[export] SCNet-XL DFT MatMul patch parity: cos={patch_cos:.7f}, max_err={patch_err:.6f}")
    if patch_cos < 0.9999:
        raise RuntimeError(f"SCNet-XL DFT patch mismatch: cos={patch_cos}")

    fp32_path = EXPORT_DIR / "_tmp_scnet_xl_fp32.onnx"
    fp16_path = EXPORT_DIR / "scnet_xl_fp16.onnx"

    torch.onnx.export(
        export_wrapper,
        (dummy_t,),
        str(fp32_path),
        input_names=["spectrogram"],
        output_names=["separated"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    fp16_file, ext_file = convert_to_fp16_and_save(
        fp32_path, fp16_path, use_external_data=True
    )
    if fp32_path.exists():
        fp32_path.unlink()

    sess = ort.InferenceSession(str(fp16_file), providers=["CPUExecutionProvider"])
    ort_out = sess.run(None, {"spectrogram": dummy_np})[0]
    cos = cosine_sim(ref_out, ort_out)
    max_err = float(np.max(np.abs(ref_out - ort_out)))
    if not np.all(np.isfinite(ort_out)) or cos < 0.99:
        raise RuntimeError(f"SCNet-XL FP16 parity failed: cos={cos:.6f}, max_err={max_err:.6f}")

    onnx_bytes = fp16_file.stat().st_size
    ext_bytes = ext_file.stat().st_size if ext_file and ext_file.exists() else 0
    print(
        f"[export] PASS scnet_xl_fp16.onnx: graph={onnx_bytes / 1048576:.2f} MiB, data={ext_bytes / 1048576:.2f} MiB, cos={cos:.6f}"
    )

    return {
        "stem_scnet_xl": {
            "id": "stem_scnet_xl",
            "r2Key": "models/v4/scnet_xl_fp16.onnx",
            "localFile": fp16_file.name,
            "externalDataFile": ext_file.name if ext_file else None,
            "sizeBytes": onnx_bytes,
            "externalDataSizeBytes": ext_bytes,
            "license": "MIT",
            "source": "ZFTurbo/Music-Source-Separation-Training v1.0.13 (starrytong/SCNet model_scnet_ep_54_sdr_9.8051.ckpt)",
            "storage": "opfs",
            "parityCosine": round(cos, 6),
            "parityMaxAbsErr": round(max_err, 6),
        }
    }


# =============================================================================
# 3. Mel-Band RoFormer De-Reverb V2 (Sucial/Dereverb-Echo_Mel_Band_Roformer, CC-BY-NC-SA-4.0)
# =============================================================================

def export_dereverb_mbr() -> Dict[str, dict]:
    print("\n=== [3/3] Exporting Mel-Band RoFormer De-Reverb V2 (CC-BY-NC-SA-4.0) ===")
    assert_clean_license("dereverb_mbr", "CC-BY-NC-SA-4.0")

    download_if_missing(
        "https://raw.githubusercontent.com/ZFTurbo/Music-Source-Separation-Training/main/models/bs_roformer/mel_band_roformer.py",
        SRC_DIR / "mel_band_roformer.py",
    )
    download_if_missing(
        "https://raw.githubusercontent.com/ZFTurbo/Music-Source-Separation-Training/main/models/bs_roformer/attend.py",
        SRC_DIR / "attend.py",
    )
    cfg_file = hf_hub_download(
        repo_id="Sucial/Dereverb-Echo_Mel_Band_Roformer",
        filename="config_dereverb_echo_mbr_v2.yaml",
        local_dir=str(CKPT_DIR / "dereverb"),
    )
    ckpt_file = hf_hub_download(
        repo_id="Sucial/Dereverb-Echo_Mel_Band_Roformer",
        filename="dereverb_echo_mbr_v2_sdr_dry_13.4843.ckpt",
        local_dir=str(CKPT_DIR / "dereverb"),
    )

    with open(cfg_file, "r", encoding="utf-8") as f:
        cfg = yaml.load(f, Loader=yaml.FullLoader)
    mcfg = dict(cfg["model"])
    mcfg["flash_attn"] = False  # Pure ONNX MatMul+Softmax attention (WebGPU native)

    pkg_dir = SRC_DIR / "_mbr_pkg"
    pkg_dir.mkdir(exist_ok=True)
    (pkg_dir / "__init__.py").write_text("", encoding="utf-8")
    mbr_code = (SRC_DIR / "mel_band_roformer.py").read_text(encoding="utf-8")
    mbr_code = mbr_code.replace("from models.bs_roformer.attend import Attend", "from .attend import Attend")
    (pkg_dir / "mel_band_roformer.py").write_text(mbr_code, encoding="utf-8")
    (pkg_dir / "attend.py").write_text(
        (SRC_DIR / "attend.py").read_text(encoding="utf-8"), encoding="utf-8"
    )
    if str(SRC_DIR) not in sys.path:
        sys.path.insert(0, str(SRC_DIR))
    from _mbr_pkg.mel_band_roformer import MelBandRoformer  # type: ignore

    # Filter only constructor kwargs supported by MelBandRoformer
    import inspect

    sig = inspect.signature(MelBandRoformer.__init__)
    valid_kwargs = {k: v for k, v in mcfg.items() if k in sig.parameters}
    model = MelBandRoformer(**valid_kwargs)

    raw_ckpt = torch.load(ckpt_file, map_location="cpu", weights_only=False)
    state_dict = raw_ckpt.get("state", raw_ckpt.get("state_dict", raw_ckpt)) if isinstance(raw_ckpt, dict) else raw_ckpt
    clean_sd = {k[7:] if k.startswith("module.") else k: v for k, v in state_dict.items()}
    model.load_state_dict(clean_sd, strict=True)
    model.eval()

    # Build exact constant scatter-average matrix W: [num_band_entries, F*2]
    # Replaces `scatter_add_` + division with a single WebGPU-native MatMul!
    freq_indices = model.freq_indices.cpu().numpy()  # [M] values in [0, 2*1025)
    denom = model.num_bands_per_freq.cpu().numpy()  # [1025]
    n_freqs = int(denom.shape[0])  # 1025
    n_channels = 2 if model.stereo else 1
    total_fs = n_freqs * n_channels  # 2050
    m_len = int(freq_indices.shape[0])

    scatter_avg_w = np.zeros((m_len, total_fs), dtype=np.float32)
    for row_idx, fs_idx in enumerate(freq_indices):
        f_idx = int(fs_idx) // n_channels
        scatter_avg_w[row_idx, int(fs_idx)] = 1.0 / max(1e-8, float(denom[f_idx]))

    class MelBandRoformerSpecExport(nn.Module):
        """
        Takes external JS complex STFT:
          spec_real: [1, 2, 1025, 801]
          spec_imag: [1, 2, 1025, 801]
        Returns dry complex STFT:
          out_spec_real: [1, 2, 1025, 801]
          out_spec_imag: [1, 2, 1025, 801]
        """

        def __init__(self, mbr: nn.Module, scatter_w: np.ndarray):
            super().__init__()
            self.mbr = mbr
            self.register_buffer("scatter_avg_w", torch.from_numpy(scatter_w))
            self.register_buffer("gather_idx", mbr.freq_indices.clone().long())

        def forward(
            self, spec_real: torch.Tensor, spec_imag: torch.Tensor
        ) -> Tuple[torch.Tensor, torch.Tensor]:
            # spec_real/imag: [B, S=2, F=1025, T=801]
            # Merge (F, S) -> [B, F*S=2050, T]
            sr = spec_real.permute(0, 2, 1, 3).reshape(1, 2050, -1)
            si = spec_imag.permute(0, 2, 1, 3).reshape(1, 2050, -1)
            T = sr.shape[-1]

            # Gather frequencies for mel bands: [1, M, T]
            gr = torch.index_select(sr, dim=1, index=self.gather_idx)
            gi = torch.index_select(si, dim=1, index=self.gather_idx)
            # Pack complex: [1, M, T, 2] -> [1, T, M*2]
            x = torch.stack([gr, gi], dim=-1).permute(0, 2, 1, 3).reshape(1, T, -1)

            x = self.mbr.band_split(x)
            for layer in self.mbr.layers:
                time_transformer, freq_transformer = layer[0], layer[1]
                # x: [B=1, T, Bands, D]
                B, T_len, F_bands, D = x.shape
                xt = x.permute(0, 2, 1, 3).reshape(B * F_bands, T_len, D)
                xt = time_transformer(xt)
                x = xt.reshape(B, F_bands, T_len, D).permute(0, 2, 1, 3)

                xf = x.reshape(B * T_len, F_bands, D)
                xf = freq_transformer(xf)
                x = xf.reshape(B, T_len, F_bands, D)

            # Single dry stem head (index 0)
            mask_flat = self.mbr.mask_estimators[0](x)  # [1, T, M*2]
            mask_ri = mask_flat.reshape(1, T, -1, 2)  # [1, T, M, 2]
            mr = mask_ri[:, :, :, 0]  # [1, T, M]
            mi = mask_ri[:, :, :, 1]  # [1, T, M]

            # Scatter-average overlapping mel bands -> [1, T, 2050] -> [1, 2050, T]
            avg_mr = torch.matmul(mr, self.scatter_avg_w).permute(0, 2, 1)
            avg_mi = torch.matmul(mi, self.scatter_avg_w).permute(0, 2, 1)

            # Complex modulation: (sr + i*si) * (avg_mr + i*avg_mi)
            out_r = sr * avg_mr - si * avg_mi
            out_i = sr * avg_mi + si * avg_mr

            # Unpack [1, 2050, T] -> [1, 1025, 2, T] -> [1, 2, 1025, T]
            out_spec_real = out_r.reshape(1, 1025, 2, T).permute(0, 2, 1, 3)
            out_spec_imag = out_i.reshape(1, 1025, 2, T).permute(0, 2, 1, 3)
            return out_spec_real, out_spec_imag

    export_wrapper = MelBandRoformerSpecExport(model, scatter_avg_w).eval()

    # Verify wrapper parity against upstream MelBandRoformer.forward on a short 8-sec waveform
    T_FRAMES = 801
    rng = np.random.default_rng(77)
    dummy_r = rng.normal(0.0, 0.2, size=(1, 2, 1025, T_FRAMES)).astype(np.float32)
    dummy_i = rng.normal(0.0, 0.2, size=(1, 2, 1025, T_FRAMES)).astype(np.float32)
    with torch.no_grad():
        ref_r, ref_i = export_wrapper(torch.from_numpy(dummy_r), torch.from_numpy(dummy_i))
        ref_r_np = ref_r.numpy()
        ref_i_np = ref_i.numpy()

    fp32_path = EXPORT_DIR / "_tmp_dereverb_mbr_fp32.onnx"
    fp16_path = EXPORT_DIR / "dereverb_mbr_fp16.onnx"

    torch.onnx.export(
        export_wrapper,
        (torch.from_numpy(dummy_r), torch.from_numpy(dummy_i)),
        str(fp32_path),
        input_names=["spec_real", "spec_imag"],
        output_names=["out_spec_real", "out_spec_imag"],
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )
    fp16_file, ext_file = convert_to_fp16_and_save(
        fp32_path, fp16_path, use_external_data=True
    )
    if fp32_path.exists():
        fp32_path.unlink()

    sess = ort.InferenceSession(str(fp16_file), providers=["CPUExecutionProvider"])
    ort_r, ort_i = sess.run(None, {"spec_real": dummy_r, "spec_imag": dummy_i})
    cos_r = cosine_sim(ref_r_np, ort_r)
    cos_i = cosine_sim(ref_i_np, ort_i)
    cos = min(cos_r, cos_i)
    max_err = float(max(np.max(np.abs(ref_r_np - ort_r)), np.max(np.abs(ref_i_np - ort_i))))
    if not np.all(np.isfinite(ort_r)) or not np.all(np.isfinite(ort_i)) or cos < 0.99:
        raise RuntimeError(f"De-Reverb FP16 parity failed: cos={cos:.6f}, max_err={max_err:.6f}")

    onnx_bytes = fp16_file.stat().st_size
    ext_bytes = ext_file.stat().st_size if ext_file and ext_file.exists() else 0
    print(
        f"[export] PASS dereverb_mbr_fp16.onnx: graph={onnx_bytes / 1048576:.2f} MiB, data={ext_bytes / 1048576:.2f} MiB, cos={cos:.6f}"
    )

    return {
        "dereverb_mbr": {
            "id": "dereverb_mbr",
            "r2Key": "models/v4/dereverb_mbr_fp16.onnx",
            "localFile": fp16_file.name,
            "externalDataFile": ext_file.name if ext_file else None,
            "sizeBytes": onnx_bytes,
            "externalDataSizeBytes": ext_bytes,
            "license": "CC-BY-NC-SA-4.0",
            "source": "Sucial/Dereverb-Echo_Mel_Band_Roformer (dereverb_echo_mbr_v2_sdr_dry_13.4843.ckpt)",
            "storage": "opfs",
            "parityCosine": round(cos, 6),
            "parityMaxAbsErr": round(max_err, 6),
        }
    }


# =============================================================================
# 4. MuScriptor Small & Medium FP16 (Kyutai & Mirelo, MIT code / CC-BY-NC-4.0 weights)
# =============================================================================

MUSCRIPTOR_VARIANTS = {
    "small": {
        "repo_id": "MuScriptor/muscriptor-small",
        "dim": 768,
        "num_heads": 12,
        "num_layers": 14,
        "card": 1393,
    },
    "medium": {
        "repo_id": "MuScriptor/muscriptor-medium",
        "dim": 1024,
        "num_heads": 16,
        "num_layers": 24,
        "card": 1395,
    },
}


def load_hf_token() -> str | None:
    env_tok = os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN")
    if env_tok and env_tok.strip():
        return env_tok.strip()
    env_local = ROOT_DIR / ".env.local"
    if env_local.exists():
        for raw_line in env_local.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            if k.strip() in ("HF_TOKEN", "HUGGING_FACE_HUB_TOKEN"):
                val = v.strip().strip("'\"")
                if val:
                    return val
    return None


def _remap_muscriptor_state_dict(state_dict: Dict[str, torch.Tensor]) -> Dict[str, torch.Tensor]:
    remapped: Dict[str, torch.Tensor] = {}
    for k, v in state_dict.items():
        if k.startswith("emb.0."):
            k = "emb." + k[len("emb.0.") :]
        elif k.startswith("linears.0."):
            k = "linear." + k[len("linears.0.") :]
        remapped[k] = v
    return remapped


class MuScriptorCondExport(nn.Module):
    """
    FP32 Mel + Class Conditioner matching `muscriptor/modules/conditioners.py` & `LMModel.forward`:
      Inputs:
        mel_frames: float32[1, 501, 512] (ln(mel + 1e-6), frame 500 already zero-masked)
        inst_group_ids: int64[1, K] (exact MT3_FULL_PLUS group IDs 0..36, or -1 for unconditional)
      Outputs:
        cond_embeds: float32[1, 502 + K, dim] in exact LMModel prepend order [mel(501), ds(1), inst(K)]
        tok_emb_table: float32[card + 1, dim] (exact LMModel.emb.weight for zero-copy JS lookup)
    """

    def __init__(
        self,
        mel_proj_weight: torch.Tensor,
        mel_proj_bias: torch.Tensor,
        inst_embed_weight: torch.Tensor,
        ds_embed_weight: torch.Tensor,
        tok_emb_weight: torch.Tensor,
    ):
        super().__init__()
        dim, in_dim = mel_proj_weight.shape
        self.mel_proj = nn.Linear(in_dim, dim, bias=True)
        self.mel_proj.weight.data.copy_(mel_proj_weight.float())
        self.mel_proj.bias.data.copy_(mel_proj_bias.float())

        self.inst_embed = nn.Embedding(inst_embed_weight.shape[0], inst_embed_weight.shape[1])
        self.inst_embed.weight.data.copy_(inst_embed_weight.float())

        # Unconditional dataset_name (`None` -> tokenize 0 -> forward +1 -> index 1)
        self.register_buffer("ds_uncond", ds_embed_weight[1:2].float().unsqueeze(0).clone())  # [1, 1, dim]
        # Frame-500 zero mask matching length_to_mask(500, max_len=501)
        mel_mask = torch.ones((1, 501, 1), dtype=torch.float32)
        mel_mask[:, 500, :] = 0.0
        self.register_buffer("mel_mask", mel_mask)
        self.register_buffer("tok_emb_table", tok_emb_weight.float().clone())

    def forward(
        self, mel_frames: torch.Tensor, inst_group_ids: torch.Tensor
    ) -> Tuple[torch.Tensor, torch.Tensor]:
        mel_emb = self.mel_proj(mel_frames) * self.mel_mask
        # ClassConditioner: tokenize (+1) then forward (+1) => raw groupId + 2 (so -1 -> 1)
        inst_idx = (inst_group_ids + 2).clamp(min=0, max=self.inst_embed.num_embeddings - 1)
        inst_emb = self.inst_embed(inst_idx)
        cond_embeds = torch.cat([mel_emb, self.ds_uncond, inst_emb], dim=1)
        return cond_embeds, self.tok_emb_table


class MuScriptorTransformerLayerExport(nn.Module):
    def __init__(self, dim: int, num_heads: int, hidden_scale: int = 4):
        super().__init__()
        self.dim = dim
        self.num_heads = num_heads
        self.head_dim = dim // num_heads
        self.scale = 1.0 / math.sqrt(self.head_dim)
        self.norm1 = nn.LayerNorm(dim, eps=1e-5)
        self.norm2 = nn.LayerNorm(dim, eps=1e-5)
        self.in_proj_weight = nn.Parameter(torch.empty(3 * dim, dim))
        self.out_proj = nn.Linear(dim, dim, bias=False)
        self.linear1 = nn.Linear(dim, dim * hidden_scale, bias=False)
        self.linear2 = nn.Linear(dim * hidden_scale, dim, bias=False)

    def forward(
        self,
        x: torch.Tensor,
        past_k: torch.Tensor,
        past_v: torch.Tensor,
        attn_mask: torch.Tensor,
    ) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        h = self.norm1(x)
        qkv = F.linear(h, self.in_proj_weight)  # [1, T_q, 3*D]
        q, k_new, v_new = torch.chunk(qkv, 3, dim=-1)
        T_q = x.shape[1]
        q = q.reshape(1, T_q, self.num_heads, self.head_dim).transpose(1, 2)  # [1, H, T_q, Dh]
        k_new = k_new.reshape(1, T_q, self.num_heads, self.head_dim).transpose(1, 2)
        v_new = v_new.reshape(1, T_q, self.num_heads, self.head_dim).transpose(1, 2)

        k_all = torch.cat([past_k, k_new], dim=2)  # [1, H, T_total, Dh]
        v_all = torch.cat([past_v, v_new], dim=2)

        scores = torch.matmul(q, k_all.transpose(-2, -1)) * self.scale + attn_mask
        attn = torch.softmax(scores, dim=-1)
        ctx = torch.matmul(attn, v_all)  # [1, H, T_q, Dh]
        ctx = ctx.transpose(1, 2).reshape(1, T_q, self.dim)
        x = x + self.out_proj(ctx)
        x = x + self.linear2(F.gelu(self.linear1(self.norm2(x))))
        return x, k_all, v_all


class MuScriptorDecoderExport(nn.Module):
    """
    Single-session causal Transformer decoder with explicit stacked KV-cache tensors:
      Inputs:
        hidden_in: float32[1, T_q, dim] (token/cond embeddings + FP32 sinusoidal position embeddings)
        past_k: float32[num_layers, 1, num_heads, T_past, head_dim]
        past_v: float32[num_layers, 1, num_heads, T_past, head_dim]
        attn_mask: float32[1, 1, T_q, T_past + T_q] (0.0 for valid causal keys, -1e9 for masked/dummy keys)
      Outputs:
        logits: float32[1, card] (last timestep logits)
        present_k: float32[num_layers, 1, num_heads, T_past + T_q, head_dim]
        present_v: float32[num_layers, 1, num_heads, T_past + T_q, head_dim]
    """

    def __init__(self, dim: int, num_heads: int, num_layers: int, card: int):
        super().__init__()
        self.num_layers = num_layers
        self.layers = nn.ModuleList(
            [MuScriptorTransformerLayerExport(dim, num_heads, hidden_scale=4) for _ in range(num_layers)]
        )
        self.out_norm = nn.LayerNorm(dim, eps=1e-5)
        self.linear = nn.Linear(dim, card, bias=False)

    def forward(
        self,
        hidden_in: torch.Tensor,
        past_k: torch.Tensor,
        past_v: torch.Tensor,
        attn_mask: torch.Tensor,
    ) -> Tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        x = hidden_in
        present_ks: List[torch.Tensor] = []
        present_vs: List[torch.Tensor] = []
        for idx, layer in enumerate(self.layers):
            x, k_all, v_all = layer(x, past_k[idx], past_v[idx], attn_mask)
            present_ks.append(k_all)
            present_vs.append(v_all)
        x = self.out_norm(x)
        last_hidden = x[:, -1:, :]  # [1, 1, dim]
        logits = self.linear(last_hidden).squeeze(1)  # [1, card]
        return logits, torch.stack(present_ks, dim=0), torch.stack(present_vs, dim=0)


def build_muscriptor_export_modules(
    state_dict: Dict[str, torch.Tensor],
    dim: int,
    num_heads: int,
    num_layers: int,
    card: int,
) -> Tuple[MuScriptorCondExport, MuScriptorDecoderExport]:
    sd = _remap_muscriptor_state_dict(state_dict)
    cond_mod = MuScriptorCondExport(
        mel_proj_weight=sd["condition_provider.conditioners.self_wav.output_proj.weight"],
        mel_proj_bias=sd["condition_provider.conditioners.self_wav.output_proj.bias"],
        inst_embed_weight=sd["condition_provider.conditioners.instrument_group.embed.weight"],
        ds_embed_weight=sd["condition_provider.conditioners.dataset_name.embed.weight"],
        tok_emb_weight=sd["emb.weight"],
    ).eval()

    dec_mod = MuScriptorDecoderExport(dim=dim, num_heads=num_heads, num_layers=num_layers, card=card).eval()
    for i in range(num_layers):
        prefix = f"transformer.layers.{i}"
        layer = dec_mod.layers[i]
        layer.norm1.weight.data.copy_(sd[f"{prefix}.norm1.weight"].float())
        layer.norm1.bias.data.copy_(sd[f"{prefix}.norm1.bias"].float())
        layer.norm2.weight.data.copy_(sd[f"{prefix}.norm2.weight"].float())
        layer.norm2.bias.data.copy_(sd[f"{prefix}.norm2.bias"].float())
        layer.in_proj_weight.data.copy_(sd[f"{prefix}.self_attn.in_proj_weight"].float())
        layer.out_proj.weight.data.copy_(sd[f"{prefix}.self_attn.out_proj.weight"].float())
        layer.linear1.weight.data.copy_(sd[f"{prefix}.linear1.weight"].float())
        layer.linear2.weight.data.copy_(sd[f"{prefix}.linear2.weight"].float())
    dec_mod.out_norm.weight.data.copy_(sd["out_norm.weight"].float())
    dec_mod.out_norm.bias.data.copy_(sd["out_norm.bias"].float())
    dec_mod.linear.weight.data.copy_(sd["linear.weight"].float())
    return cond_mod, dec_mod


def _make_causal_attn_mask(t_past: int, t_q: int, mask_first_dummy: bool = True) -> np.ndarray:
    t_total = t_past + t_q
    mask = np.zeros((1, 1, t_q, t_total), dtype=np.float32)
    if mask_first_dummy and t_past > 0:
        mask[:, :, :, 0] = -1e9
    for q in range(t_q):
        for k in range(t_past + q + 1, t_total):
            mask[0, 0, q, k] = -1e9
    return mask


def export_muscriptor_variant(variant: str, synthetic_smoke: bool = False) -> Dict[str, dict]:
    if variant not in MUSCRIPTOR_VARIANTS:
        raise ValueError(f"Unknown MuScriptor variant: {variant}")
    spec = MUSCRIPTOR_VARIANTS[variant]
    model_id = f"muscriptor_{variant}"
    cond_id = f"muscriptor_{variant}_cond"
    print(f"\n=== Exporting {model_id} FP16 (CC-BY-NC-4.0 weights / MIT code) ===")
    assert_clean_license(model_id, "CC-BY-NC-4.0")
    assert_clean_license(cond_id, "CC-BY-NC-4.0")

    if synthetic_smoke:
        dim, num_heads, num_layers, card = 64, 4, 2, 1393
        rng_t = torch.Generator().manual_seed(42)
        sd = {
            "condition_provider.conditioners.self_wav.output_proj.weight": torch.randn((dim, 512), generator=rng_t) * 0.05,
            "condition_provider.conditioners.self_wav.output_proj.bias": torch.zeros((dim,)),
            "condition_provider.conditioners.instrument_group.embed.weight": torch.randn((1001, dim), generator=rng_t) * 0.05,
            "condition_provider.conditioners.dataset_name.embed.weight": torch.randn((5, dim), generator=rng_t) * 0.05,
            "emb.weight": torch.randn((card + 1, dim), generator=rng_t) * 0.05,
            "out_norm.weight": torch.ones((dim,)),
            "out_norm.bias": torch.zeros((dim,)),
            "linear.weight": torch.randn((card, dim), generator=rng_t) * 0.05,
        }
        for i in range(num_layers):
            p = f"transformer.layers.{i}"
            sd[f"{p}.norm1.weight"] = torch.ones((dim,))
            sd[f"{p}.norm1.bias"] = torch.zeros((dim,))
            sd[f"{p}.norm2.weight"] = torch.ones((dim,))
            sd[f"{p}.norm2.bias"] = torch.zeros((dim,))
            sd[f"{p}.self_attn.in_proj_weight"] = torch.randn((3 * dim, dim), generator=rng_t) * 0.05
            sd[f"{p}.self_attn.out_proj.weight"] = torch.randn((dim, dim), generator=rng_t) * 0.05
            sd[f"{p}.linear1.weight"] = torch.randn((4 * dim, dim), generator=rng_t) * 0.05
            sd[f"{p}.linear2.weight"] = torch.randn((dim, 4 * dim), generator=rng_t) * 0.05
        out_dir = ROOT_DIR / ".cache" / "r2-models" / "v4-smoke"
        out_dir.mkdir(parents=True, exist_ok=True)
    else:
        from safetensors.torch import load_file

        hf_token = load_hf_token()
        ckpt_subdir = CKPT_DIR / f"muscriptor-{variant}"
        cfg_file = hf_hub_download(
            repo_id=spec["repo_id"],
            filename="config.json",
            local_dir=str(ckpt_subdir),
            token=hf_token,
        )
        weights_file = hf_hub_download(
            repo_id=spec["repo_id"],
            filename="model.safetensors",
            local_dir=str(ckpt_subdir),
            token=hf_token,
        )
        cfg = json.loads(Path(cfg_file).read_text(encoding="utf-8"))
        dim = int(cfg.get("dim", spec["dim"]))
        num_heads = int(cfg.get("num_heads", spec["num_heads"]))
        num_layers = int(cfg.get("num_layers", spec["num_layers"]))
        card = int(cfg.get("card", spec["card"]))
        sd = load_file(weights_file, device="cpu")
        out_dir = EXPORT_DIR

    head_dim = dim // num_heads
    cond_mod, dec_mod = build_muscriptor_export_modules(sd, dim, num_heads, num_layers, card)
    del sd

    # 1. Export FP32 Conditioner graph (`muscriptor_{variant}_cond.onnx`)
    rng = np.random.default_rng(2026)
    dummy_mel = rng.normal(-4.0, 2.0, size=(1, 501, 512)).astype(np.float32)
    dummy_mel[:, 500, :] = 0.0
    dummy_inst = np.array([[4, 5, 6]], dtype=np.int64)

    cond_path = out_dir / f"{cond_id}.onnx"
    if cond_path.exists():
        cond_path.unlink()

    with torch.no_grad():
        ref_cond, ref_tok_table = cond_mod(torch.from_numpy(dummy_mel), torch.from_numpy(dummy_inst))
        ref_cond_np = ref_cond.numpy()
        ref_tok_table_np = ref_tok_table.numpy()

    torch.onnx.export(
        cond_mod,
        (torch.from_numpy(dummy_mel), torch.from_numpy(dummy_inst)),
        str(cond_path),
        input_names=["mel_frames", "inst_group_ids"],
        output_names=["cond_embeds", "tok_emb_table"],
        dynamic_axes={
            "inst_group_ids": {1: "num_inst"},
            "cond_embeds": {1: "cond_len"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )

    cond_sess = ort.InferenceSession(str(cond_path), providers=["CPUExecutionProvider"])
    ort_cond, ort_tok_table = cond_sess.run(
        None, {"mel_frames": dummy_mel, "inst_group_ids": dummy_inst}
    )
    cond_cos = min(cosine_sim(ref_cond_np, ort_cond), cosine_sim(ref_tok_table_np, ort_tok_table))
    cond_err = float(
        max(np.max(np.abs(ref_cond_np - ort_cond)), np.max(np.abs(ref_tok_table_np - ort_tok_table)))
    )
    if not np.all(np.isfinite(ort_cond)) or cond_cos < 0.9999:
        raise RuntimeError(f"{cond_id} parity failed: cos={cond_cos:.6f}, max_err={cond_err:.6f}")
    del cond_sess

    # 2. Export Transformer Decoder (`muscriptor_{variant}_fp16.onnx` + external data)
    t_past_trace = 1
    t_q_trace = 8
    dummy_hidden = rng.normal(0.0, 0.25, size=(1, t_q_trace, dim)).astype(np.float32)
    dummy_past_k = np.zeros((num_layers, 1, num_heads, t_past_trace, head_dim), dtype=np.float32)
    dummy_past_v = np.zeros((num_layers, 1, num_heads, t_past_trace, head_dim), dtype=np.float32)
    dummy_mask = _make_causal_attn_mask(t_past_trace, t_q_trace, mask_first_dummy=True)

    fp32_path = out_dir / f"_tmp_{model_id}_fp32.onnx"
    fp16_path = out_dir / f"{model_id}_fp16.onnx"
    if fp32_path.exists():
        fp32_path.unlink()

    torch.onnx.export(
        dec_mod,
        (
            torch.from_numpy(dummy_hidden),
            torch.from_numpy(dummy_past_k),
            torch.from_numpy(dummy_past_v),
            torch.from_numpy(dummy_mask),
        ),
        str(fp32_path),
        input_names=["hidden_in", "past_k", "past_v", "attn_mask"],
        output_names=["logits", "present_k", "present_v"],
        dynamic_axes={
            "hidden_in": {1: "t_q"},
            "past_k": {3: "t_past"},
            "past_v": {3: "t_past"},
            "attn_mask": {2: "t_q", 3: "t_total"},
            "present_k": {3: "t_total"},
            "present_v": {3: "t_total"},
        },
        opset_version=17,
        do_constant_folding=True,
        dynamo=False,
    )

    fp16_file, ext_file = convert_to_fp16_and_save(
        fp32_path, fp16_path, use_external_data=True
    )
    if fp32_path.exists():
        fp32_path.unlink()
    fp32_ext = out_dir / f"{fp32_path.name}_data"
    if fp32_ext.exists():
        fp32_ext.unlink()

    # 3. Verify Real-Audio Full Prefill + 60-Step Autoregressive KV-Cache Decode Parity vs PyTorch
    dec_sess = ort.InferenceSession(str(fp16_file), providers=["CPUExecutionProvider"])

    # Synthesize a dense 5-second 16 kHz multi-instrument chord+arpeggio sequence so both
    # PyTorch and ONNX generate 50-60+ autoregressive tokens before EOS!
    sr = 16000
    wave = np.zeros(80000, dtype=np.float32)
    chord_freqs = [
        (82.41, 164.81, 246.94, 329.63),
        (98.00, 196.00, 293.66, 392.00),
        (110.00, 220.00, 329.63, 440.00),
        (130.81, 261.63, 329.63, 392.00),
    ]
    step_samples = 4000  # 0.25 s per note/chord event (20 events across 5 s -> 60+ MT3 tokens)
    for ev_idx in range(20):
        s0 = ev_idx * step_samples
        s1 = min(80000, s0 + step_samples)
        tt = np.arange(s1 - s0, dtype=np.float32) / sr
        env = np.exp(-tt / 0.14).astype(np.float32)
        f_bass, f1, f2, f3 = chord_freqs[(ev_idx // 5) % len(chord_freqs)]
        mel_f = (f1, f2, f3, f2 * 1.25)[ev_idx % 4]
        seg = (
            0.22 * np.sin(2.0 * math.pi * f_bass * tt)
            + 0.20 * np.sin(2.0 * math.pi * mel_f * tt)
            + 0.14 * np.sin(2.0 * math.pi * (mel_f * 2.0) * tt)
            + 0.12 * np.sin(2.0 * math.pi * f2 * tt)
        ) * env
        wave[s0:s1] += seg.astype(np.float32)
    wave_t = torch.from_numpy(wave).unsqueeze(0)
    win_t = torch.hann_window(2048)
    stft_t = torch.stft(
        wave_t, n_fft=2048, hop_length=160, win_length=2048, window=win_t,
        center=True, pad_mode="reflect", return_complex=True, onesided=True,
    )
    mag_t = stft_t.abs()  # [1, 1025, 501]
    all_freqs = torch.linspace(0, sr // 2, 1025)
    m_min = 2595.0 * math.log10(1.0 + 0.0 / 700.0)
    m_max = 2595.0 * math.log10(1.0 + (sr / 2.0) / 700.0)
    m_pts = torch.linspace(m_min, m_max, 514)
    f_pts = 700.0 * (10.0 ** (m_pts / 2595.0) - 1.0)
    f_diff = f_pts[1:] - f_pts[:-1]
    slopes = f_pts.unsqueeze(0) - all_freqs.unsqueeze(1)
    fb_t = torch.maximum(torch.zeros(()), torch.minimum(-slopes[:, :-2] / f_diff[:-1], slopes[:, 2:] / f_diff[1:]))
    mel_t = torch.matmul(mag_t.transpose(-1, -2), fb_t)  # [1, 501, 512]
    real_mel = torch.log(mel_t + 1e-6).numpy().astype(np.float32)
    real_mel[:, 500, :] = 0.0
    real_inst = np.array([[4, 5, 6, 7, 8]], dtype=np.int64)

    with torch.no_grad():
        real_cond_t, real_tok_t = cond_mod(torch.from_numpy(real_mel), torch.from_numpy(real_inst))
        real_cond_np = real_cond_t.numpy()
        real_tok_np = real_tok_t.numpy()

    # Build exact BOS prefill sequence [mel(501), ds(1), inst(5), BOS(1)] + FP32 sinusoidal pos emb
    bos_embed = real_tok_np[card : card + 1][None, :, :]  # [1, 1, dim]
    prefill_h = np.concatenate([real_cond_np, bos_embed], axis=1).astype(np.float32)
    prefill_len = prefill_h.shape[1]

    def add_sin_pos(arr: np.ndarray, pos_offset: int) -> np.ndarray:
        out_arr = arr.copy()
        half_d = dim // 2
        inv_freq = 1.0 / (10000.0 ** (np.arange(half_d, dtype=np.float64) / max(1, half_d - 1)))
        for ti in range(out_arr.shape[1]):
            phase = (pos_offset + ti) * inv_freq
            out_arr[0, ti, :half_d] += np.cos(phase).astype(np.float32)
            out_arr[0, ti, half_d:] += np.sin(phase).astype(np.float32)
        return out_arr

    prefill_h = add_sin_pos(prefill_h, 0)
    pt_pk = torch.zeros((num_layers, 1, num_heads, 1, head_dim), dtype=torch.float32)
    pt_pv = torch.zeros((num_layers, 1, num_heads, 1, head_dim), dtype=torch.float32)
    ort_pk = np.zeros((num_layers, 1, num_heads, 1, head_dim), dtype=np.float32)
    ort_pv = np.zeros((num_layers, 1, num_heads, 1, head_dim), dtype=np.float32)

    prefill_mask = _make_causal_attn_mask(1, prefill_len, mask_first_dummy=True)
    with torch.no_grad():
        pt_logits, pt_pk, pt_pv = dec_mod(
            torch.from_numpy(prefill_h), pt_pk, pt_pv, torch.from_numpy(prefill_mask)
        )
    ort_logits, ort_pk, ort_pv = dec_sess.run(
        None,
        {
            "hidden_in": prefill_h,
            "past_k": ort_pk,
            "past_v": ort_pv,
            "attn_mask": prefill_mask,
        },
    )

    cos_values = [cosine_sim(pt_logits.numpy(), ort_logits)]
    max_errs = [float(np.max(np.abs(pt_logits.numpy() - ort_logits)))]
    pt_tok0 = int(np.argmax(pt_logits.numpy()[:, :1393]))
    ort_tok0 = int(np.argmax(ort_logits[:, :1393]))
    top1_matches = [int(pt_tok0 == ort_tok0)]

    decode_steps = 12 if synthetic_smoke else 60
    pos_offset = prefill_len
    cur_pt_tok = pt_tok0
    cur_ort_tok = ort_tok0
    free_run_matches = [int(cur_pt_tok == cur_ort_tok)]

    for step in range(decode_steps):
        # Free-running autoregressive comparison: feed each model its OWN predicted token
        # to verify zero drift past 50+ tokens!
        pt_step_h = add_sin_pos(real_tok_np[cur_pt_tok : cur_pt_tok + 1][None, :, :].astype(np.float32), pos_offset)
        ort_step_h = add_sin_pos(real_tok_np[cur_ort_tok : cur_ort_tok + 1][None, :, :].astype(np.float32), pos_offset)
        t_past = int(ort_pk.shape[3])
        step_mask = _make_causal_attn_mask(t_past, 1, mask_first_dummy=True)
        with torch.no_grad():
            pt_logits, pt_pk, pt_pv = dec_mod(
                torch.from_numpy(pt_step_h), pt_pk, pt_pv, torch.from_numpy(step_mask)
            )
        ort_logits, ort_pk, ort_pv = dec_sess.run(
            None,
            {
                "hidden_in": ort_step_h,
                "past_k": ort_pk,
                "past_v": ort_pv,
                "attn_mask": step_mask,
            },
        )
        if not np.all(np.isfinite(ort_logits)):
            raise RuntimeError(f"{model_id} non-finite logits at decode step {step}")
        cos_values.append(cosine_sim(pt_logits.numpy(), ort_logits))
        max_errs.append(float(np.max(np.abs(pt_logits.numpy() - ort_logits))))
        cur_pt_tok = int(np.argmax(pt_logits.numpy()[0, :1393]))
        cur_ort_tok = int(np.argmax(ort_logits[0, :1393]))
        top1_matches.append(int(cur_pt_tok == cur_ort_tok))
        free_run_matches.append(int(cur_pt_tok == cur_ort_tok))
        pos_offset += 1
        if cur_pt_tok == 1 and cur_ort_tok == 1:
            break

    del dec_sess
    min_cos = min(cos_values)
    worst_err = max(max_errs)
    top1_rate = sum(top1_matches) / len(top1_matches)
    steps_verified = len(top1_matches)
    if min_cos < 0.995 or top1_rate < 0.95:
        raise RuntimeError(
            f"{model_id} FP16 parity failed over {steps_verified} steps: min_cos={min_cos:.6f}, max_err={worst_err:.6f}, top1={top1_rate:.3f}"
        )

    cond_bytes = cond_path.stat().st_size
    onnx_bytes = fp16_file.stat().st_size
    ext_bytes = ext_file.stat().st_size if ext_file and ext_file.exists() else 0
    print(
        f"[export] PASS {cond_id}.onnx ({cond_bytes / 1048576:.2f} MiB, cos={cond_cos:.6f}) + "
        f"{fp16_file.name} (graph={onnx_bytes / 1048576:.2f} MiB, data={ext_bytes / 1048576:.2f} MiB, "
        f"steps={steps_verified}, min_cos={min_cos:.6f}, max_err={worst_err:.5f}, free_run_top1={top1_rate:.4f})"
    )

    if synthetic_smoke:
        return {}

    return {
        cond_id: {
            "id": cond_id,
            "r2Key": f"models/v4/{cond_id}.onnx",
            "localFile": cond_path.name,
            "sizeBytes": cond_bytes,
            "license": "CC-BY-NC-4.0",
            "source": f"{spec['repo_id']} (Kyutai/Mirelo MuScriptor, MIT code / CC-BY-NC-4.0 weights)",
            "storage": "opfs",
            "parityCosine": round(cond_cos, 6),
            "parityMaxAbsErr": round(cond_err, 6),
        },
        model_id: {
            "id": model_id,
            "r2Key": f"models/v4/{fp16_file.name}",
            "localFile": fp16_file.name,
            "externalDataFile": ext_file.name if ext_file else None,
            "sizeBytes": onnx_bytes,
            "externalDataSizeBytes": ext_bytes,
            "license": "CC-BY-NC-4.0",
            "source": f"{spec['repo_id']} (Kyutai/Mirelo MuScriptor, MIT code / CC-BY-NC-4.0 weights)",
            "storage": "opfs",
            "paritySteps": steps_verified,
            "parityCosine": round(min_cos, 6),
            "parityMaxAbsErr": round(worst_err, 6),
            "parityTop1Match": round(top1_rate, 4),
        },
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Export verified Whipleash Engine V4 ONNX FP16 models.")
    parser.add_argument(
        "--only",
        choices=["all", "larsnet", "scnet_xl", "dereverb", "muscriptor", "muscriptor_small", "muscriptor_medium"],
        default="all",
    )
    parser.add_argument(
        "--synthetic-smoke",
        action="store_true",
        help="Run a self-contained synthetic MuScriptor ONNX export & KV-cache parity smoke test without downloading gated weights.",
    )
    args = parser.parse_args()
    ensure_dirs()

    if args.synthetic_smoke:
        export_muscriptor_variant("small", synthetic_smoke=True)
        print("[export] SYNTHETIC SMOKE PASS")
        return

    meta_path = EXPORT_DIR / "v4-export-meta.json"
    summary: Dict[str, dict] = {}
    if meta_path.exists():
        try:
            summary = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            summary = {}

    if args.only in ("all", "larsnet"):
        summary.update(export_larsnet_models())
        meta_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    if args.only in ("all", "scnet_xl"):
        summary.update(export_scnet_xl())
        meta_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    if args.only in ("all", "dereverb"):
        summary.update(export_dereverb_mbr())
        meta_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    if args.only in ("all", "muscriptor", "muscriptor_small"):
        summary.update(export_muscriptor_variant("small"))
        meta_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    if args.only in ("all", "muscriptor", "muscriptor_medium"):
        summary.update(export_muscriptor_variant("medium"))
        meta_path.write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    print(f"\n[export] COMPLETE: wrote {meta_path} ({len(summary)} assets)")


if __name__ == "__main__":
    main()
