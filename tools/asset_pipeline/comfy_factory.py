#!/usr/bin/env python3
"""
SI-Stars Automated 2D -> 3D PBR Asset Factory client for ComfyUI 0.49+ (RTX 4090).

Pipeline:
  1. 2D Concept Generation: Qwen-Image-2512 FP8 (Apache 2.0) on neutral studio grey
  2. VRAM Handoff: POST /free to flush 2D weights to 64 GB host RAM cache
  3. 3D PBR Reconstruction: Comfy-Org/Pixal3D INT8 (MIT) + BiRefNet (MIT) + MoGe-2 (MIT)
     + Native ComfyUI DecimateMesh -> UnwrapMesh -> BakeTextureFromVoxel -> BakeNormalMap -> BakeAO -> SaveGLB
  4. WebGL/WebGPU Optimization + QA Gate: optimize_glb.mjs (gltf-transform + Meshopt + glTF-Validator 0 errors)
"""

import argparse
import json
import mimetypes
import os
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO_ROOT = ROOT.parent.parent
STYLES_PATH = ROOT / "race_styles.json"
OUT_2D = ROOT / "out_2d"
OUT_RAW_3D = ROOT / "out_raw_3d"
WEB_MODELS = REPO_ROOT / "web" / "public" / "models" / "ships"
OPTIMIZE_SCRIPT = ROOT / "optimize_glb.mjs"

CLASS_BUDGETS = {
    "bomber":     {"faces": 5000,  "tex": 512},
    "freight":    {"faces": 10000, "tex": 1024},
    "col":        {"faces": 12000, "tex": 1024},
    "cruiser":    {"faces": 14000, "tex": 1024},
    "battleship": {"faces": 35000, "tex": 1024},
    "starbase":   {"faces": 25000, "tex": 2048},
    "stargate":   {"faces": 20000, "tex": 1024},
}


def http_json(url: str, payload: dict | None = None, timeout: float = 30.0) -> dict:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {"Content-Type": "application/json"} if data is not None else {}
    req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data else "GET")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read()
            return json.loads(raw) if raw else {}
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", errors="replace")[:800]
        raise RuntimeError(f"HTTP {e.code} on {url}: {body}") from e


