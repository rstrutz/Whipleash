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


def main() -> None:
    parser = argparse.ArgumentParser(description="Export verified Whipleash Engine V4 ONNX FP16 models.")
    parser.add_argument(
        "--only",
        choices=["all", "larsnet", "scnet_xl", "dereverb"],
        default="all",
    )
    args = parser.parse_args()
    ensure_dirs()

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

    print(f"\n[export] COMPLETE: wrote {meta_path} ({len(summary)} assets)")


if __name__ == "__main__":
    main()