def upload_image(server: str, image_path: Path) -> str:
    boundary = f"----SIStarsBoundary{uuid.uuid4().hex}"
    mime = mimetypes.guess_type(str(image_path))[0] or "image/png"
    img_bytes = image_path.read_bytes()
    parts = [
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="image"; filename="{image_path.name}"\r\n'
        f"Content-Type: {mime}\r\n\r\n".encode("utf-8"),
        img_bytes,
        f"\r\n--{boundary}\r\n"
        f'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n'
        f"--{boundary}--\r\n".encode("utf-8"),
    ]
    body = b"".join(parts)
    req = urllib.request.Request(
        f"{server}/upload/image",
        data=body,
        headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        res = json.loads(resp.read())
    return res["name"]


def free_vram(server: str) -> None:
    try:
        http_json(f"{server}/free", {"unload_models": True, "free_memory": True}, timeout=30)
        time.sleep(1.5)
    except Exception as e:
        print(f"  [warn] /free failed: {e}", flush=True)


def queue_and_wait(server: str, graph: dict, label: str, timeout_s: int = 900) -> dict:
    client_id = uuid.uuid4().hex
    t0 = time.time()
    resp = http_json(f"{server}/prompt", {"prompt": graph, "client_id": client_id}, timeout=60)
    prompt_id = resp["prompt_id"]
    print(f"  [{label}] queued prompt_id={prompt_id}", flush=True)

    last_log = 0.0
    while True:
        elapsed = time.time() - t0
        if elapsed > timeout_s:
            raise TimeoutError(f"[{label}] timed out after {timeout_s}s")
        hist = http_json(f"{server}/history/{prompt_id}", timeout=15)
        if prompt_id in hist:
            entry = hist[prompt_id]
            status = entry.get("status", {})
            if status.get("status_str") == "error":
                raise RuntimeError(f"[{label}] ComfyUI error: {json.dumps(status, indent=2)[:1200]}")
            if status.get("completed"):
                print(f"  [{label}] completed in {elapsed:.1f}s", flush=True)
                return entry.get("outputs", {})
        if elapsed - last_log >= 15.0:
            print(f"  [{label}] running... {elapsed:.0f}s", flush=True)
            last_log = elapsed
        time.sleep(2.0)


def download_comfy_file(server: str, filename: str, subfolder: str, ftype: str, dst: Path) -> Path:
    qs = urllib.parse.urlencode({"filename": filename, "subfolder": subfolder, "type": ftype})
    url = f"{server}/view?{qs}"
    dst.parent.mkdir(parents=True, exist_ok=True)
    with urllib.request.urlopen(url, timeout=120) as resp:
        dst.write_bytes(resp.read())
    return dst


def build_qwen2512_graph(prompt: str, negative: str, seed: int, width: int = 1024, height: int = 1024, steps: int = 24) -> dict:
    return {
        "1": {
            "class_type": "UNETLoader",
            "inputs": {
                "unet_name": "qwen_image_2512_fp8_e4m3fn.safetensors",
                "weight_dtype": "default",
            },
        },
        "2": {
            "class_type": "CLIPLoader",
            "inputs": {
                "clip_name": "qwen_2.5_vl_7b_fp8_scaled.safetensors",
                "type": "qwen_image",
                "device": "default",
            },
        },
        "3": {
            "class_type": "VAELoader",
            "inputs": {"vae_name": "qwen_image_vae.safetensors"},
        },
        "4": {
            "class_type": "ModelSamplingAuraFlow",
            "inputs": {"model": ["1", 0], "shift": 3.1},
        },
        "5": {
            "class_type": "CLIPTextEncode",
            "inputs": {"clip": ["2", 0], "text": prompt},
        },
        "6": {
            "class_type": "CLIPTextEncode",
            "inputs": {"clip": ["2", 0], "text": negative},
        },
        "7": {
            "class_type": "EmptySD3LatentImage",
            "inputs": {"width": width, "height": height, "batch_size": 1},
        },
        "8": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["4", 0],
                "positive": ["5", 0],
                "negative": ["6", 0],
                "latent_image": ["7", 0],
                "seed": seed,
                "steps": steps,
                "cfg": 4.0,
                "sampler_name": "euler",
                "scheduler": "simple",
                "denoise": 1.0,
            },
        },
        "9": {
            "class_type": "VAEDecode",
            "inputs": {"samples": ["8", 0], "vae": ["3", 0]},
        },
        "10": {
            "class_type": "SaveImage",
            "inputs": {"images": ["9", 0], "filename_prefix": "sistars_2d"},
        },
    }


def build_pixal3d_graph(
    uploaded_image_name: str,
    seed: int,
    target_faces: int = 20000,
    tex_size: int = 1024,
    upsample_res: int = 1024,
    prefix: str = "sistars_3d",
) -> dict:
    return {
        "10": {
            "class_type": "LoadImage",
            "inputs": {"image": uploaded_image_name},
        },
        "11": {
            "class_type": "LoadBackgroundRemovalModel",
            "inputs": {"bg_removal_name": "birefnet.safetensors"},
        },
        "12": {
            "class_type": "RemoveBackground",
            "inputs": {"bg_removal_model": ["11", 0], "image": ["10", 0], "resolution": 1024},
        },
        "13": {
            "class_type": "ImageCropToMask",
            "inputs": {
                "images": ["10", 0],
                "masks": ["12", 0],
                "width": 1024,
                "height": 1024,
                "pad_factor": 1.1,
                "grow_mask": 0,
                "background": "#000000",
            },
        },
        "14": {
            "class_type": "LoadMoGeModel",
            "inputs": {"model_name": "moge_2_vitl_normal_fp16.safetensors"},
        },
        "15": {
            "class_type": "MoGeInference",
            "inputs": {
                "moge_model": ["14", 0],
                "image": ["13", 0],
                "resolution_level": 9,
                "fov_x_degrees": 0.0,
                "batch_size": 4,
                "force_projection": True,
                "apply_mask": True,
                "refine_steps": 0,
            },
        },
        "16": {
            "class_type": "MoGeGeometryToFOV",
            "inputs": {
                "moge_geometry": ["15", 0],
                "axis": "horizontal",
                "unit": "degrees",
            },
        },
        "20": {
            "class_type": "CLIPVisionLoader",
            "inputs": {"clip_name": "dino_v3_L_naf_fp32.safetensors"},
        },
        "21": {
            "class_type": "UNETLoader",
            "inputs": {
                "unet_name": "pixal3d_int8_convrot.safetensors",
                "weight_dtype": "default",
            },
        },
        "22": {
            "class_type": "VAELoader",
            "inputs": {"vae_name": "trellis_2_shape_vae_bf16.safetensors"},
        },
        "23": {
            "class_type": "VAELoader",
            "inputs": {"vae_name": "trellis_2_texture_vae_bf16.safetensors"},
        },
        "24": {
            "class_type": "Pixal3DConditioning",
            "inputs": {
                "clip_vision_model": ["20", 0],
                "image": ["13", 0],
                "camera_angle_x": ["16", 0],
            },
        },
        # Stage 1: Structure (32^3)
        "30": {
            "class_type": "CFGOverride",
            "inputs": {"model": ["21", 0], "cfg": 1.0, "start_percent": 0.667, "end_percent": 1.0},
        },
        "31": {
            "class_type": "RescaleCFG",
            "inputs": {"model": ["30", 0], "multiplier": 0.7},
        },
        "32": {
            "class_type": "ModelSamplingSD3",
            "inputs": {"model": ["31", 0], "shift": 5.0},
        },
        "33": {
            "class_type": "EmptyTrellis2LatentStructure",
            "inputs": {"batch_size": 1},
        },
        "34": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["32", 0],
                "positive": ["24", 0],
                "negative": ["24", 1],
                "latent_image": ["33", 0],
                "seed": seed,
                "steps": 12,
                "cfg": 7.5,
                "sampler_name": "euler",
                "scheduler": "normal",
                "denoise": 1.0,
            },
        },
        "35": {
            "class_type": "VaeDecodeStructureTrellis2",
            "inputs": {"samples": ["34", 0], "vae": ["22", 0], "resolution": "32"},
        },
        # Stage 2: Shape 512
        "40": {
            "class_type": "CFGOverride",
            "inputs": {"model": ["21", 0], "cfg": 1.0, "start_percent": 0.769, "end_percent": 1.0},
        },
        "41": {
            "class_type": "RescaleCFG",
            "inputs": {"model": ["40", 0], "multiplier": 0.5},
        },
        "42": {
            "class_type": "Trellis2ShapeStage",
            "inputs": {
                "positive": ["24", 0],
                "negative": ["24", 1],
                "voxel": ["35", 0],
            },
        },
        "43": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["41", 0],
                "positive": ["42", 0],
                "negative": ["42", 1],
                "latent_image": ["42", 2],
                "seed": seed + 1,
                "steps": 16,
                "cfg": 7.5,
                "sampler_name": "euler",
                "scheduler": "normal",
                "denoise": 1.0,
            },
        },
        # Stage 3: Shape Upsample (1024)
        "50": {
            "class_type": "Trellis2UpsampleStage",
            "inputs": {
                "positive": ["42", 0],
                "negative": ["42", 1],
                "shape_latent": ["43", 0],
                "vae": ["22", 0],
                "target_resolution": upsample_res,
            },
        },
        "51": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["41", 0],
                "positive": ["50", 0],
                "negative": ["50", 1],
                "latent_image": ["50", 2],
                "seed": seed + 2,
                "steps": 12,
                "cfg": 7.5,
                "sampler_name": "euler",
                "scheduler": "simple",
                "denoise": 1.0,
            },
        },
        "52": {
            "class_type": "VaeDecodeShapeTrellis",
            "inputs": {"samples": ["51", 0], "vae": ["22", 0]},
        },
        # Stage 4: Texture PBR Voxel
        "60": {
            "class_type": "Trellis2TextureStage",
            "inputs": {
                "positive": ["50", 0],
                "negative": ["50", 1],
                "shape_latent": ["51", 0],
            },
        },
        "61": {
            "class_type": "KSampler",
            "inputs": {
                "model": ["21", 0],
                "positive": ["60", 0],
                "negative": ["60", 1],
                "latent_image": ["60", 2],
                "seed": seed + 3,
                "steps": 12,
                "cfg": 1.0,
                "sampler_name": "euler",
                "scheduler": "normal",
                "denoise": 1.0,
            },
        },
        "62": {
            "class_type": "VaeDecodeTextureTrellis",
            "inputs": {
                "samples": ["61", 0],
                "vae": ["23", 0],
                "shape_subdivides": ["52", 1],
            },
        },
        # Stage 5: Remesh (clean manifold surface from O-Voxel) -> Decimate -> UV -> Bake PBR + Normal + AO -> SaveGLB
        "69": {
            "class_type": "RemeshMesh",
            "inputs": {
                "mesh": ["52", 0],
                "resolution": 512,
                "sign_mode": "udf",
                "sign_mode.qef": False,
                "sign_mode.drop_inverted_components": False,
                "sign_mode.drop_enclosed_components": False,
                "band": 1.0,
                "project_back": 0.0,
                "fix_poles": True,
                "smooth_iters": 2,
                "drop_small_components": 0.01,
                "precluster_max_verts": 20000000,
            },
        },
        "70": {
            "class_type": "DecimateMesh",
            "inputs": {
                "mesh": ["69", 0],
                "target_face_count": target_faces,
                "placement_mode": "midpoint",
            },
        },
        "71": {
            "class_type": "MeshSmoothNormals",
            "inputs": {"mesh": ["70", 0], "crease_angle": 45.0},
        },
        "72": {
            "class_type": "UnwrapMesh",
            "inputs": {
                "mesh": ["71", 0],
                "segmenter": "pec",
                "resolution": tex_size,
                "padding": 2,
                "weld_distance": 0.0002,
            },
        },
        "73": {
            "class_type": "BakeTextureFromVoxel",
            "inputs": {
                "mesh": ["72", 0],
                "voxel_colors": ["62", 0],
                "reference_mesh": ["52", 0],
                "texture_size": tex_size,
            },
        },
        "74": {
            "class_type": "BakeNormalMapFromMesh",
            "inputs": {
                "low_poly": ["72", 0],
                "high_poly": ["69", 0],
                "resolution": tex_size,
                "cage_distance": 0.05,
                "ignore_backfaces": True,
            },
        },
        "75": {
            "class_type": "BakeAmbientOcclusion",
            "inputs": {
                "low_poly": ["72", 0],
                "high_poly": ["69", 0],
                "resolution": min(tex_size, 1024),
                "samples": 64,
                "max_distance": 0.71,
                "strength": 1.0,
                "bias": 0.01,
            },
        },
        "76": {
            "class_type": "ApplyTextureToMesh",
            "inputs": {
                "mesh": ["72", 0],
                "base_color": ["73", 0],
                "metallic": ["73", 1],
                "roughness": ["73", 2],
                "occlusion": ["75", 0],
                "normal_map": ["74", 0],
            },
        },
        "77": {
            "class_type": "SaveGLB",
            "inputs": {
                "mesh": ["76", 0],
                "filename_prefix": prefix,
            },
        },
        "78": {
            "class_type": "RenderMesh",
            "inputs": {
                "mesh": ["76", 0],
                "mode": "texture",
                "width": 1024,
                "height": 1024,
                "background": "#111622",
            },
        },
        "79": {
            "class_type": "SaveImage",
            "inputs": {
                "images": ["78", 0],
                "filename_prefix": f"{prefix}_qa",
            },
        },
    }


def run_2d(server: str, race: str, asset: str, prompt: str, negative: str, seed: int) -> Path:
    print(f"\n[2D Qwen-Image-2512] {race}/{asset} (seed={seed})", flush=True)
    graph = build_qwen2512_graph(prompt, negative, seed)
    outputs = queue_and_wait(server, graph, f"2D:{race}/{asset}", timeout_s=600)
    imgs = outputs.get("10", {}).get("images", [])
    if not imgs:
        raise RuntimeError(f"No 2D image output returned: {outputs}")
    finfo = imgs[0]
    dst = OUT_2D / race / f"{asset}_qwen2512.png"
    download_comfy_file(server, finfo["filename"], finfo.get("subfolder", ""), finfo.get("type", "output"), dst)
    print(f"  [2D] saved -> {dst} ({dst.stat().st_size / 1e6:.2f} MB)", flush=True)
    return dst


def run_3d(server: str, race: str, asset: str, image_path: Path, seed: int) -> Path:
    budget = CLASS_BUDGETS.get(asset, {"faces": 15000, "tex": 1024})
    print(
        f"\n[3D Pixal3D] {race}/{asset} from {image_path.name} "
        f"(faces={budget['faces']}, tex={budget['tex']}px)",
        flush=True,
    )
    uploaded = upload_image(server, image_path)
    graph = build_pixal3d_graph(
        uploaded,
        seed=seed,
        target_faces=budget["faces"],
        tex_size=budget["tex"],
        upsample_res=1024,
        prefix=f"sistars_{race}_{asset}",
    )
    outputs = queue_and_wait(server, graph, f"3D:{race}/{asset}", timeout_s=900)
    out77 = outputs.get("77", {})
    # SaveGLB may output under '3d', 'glbs', 'meshes', or 'files'
    finfo = None
    for key in ("3d", "glbs", "meshes", "files", "result"):
        if key in out77 and out77[key]:
            finfo = out77[key][0]
            break
    if not finfo:
        raise RuntimeError(f"Could not find GLB output in SaveGLB node 77: {json.dumps(out77)[:500]}")

    raw_glb = OUT_RAW_3D / race / f"{asset}_raw.glb"
    download_comfy_file(server, finfo["filename"], finfo.get("subfolder", ""), finfo.get("type", "output"), raw_glb)
    print(f"  [3D] raw GLB saved -> {raw_glb} ({raw_glb.stat().st_size / 1e6:.2f} MB)", flush=True)

    qa_imgs = outputs.get("79", {}).get("images", [])
    if qa_imgs:
        qa_info = qa_imgs[0]
        qa_png = OUT_RAW_3D / race / f"{asset}_3d_qa.png"
        download_comfy_file(server, qa_info["filename"], qa_info.get("subfolder", ""), qa_info.get("type", "output"), qa_png)
        print(f"  [3D QA] render saved -> {qa_png}", flush=True)

    final_glb = WEB_MODELS / race / f"{asset}.glb"
    subprocess.run(
        ["node", str(OPTIMIZE_SCRIPT), str(raw_glb), str(final_glb), str(budget["tex"])],
        check=True,
    )
    return final_glb


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--server", default="http://192.168.101.16:8188")
    ap.add_argument("--race", default="humanoids")
    ap.add_argument("--asset", default="battleship")
    ap.add_argument("--stage", choices=["2d", "3d", "all"], default="all")
    ap.add_argument("--input-image", type=Path, default=None)
    ap.add_argument("--seed", type=int, default=4201)
    args = ap.parse_args()

    styles = json.loads(STYLES_PATH.read_text())
    race_cfg = styles["races"][args.race]
    asset_cfg = styles["classes"][args.asset]

    prompt = (
        f"{styles['global_prefix']}. "
        f"{asset_cfg['prompt']}. "
        f"{race_cfg['style_prompt']}. "
        f"Engines powered off, dark unlit thruster nozzles, compact integrated weapons, no protruding oversized gun barrels."
    )
    negative = styles.get("global_negative", "blurry, cartoon, toy, flames, text, watermark")

    img_path = args.input_image
    if args.stage in ("2d", "all"):
        img_path = run_2d(args.server, args.race, args.asset, prompt, negative, args.seed)
        if args.stage == "all":
            print("\n[VRAM Handoff] Unloading 2D model before 3D stage...", flush=True)
            free_vram(args.server)

    if args.stage in ("3d", "all"):
        if not img_path or not img_path.exists():
            img_path = OUT_2D / args.race / f"{args.asset}_qwen2512.png"
        if not img_path.exists():
            img_path = OUT_2D / args.race / f"{args.asset}.png"
        final_glb = run_3d(args.server, args.race, args.asset, img_path, args.seed)
        print(f"\nDONE: {final_glb}")


if __name__ == "__main__":
    main()
