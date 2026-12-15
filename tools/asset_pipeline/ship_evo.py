#!/usr/bin/env python3
"""
SI-Stars Evolutionary Hard-SF Ship Generator (Blender bpy 4.5 LTS).

Builds strictly symmetrical, watertight, beveled hard sci-fi capital ships from
a compact JSON genome (~35 continuous/discrete genes) with baked procedural
PBR hull paneling (BaseColor, Normal, Roughness, Metallic, Emissive), renders
a 3x2 contact sheet of mutated variants in Cycles (OptiX on RTX 4090), and
exports game-ready .glb files.
"""

import argparse
import json
import math
import os
import random
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix, Vector


# ---------------------------------------------------------------------------
# Genome definition & mutation
# ---------------------------------------------------------------------------

BASE_GENOME = {
    "hull_len": 12.0,          # total ship length along +Y (bow = +Y, stern = -Y)
    "hull_width": 3.4,         # max beam width (X)
    "hull_height": 1.45,       # main hull depth (Z)
    "bow_ratio": 0.42,         # fraction of length that tapers toward the bow
    "bow_tip_w": 0.22,         # bow tip width fraction of hull_width
    "stern_taper": 0.82,       # stern width fraction of hull_width
    "chine_height": 0.48,      # vertical position of armored side chine (0..1)
    "glacis_steps": 2,         # layered upper deck armor tiers (1..3)
    "spinal_trench": 0.85,     # prominence of forward recessed railgun trench
    "turret_count": 3,         # dorsal superfiring main turrets (2..4)
    "barrels_per_turret": 3,   # 2 or 3 barrels per main turret
    "barrel_len": 1.35,        # main gun barrel length
    "pd_turret_pairs": 3,      # lateral point-defense twin turrets per side (1..4)
    "bridge_pos": -0.22,       # normalized Y position (-0.40 .. -0.05)
    "bridge_tiers": 3,         # superstructure stepped tiers (2..4)
    "bridge_height": 1.55,     # height of armored citadel above deck
    "bridge_width": 0.40,      # fraction of hull_width
    "mast_height": 0.95,       # sensor mast height above bridge
    "wing_span": 1.45,         # lateral radiator wing extension beyond hull
    "wing_chord": 2.4,         # fore-aft chord of radiator wings
    "wing_sweep": 0.55,        # backward sweep of radiator wings
    "wing_dihedral": -6.0,     # degrees (-18 .. +15)
    "wing_pos": -0.28,         # normalized Y position of wings
    "wing_ribs": 12,           # cooling louver ribs per wing (8..18)
    "kapton_panels": 5,        # gold Kapton thermal foil panels per flank (3..7)
    "tank_pairs": 2,           # lateral armored propellant tanks per side (1..3)
    "tank_radius": 0.24,       # propellant tank radius
    "engine_layout": 0,        # 0=2x2 quad, 1=2x3 hex, 2=1x4 wide, 3=3+2 heavy
    "engine_radius": 0.36,     # fusion bell exit radius
    "engine_len": 1.15,        # fusion nozzle assembly length
    "ventral_keel": 0.45,      # ventral armored keel depth
    "hangar_len": 1.85,        # recessed flank hangar bay length
    "hull_hue": 0.58,          # steel-blue/slate tint (0.50..0.66)
    "hull_darkness": 0.27,     # base titanium luminance (0.20..0.34)
    "gold_accent": 1.0,        # intensity of gold Kapton foil (0.4..1.0)
    "emissive_hue": 0.54,      # cyan=0.54, amber=0.10, emerald=0.38
}

GENE_BOUNDS = {
    "hull_len": (9.5, 15.0),
    "hull_width": (2.5, 4.6),
    "hull_height": (1.1, 2.0),
    "bow_ratio": (0.28, 0.55),
    "bow_tip_w": (0.12, 0.36),
    "stern_taper": (0.68, 0.96),
    "chine_height": (0.35, 0.65),
    "glacis_steps": (1, 3),
    "spinal_trench": (0.5, 1.0),
    "turret_count": (2, 4),
    "barrels_per_turret": (2, 3),
    "barrel_len": (1.0, 1.75),
    "pd_turret_pairs": (1, 4),
    "bridge_pos": (-0.38, -0.08),
    "bridge_tiers": (2, 4),
    "bridge_height": (1.05, 2.05),
    "bridge_width": (0.30, 0.52),
    "mast_height": (0.55, 1.35),
    "wing_span": (0.85, 2.25),
    "wing_chord": (1.7, 3.2),
    "wing_sweep": (0.20, 0.90),
    "wing_dihedral": (-16.0, 14.0),
    "wing_pos": (-0.36, -0.14),
    "wing_ribs": (8, 16),
    "kapton_panels": (3, 7),
    "tank_pairs": (1, 3),
    "tank_radius": (0.18, 0.34),
    "engine_layout": (0, 3),
    "engine_radius": (0.28, 0.46),
    "engine_len": (0.85, 1.45),
    "ventral_keel": (0.20, 0.75),
    "hangar_len": (1.3, 2.4),
    "hull_hue": (0.53, 0.63),
    "hull_darkness": (0.20, 0.34),
    "gold_accent": (0.55, 1.0),
    "emissive_hue": (0.50, 0.58),
}

INT_GENES = {
    "glacis_steps", "turret_count", "barrels_per_turret", "pd_turret_pairs",
    "bridge_tiers", "wing_ribs", "kapton_panels", "tank_pairs", "engine_layout",
}


def mutate_genome(parent: dict, seed: int, rate: float = 0.65, sigma: float = 0.24) -> dict:
    rng = random.Random(seed)
    child = dict(parent)
    for k, (lo, hi) in GENE_BOUNDS.items():
        if rng.random() > rate:
            continue
        if k in INT_GENES:
            child[k] = rng.randint(int(lo), int(hi))
        else:
            span = hi - lo
            val = float(child[k]) + rng.gauss(0.0, span * sigma)
            child[k] = round(max(lo, min(hi, val)), 4)
    return child


# ---------------------------------------------------------------------------
# Procedural PBR texture generator (baked into packed Blender images -> GLB!)
# ---------------------------------------------------------------------------

def hsv_to_rgb(h: float, s: float, v: float):
    i = int(h * 6.0)
    f = h * 6.0 - i
    p = v * (1.0 - s)
    q = v * (1.0 - f * s)
    t = v * (1.0 - (1.0 - f) * s)
    i %= 6
    if i == 0: return (v, t, p)
    if i == 1: return (q, v, p)
    if i == 2: return (p, v, t)
    if i == 3: return (p, q, v)
    if i == 4: return (t, p, v)
    return (v, p, q)


def build_hull_panel_textures(tex_dir: Path, darkness: float, hue: float, seed: int = 101):
    """Generates tileable 1024x1024 Hard-SF naval armor panel BaseColor, Normal, and Roughness PNGs."""
    import numpy as np
    from PIL import Image

    tex_dir.mkdir(parents=True, exist_ok=True)
    N = 1024
    rng = np.random.default_rng(seed)

    # Create hierarchical rectangular armor plates (tileable grid)
    base_rgb = np.array(hsv_to_rgb(hue, 0.16, darkness), dtype=np.float32)
    albedo = np.ones((N, N, 3), dtype=np.float32) * base_rgb[None, None, :]
    height = np.full((N, N), 0.72, dtype=np.float32)
    rough = np.full((N, N), 0.42, dtype=np.float32)

    # Fine brushed titanium grain
    grain_x = rng.normal(0.0, 0.012, (N, 64)).astype(np.float32)
    grain_x = np.repeat(grain_x, N // 64, axis=1)
    grain_fine = rng.normal(0.0, 0.014, (N, N)).astype(np.float32)
    albedo += (grain_x * 0.6 + grain_fine * 0.5)[:, :, None]
    rough += grain_fine * 0.8

    # Major naval armor plates (8x4 staggered grid)
    rows, cols = 8, 4
    rh, cw = N // rows, N // cols
    for r in range(rows):
        x_off = (cw // 2) if (r % 2 == 1) else 0
        for c in range(cols):
            tone = rng.uniform(-0.032, 0.036)
            r_var = rng.uniform(-0.09, 0.11)
            y0, y1 = r * rh, (r + 1) * rh
            x0 = (c * cw + x_off) % N
            x1 = x0 + cw
            xs = np.arange(x0, x1) % N
            albedo[y0:y1, xs] += tone
            rough[y0:y1, xs] += r_var

            # Recessed panel seam grooves (2-3 px)
            height[y0:y0 + 3, xs] = 0.18
            albedo[y0:y0 + 3, xs] *= 0.58
            rough[y0:y0 + 3, xs] = 0.78

            s_xs = np.arange(x0, x0 + 3) % N
            height[y0:y1, s_xs] = 0.18
            albedo[y0:y1, s_xs] *= 0.58
            rough[y0:y1, s_xs] = 0.78

            # Sub-panel hatch / inspection plate inside ~45% of plates
            if rng.random() < 0.45:
                py0 = y0 + rng.integers(14, rh // 2)
                py1 = min(y1 - 12, py0 + rng.integers(22, rh // 2))
                px_off = rng.integers(18, cw // 2)
                pw = rng.integers(36, cw // 2)
                if py1 > py0 + 10:
                    pxs = (x0 + np.arange(px_off, min(cw - 12, px_off + pw))) % N
                    if len(pxs) > 10:
                        albedo[py0:py1, pxs] += rng.uniform(-0.025, 0.025)
                        height[py0:py1, pxs] += 0.08
                        height[py0:py0 + 2, pxs] = 0.22
                        height[py1 - 2:py1, pxs] = 0.22
                        height[py0:py1, pxs[:2]] = 0.22
                        height[py0:py1, pxs[-2:]] = 0.22

            # Occasional small glowing sensor/deck viewport strip on 12% of plates
            if rng.random() < 0.10:
                wy = y0 + rh // 2
                wxs = (x0 + np.arange(cw // 3, cw // 3 + 24)) % N
                height[wy - 2:wy + 2, wxs] = 0.12
                albedo[wy - 2:wy + 2, wxs] = np.array([0.06, 0.08, 0.10], dtype=np.float32)

    # Rivet / fastener micro-dots along seams
    for r in range(rows):
        y = (r * rh + 8) % N
        for x in range(12, N, 32):
            height[y:y + 2, x:x + 2] = 0.42
            albedo[y:y + 2, x:x + 2] *= 0.80

    # Compute OpenGL tangent-space Normal map from heightfield (Sobel-like)
    gx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) * 3.8
    gy = (np.roll(height, -1, axis=0) - np.roll(height, 1, axis=0)) * 3.8
    nz = np.ones_like(height)
    norm_len = np.sqrt(gx * gx + gy * gy + nz * nz)
    nx = (-gx / norm_len) * 0.5 + 0.5
    ny = (gy / norm_len) * 0.5 + 0.5
    nz = (nz / norm_len) * 0.5 + 0.5
    normal_img = np.stack([nx, ny, nz], axis=-1)

    albedo_path = tex_dir / "hull_albedo.png"
    normal_path = tex_dir / "hull_normal.png"
    rough_path = tex_dir / "hull_rough.png"

    Image.fromarray((np.clip(albedo, 0, 1) * 255).astype(np.uint8)).save(albedo_path)
    Image.fromarray((np.clip(normal_img, 0, 1) * 255).astype(np.uint8)).save(normal_path)
    Image.fromarray((np.clip(rough, 0.18, 0.88) * 255).astype(np.uint8)).save(rough_path)

    # Gold Kapton quilted thermal foil normal map (512x512)
    M = 512
    yy, xx = np.mgrid[0:M, 0:M].astype(np.float32)
    u = (xx + yy) * (2.0 * math.pi / 48.0)
    v = (xx - yy) * (2.0 * math.pi / 48.0)
    crinkle = (
        0.35 * np.abs(np.sin(u)) * np.abs(np.sin(v))
        + 0.12 * np.sin(xx * 0.31 + np.cos(yy * 0.27) * 2.0)
        + rng.normal(0.0, 0.04, (M, M)).astype(np.float32)
    )
    kgx = (np.roll(crinkle, -1, axis=1) - np.roll(crinkle, 1, axis=1)) * 2.8
    kgy = (np.roll(crinkle, -1, axis=0) - np.roll(crinkle, 1, axis=0)) * 2.8
    knz = np.ones_like(crinkle)
    klen = np.sqrt(kgx * kgx + kgy * kgy + knz * knz)
    knorm = np.stack([(-kgx / klen) * 0.5 + 0.5, (kgy / klen) * 0.5 + 0.5, (knz / klen) * 0.5 + 0.5], axis=-1)
    kapton_norm_path = tex_dir / "kapton_normal.png"
    Image.fromarray((np.clip(knorm, 0, 1) * 255).astype(np.uint8)).save(kapton_norm_path)

    return albedo_path, normal_path, rough_path, kapton_norm_path


def make_materials(tex_paths, g: dict):
    albedo_p, normal_p, rough_p, kapton_norm_p = tex_paths

    def load_img(path: Path, colorspace: str):
        img = bpy.data.images.load(str(path), check_existing=True)
        img.colorspace_settings.name = colorspace
        img.pack()
        return img

    img_alb = load_img(albedo_p, "sRGB")
    img_nrm = load_img(normal_p, "Non-Color")
    img_rgh = load_img(rough_p, "Non-Color")
    img_knrm = load_img(kapton_norm_p, "Non-Color")

    def pbr_textured(name, tint_mul, metallic, rough_scale, nrm_strength, img_n=img_nrm, uv_scale=0.35):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        nt = mat.node_tree
        nt.nodes.clear()
        out = nt.nodes.new("ShaderNodeOutputMaterial")
        bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
        nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

        tc = nt.nodes.new("ShaderNodeTexCoord")
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (uv_scale, uv_scale, uv_scale)
        nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

        if tint_mul is None:
            tex_a = nt.nodes.new("ShaderNodeTexImage")
            tex_a.image = img_alb
            nt.links.new(mp.outputs["Vector"], tex_a.inputs["Vector"])
            nt.links.new(tex_a.outputs["Color"], bsdf.inputs["Base Color"])
        else:
            tex_a = nt.nodes.new("ShaderNodeTexImage")
            tex_a.image = img_alb
            nt.links.new(mp.outputs["Vector"], tex_a.inputs["Vector"])
            mix = nt.nodes.new("ShaderNodeMix")
            mix.data_type = "RGBA"
            mix.blend_type = "MULTIPLY"
            mix.inputs["Factor"].default_value = 1.0
            mix.inputs[7].default_value = (*tint_mul, 1.0)
            nt.links.new(tex_a.outputs["Color"], mix.inputs[6])
            nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])

        tex_r = nt.nodes.new("ShaderNodeTexImage")
        tex_r.image = img_rgh
        nt.links.new(mp.outputs["Vector"], tex_r.inputs["Vector"])
        rmul = nt.nodes.new("ShaderNodeMath")
        rmul.operation = "MULTIPLY"
        rmul.inputs[1].default_value = rough_scale
        nt.links.new(tex_r.outputs["Color"], rmul.inputs[0])
        nt.links.new(rmul.outputs["Value"], bsdf.inputs["Roughness"])

        tex_n = nt.nodes.new("ShaderNodeTexImage")
        tex_n.image = img_n
        nt.links.new(mp.outputs["Vector"], tex_n.inputs["Vector"])
        nmap = nt.nodes.new("ShaderNodeNormalMap")
        nmap.inputs["Strength"].default_value = nrm_strength
        nt.links.new(tex_n.outputs["Color"], nmap.inputs["Color"])
        nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

        bsdf.inputs["Metallic"].default_value = metallic
        return mat

    mats = {}
    mats["hull"] = pbr_textured("TitaniumHull", None, 0.84, 0.88, 0.85, uv_scale=0.45)
    mats["armor_dark"] = pbr_textured("DarkArmor", (0.62, 0.65, 0.70), 0.78, 0.96, 0.95, uv_scale=0.55)
    mats["armor_light"] = pbr_textured("CeramicSlate", (1.35, 1.38, 1.42), 0.42, 0.98, 0.70, uv_scale=0.50)
    mats["gunmetal"] = pbr_textured("Gunmetal", (0.42, 0.44, 0.48), 0.92, 0.72, 0.55, uv_scale=0.80)

    # Gold Kapton thermal foil
    mk = bpy.data.materials.new("KaptonGold")
    mk.use_nodes = True
    nt = mk.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    ga = g["gold_accent"]
    bsdf.inputs["Base Color"].default_value = (0.82 * ga, 0.58 * ga, 0.14 * ga, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.96
    bsdf.inputs["Roughness"].default_value = 0.23
    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.4, 1.4, 1.4)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])
    tn = nt.nodes.new("ShaderNodeTexImage")
    tn.image = img_knrm
    nt.links.new(mp.outputs["Vector"], tn.inputs["Vector"])
    nm = nt.nodes.new("ShaderNodeNormalMap")
    nm.inputs["Strength"].default_value = 0.65
    nt.links.new(tn.outputs["Color"], nm.inputs["Color"])
    nt.links.new(nm.outputs["Normal"], bsdf.inputs["Normal"])
    mats["kapton"] = mk

    # Emissive cyan bridge/sensor strips
    ec = hsv_to_rgb(g["emissive_hue"], 0.82, 1.0)
    me = bpy.data.materials.new("EmissiveCyan")
    me.use_nodes = True
    bsdf = me.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*ec, 1.0)
    bsdf.inputs["Emission Color"].default_value = (*ec, 1.0)
    bsdf.inputs["Emission Strength"].default_value = 4.5
    bsdf.inputs["Roughness"].default_value = 0.15
    mats["emissive_cyan"] = me

    # Warm amber hangar bay glow
    ma = bpy.data.materials.new("EmissiveAmber")
    ma.use_nodes = True
    bsdf = ma.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (1.0, 0.62, 0.18, 1.0)
    bsdf.inputs["Emission Color"].default_value = (1.0, 0.58, 0.14, 1.0)
    bsdf.inputs["Emission Strength"].default_value = 3.2
    mats["emissive_amber"] = ma

    # Dark thruster throat interior
    mt = bpy.data.materials.new("NozzleInterior")
    mt.use_nodes = True
    bsdf = mt.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (0.03, 0.035, 0.045, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.85
    bsdf.inputs["Roughness"].default_value = 0.65
    mats["nozzle_dark"] = mt

    return mats


# ---------------------------------------------------------------------------
# Mesh helpers (clean beveled hard-surface primitives + UV projection)
# ---------------------------------------------------------------------------

def assign_mat_and_uv(obj, mat, bevel_width=0.0):
    if obj.data.materials:
        obj.data.materials[0] = mat
    else:
        obj.data.materials.append(mat)
    if bevel_width > 0.0:
        mod = obj.modifiers.new("Bevel", "BEVEL")
        mod.width = bevel_width
        mod.segments = 2
        mod.limit_method = "ANGLE"
        mod.angle_limit = math.radians(32.0)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=mod.name)
    # Box-projected UVs in world/local meters so hull panel scale is uniform across all parts
    me = obj.data
    bm = bmesh.new()
    bm.from_mesh(me)
    uv_layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (co.x, co.y)
            elif ax >= ay and ax >= az:
                loop[uv_layer].uv = (co.y, co.z)
            else:
                loop[uv_layer].uv = (co.x, co.z)
    bm.to_mesh(me)
    bm.free()
    # Smooth shading with sharp edges preserved via normal angle
    for p in me.polygons:
        p.use_smooth = False
    return obj


def add_box(name, size, loc, mat, rot=(0, 0, 0), bevel=0.025, parent=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = loc
    obj.rotation_euler = rot
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return assign_mat_and_uv(obj, mat, bevel_width=bevel)


def add_cylinder(name, r1, r2, depth, loc, mat, rot=(0, 0, 0), segs=24, parent=None, smooth=True):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.location = loc
    obj.rotation_euler = rot
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    assign_mat_and_uv(obj, mat, bevel_width=0.0)
    if smooth:
        for p in obj.data.polygons:
            # Keep end-caps flat, smooth cylindrical side faces
            p.use_smooth = abs(p.normal.z) < 0.7
    return obj


def add_lofted_hull(name, sections, mat, bevel=0.04, parent=None):
    """
    sections: list of (y, top_w, mid_w, bot_w, z_top, z_mid, z_bot)
    Creates a clean 6-sided hexagonal-chine naval warship hull along Y.
    """
    bm = bmesh.new()
    rings = []
    for (y, tw, mw, bw, zt, zm, zb) in sections:
        pts = [
            (-tw, y, zt),
            (tw, y, zt),
            (mw, y, zm),
            (bw, y, zb),
            (-bw, y, zb),
            (-mw, y, zm),
        ]
        rings.append([bm.verts.new(p) for p in pts])

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        n = len(r0)
        for j in range(n):
            jn = (j + 1) % n
            bm.faces.new((r0[j], r0[jn], r1[jn], r1[j]))
    bm.faces.new(list(reversed(rings[0])))
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)

    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return assign_mat_and_uv(obj, mat, bevel_width=bevel)


def add_sloped_prism(name, pts_bot, pts_top, mat, bevel=0.025, parent=None):
    """Creates a clean closed sloped polygonal prism (e.g. delta sponson, sloped citadel, bridge wing)."""
    assert len(pts_bot) == len(pts_top)
    bm = bmesh.new()
    vb = [bm.verts.new(p) for p in pts_bot]
    vt = [bm.verts.new(p) for p in pts_top]
    n = len(vb)
    for i in range(n):
        j = (i + 1) % n
        bm.faces.new((vb[i], vb[j], vt[j], vt[i]))
    bm.faces.new(list(reversed(vb)))
    bm.faces.new(vt)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return assign_mat_and_uv(obj, mat, bevel_width=bevel)


# ---------------------------------------------------------------------------
# Battleship assembly from Genome (V2: sloped citadel, delta sponsons, smooth cylinders)
# ---------------------------------------------------------------------------

def build_battleship(g: dict, mats: dict):
    root = bpy.data.objects.new("BattleshipRoot", None)
    bpy.context.collection.objects.link(root)

    L = g["hull_len"]
    W = g["hull_width"] * 0.5  # half-width
    H = g["hull_height"]
    y_bow = L * 0.5
    y_stern = -L * 0.5
    y_bow_join = y_bow - L * g["bow_ratio"]
    zt = H * 0.5
    zb = -H * 0.5
    zm = zb + H * g["chine_height"]

    # 1. Main beveled naval wedge hull (stern -> wide mid-aft -> bow shoulder -> sharp prow)
    hull_sections = [
        (y_stern,          W * g["stern_taper"] * 0.78, W * g["stern_taper"],       W * g["stern_taper"] * 0.70, zt * 0.90, zm, zb * 0.86),
        (y_stern + L*0.26, W * 0.86,                    W * 1.06,                   W * 0.80,                    zt,        zm, zb),
        (y_bow_join,       W * 0.74,                    W * 0.92,                   W * 0.68,                    zt * 0.96, zm, zb * 0.94),
        (y_bow - L*0.11,   W * g["bow_tip_w"] * 1.40,   W * g["bow_tip_w"] * 1.85,  W * g["bow_tip_w"] * 1.20, zt * 0.72, zm * 0.84, zb * 0.64),
        (y_bow,            W * g["bow_tip_w"] * 0.70,   W * g["bow_tip_w"],         W * g["bow_tip_w"] * 0.60, zt * 0.54, zm * 0.72, zb * 0.44),
    ]
    add_lofted_hull("MainHull", hull_sections, mats["hull"], bevel=0.045, parent=root)

    # 2. Stepped sloped upper deck armor glacis plates
    for s in range(int(g["glacis_steps"])):
        frac = 1.0 - s * 0.22
        y0 = y_stern + L * (0.12 + s * 0.09)
        y1 = y_bow_join + L * (0.16 - s * 0.05)
        gw = W * 0.66 * frac
        gh = 0.16 + s * 0.03
        gz = zt + 0.05 + s * 0.13
        gl_secs = [
            (y0, gw * 0.82, gw, gw, gz + gh, gz + gh * 0.25, gz),
            (y1, gw * 0.56, gw * 0.72, gw * 0.76, gz + gh * 0.82, gz + gh * 0.22, gz),
        ]
        add_lofted_hull(f"DeckGlacis_{s}", gl_secs, mats["armor_light"] if s % 2 == 0 else mats["hull"], bevel=0.025, parent=root)

    # 2b. Clean transverse naval rank/fleet accent stripe across forward glacis (replaces random Kapton patches)
    stripe_y = y_bow_join + L * 0.05
    stripe_w = W * 1.32
    add_box(
        "NavalRankStripe",
        (stripe_w, 0.22, 0.035),
        (0.0, stripe_y, zt + 0.06),
        mats["kapton"],
        bevel=0.006,
        parent=root,
    )

    # 3. Recessed Spinal Railgun Trench (twin sloped armored bow cheeks + twin accelerator rails)
    trench_len = (y_bow - y_bow_join) * 0.94
    trench_cy = y_bow - trench_len * 0.52
    cheek_x = W * 0.22 * g["spinal_trench"]
    for sx in (-1, 1):
        add_box(
            f"BowCheek_{sx}",
            (W * 0.15, trench_len, 0.22),
            (sx * cheek_x, trench_cy, zt * 0.86),
            mats["armor_dark"],
            bevel=0.02,
            parent=root,
        )
        add_box(
            f"SpinalRail_{sx}",
            (0.065, trench_len * 0.95, 0.11),
            (sx * cheek_x * 0.42, trench_cy + 0.08, zt * 0.86),
            mats["gunmetal"],
            bevel=0.01,
            parent=root,
        )
    for i in range(6):
        cy = y_bow_join + 0.35 + i * (trench_len * 0.14)
        add_box(
            f"SpinalCoil_{i}",
            (cheek_x * 0.52, 0.07, 0.05),
            (0.0, cy, zt * 0.80),
            mats["emissive_cyan"],
            bevel=0.0,
            parent=root,
        )

    # 4. Swept Delta / Trapezoid Armored Flank Sponsons (integrated radiator bays + flush hangar!)
    wy = L * g["wing_pos"]
    wspan = g["wing_span"] * 0.85
    sponson_y_front = y_bow_join + L * 0.02
    sponson_y_mid = wy + g["wing_chord"] * 0.45
    sponson_y_aft = y_stern + L * 0.06
    n_ribs = int(g["wing_ribs"])
    for sx in (-1, 1):
        x_in = sx * (W * 0.72)
        x_mid = sx * (W * 0.98 + wspan * 0.35)
        x_out = sx * (W * 0.96 + wspan)
        x_aft_out = sx * (W * 0.92 + wspan * 0.82)
        z_bot = zb * 0.55
        z_top_in = zt * 0.86
        z_top_out = zm + 0.06

        # Swept armored delta sponson body (sloped upper glacis, zero "ironing board" slab)
        pts_bot = [
            (x_in, sponson_y_front, z_bot + 0.15),
            (x_mid, sponson_y_mid, z_bot + 0.05),
            (x_out, sponson_y_mid - g["wing_chord"] * 0.45, z_bot + 0.10),
            (x_aft_out, sponson_y_aft, z_bot + 0.08),
            (x_in, sponson_y_aft, z_bot),
        ]
        pts_top = [
            (x_in, sponson_y_front - 0.15, z_top_in),
            (x_mid * 0.94, sponson_y_mid - 0.08, z_top_in * 0.78),
            (x_out * 0.95, sponson_y_mid - g["wing_chord"] * 0.45, z_top_out),
            (x_aft_out * 0.95, sponson_y_aft + 0.12, z_top_out + 0.08),
            (x_in, sponson_y_aft + 0.10, z_top_in * 0.92),
        ]
        if sx < 0:
            pts_bot = list(reversed(pts_bot))
            pts_top = list(reversed(pts_top))
        add_sloped_prism(f"DeltaSponson_{sx}", pts_bot, pts_top, mats["hull"], bevel=0.035, parent=root)

        # Recessed dark thermal radiator bay louvers integrated flush on top of aft sponson
        rad_y0 = sponson_y_aft + 0.35
        rad_y1 = sponson_y_mid - 0.15
        rad_len = max(0.8, rad_y1 - rad_y0)
        rad_cy = (rad_y0 + rad_y1) * 0.5
        rad_x_in = sx * (W * 0.88)
        rad_x_out = sx * (W * 0.90 + wspan * 0.76)
        rad_cx = (rad_x_in + rad_x_out) * 0.5
        rad_w = abs(rad_x_out - rad_x_in)
        rad_z = (z_top_in * 0.75 + z_top_out) * 0.5 + 0.04
        slope_roll = sx * math.atan2(z_top_in * 0.78 - z_top_out, max(0.3, rad_w))
        add_box(
            f"RadiatorBay_{sx}",
            (rad_w * 0.94, rad_len, 0.06),
            (rad_cx, rad_cy, rad_z),
            mats["armor_dark"],
            rot=(0.0, slope_roll, 0.0),
            bevel=0.01,
            parent=root,
        )
        for r in range(n_ribs):
            rf = (r + 0.5) / n_ribs
            ry = rad_y0 + rf * rad_len
            add_box(
                f"RadLouver_{sx}_{r}",
                (rad_w * 0.88, 0.045, 0.045),
                (rad_cx, ry, rad_z + 0.04),
                mats["gunmetal"],
                rot=(0.0, slope_roll, 0.0),
                bevel=0.0,
                parent=root,
            )

        # Flush armored flank hangar bay forward of the sponson
        hangar_y = y_bow_join - L * 0.06
        add_box(
            f"HangarFrame_{sx}",
            (0.24, g["hangar_len"] + 0.22, H * 0.32),
            (sx * (W * 0.88), hangar_y, zm + 0.02),
            mats["armor_dark"],
            bevel=0.02,
            parent=root,
        )
        add_box(
            f"HangarGlow_{sx}",
            (0.05, g["hangar_len"] * 0.82, H * 0.042),
            (sx * (W * 0.98), hangar_y, zm),
            mats["emissive_amber"],
            bevel=0.0,
            parent=root,
        )
        for rib_i in range(4):
            ry = hangar_y - g["hangar_len"] * 0.34 + rib_i * (g["hangar_len"] * 0.22)
            add_box(
                f"HangarRib_{sx}_{rib_i}",
                (0.12, 0.07, H * 0.28),
                (sx * (W * 0.97), ry, zm + 0.02),
                mats["armor_dark"],
                bevel=0.01,
                parent=root,
            )

    # 5. Sloped Naval Command Citadel & Overhanging Bridge Wings (zero blocky cake!)
    by = L * g["bridge_pos"]
    bw = W * 1.85 * g["bridge_width"]
    bl = L * 0.24
    cur_z = zt + 0.14 * int(g["glacis_steps"])
    tiers = int(g["bridge_tiers"])
    tier_h = g["bridge_height"] / tiers
    for t in range(tiers):
        tf = 1.0 - t * 0.24
        tw_b = bw * tf
        tw_t = tw_b * 0.80  # inward armor slope (~22 deg)
        tl_b = bl * (1.0 - t * 0.22)
        tl_t = tl_b * 0.78
        ty = by - t * 0.22
        z0 = cur_z
        z1 = cur_z + tier_h
        # Sloped octagonal armored casemate tier
        c_secs = [
            (ty - tl_b * 0.50, tw_t * 0.48, tw_b * 0.52, tw_b * 0.52, z1, z0 + tier_h * 0.35, z0),
            (ty + tl_b * 0.25, tw_t * 0.48, tw_b * 0.52, tw_b * 0.52, z1, z0 + tier_h * 0.35, z0),
            (ty + tl_b * 0.50, tw_t * 0.32, tw_b * 0.36, tw_b * 0.38, z1 * 0.99, z0 + tier_h * 0.32, z0),
        ]
        add_lofted_hull(
            f"CitadelTier_{t}",
            c_secs,
            mats["armor_light"] if t == tiers - 1 else mats["hull"],
            bevel=0.025,
            parent=root,
        )
        # Razor-thin recessed cyan bridge viewport micro-slit
        add_box(
            f"BridgeWindow_{t}",
            (tw_t * 0.62, 0.04, max(0.026, tier_h * 0.06)),
            (0.0, ty + tl_b * 0.44, z0 + tier_h * 0.70),
            mats["emissive_cyan"],
            bevel=0.0,
            parent=root,
        )
        for sx in (-1, 1):
            add_box(
                f"BridgeSideWin_{t}_{sx}",
                (0.04, tl_t * 0.44, max(0.022, tier_h * 0.05)),
                (sx * tw_t * 0.50, ty + tl_b * 0.02, z0 + tier_h * 0.70),
                mats["emissive_cyan"],
                bevel=0.0,
                parent=root,
            )
        # Naval overhanging bridge wings on top tier
        if t == tiers - 1:
            add_box(
                "BridgeWings",
                (tw_b * 1.55, tl_t * 0.36, tier_h * 0.26),
                (0.0, ty + tl_t * 0.14, z1 - tier_h * 0.16),
                mats["armor_dark"],
                bevel=0.015,
                parent=root,
            )
        cur_z = z1

    # Swept tapered sensor mast + radar blades + comms domes
    mast_y = by - (tiers - 1) * 0.22 - 0.08
    mh = g["mast_height"] * 0.85
    m_secs = [
        (mast_y - 0.18, 0.07, 0.13, 0.15, cur_z + mh, cur_z + mh * 0.3, cur_z),
        (mast_y + 0.14, 0.06, 0.10, 0.12, cur_z + mh * 0.92, cur_z + mh * 0.3, cur_z),
    ]
    add_lofted_hull("SensorSpine", m_secs, mats["armor_dark"], bevel=0.012, parent=root)
    add_box("RadarBlade", (bw * 0.48, 0.06, 0.07), (0.0, mast_y, cur_z + mh * 0.76), mats["gunmetal"], bevel=0.008, parent=root)
    add_cylinder("AntennaSpike", 0.018, 0.008, mh * 0.45, (0.0, mast_y - 0.04, cur_z + mh + mh * 0.20), mats["gunmetal"], segs=10, parent=root)
    for sx in (-1, 1):
        add_cylinder(f"CommsDome_{sx}", 0.13, 0.09, 0.12, (sx * bw * 0.22, mast_y + 0.24, cur_z + 0.05), mats["armor_light"], segs=16, parent=root)

    # 6. Main Superfiring Heavy Naval Turrets (STRICTLY HORIZONTAL barrels pointing +Y!)
    n_turrets = int(g["turret_count"])
    n_barrels = int(g["barrels_per_turret"])
    t_start_y = by + bl * 0.76
    t_end_y = y_bow_join + 1.10
    for idx in range(n_turrets):
        frac = idx / max(1, n_turrets - 1) if n_turrets > 1 else 0.5
        ty = t_start_y + frac * (t_end_y - t_start_y)
        barb_h = 0.18 + (1.0 - frac) * 0.34
        tz = zt + 0.13 * int(g["glacis_steps"]) + barb_h * 0.5
        add_cylinder(f"Barbette_{idx}", 0.40, 0.36, barb_h, (0.0, ty, tz), mats["armor_dark"], segs=16, parent=root)
        house_z = tz + barb_h * 0.5 + 0.16
        th_secs = [
            (ty - 0.46, 0.28, 0.38, 0.40, house_z + 0.17, house_z + 0.04, house_z - 0.15),
            (ty + 0.18, 0.26, 0.36, 0.38, house_z + 0.16, house_z + 0.04, house_z - 0.15),
            (ty + 0.44, 0.18, 0.25, 0.28, house_z + 0.10, house_z + 0.02, house_z - 0.14),
        ]
        add_lofted_hull(f"TurretHouse_{idx}", th_secs, mats["armor_light"], bevel=0.025, parent=root)
        b_spacing = 0.15 if n_barrels == 3 else 0.22
        blen = min(g["barrel_len"], 1.35)
        for b in range(n_barrels):
            bx = (b - (n_barrels - 1) * 0.5) * b_spacing
            add_cylinder(
                f"TurretSleeve_{idx}_{b}", 0.055, 0.048, 0.34,
                (bx, ty + 0.46, house_z + 0.02),
                mats["armor_dark"], rot=(math.radians(90), 0, 0), segs=14, parent=root,
            )
            add_cylinder(
                f"TurretBarrel_{idx}_{b}", 0.036, 0.030, blen,
                (bx, ty + 0.42 + blen * 0.5, house_z + 0.02),
                mats["gunmetal"], rot=(math.radians(90), 0, 0), segs=14, parent=root,
            )

    # 7. Lateral Point-Defense Twin Turrets (STRICTLY clamped inside deck bounds — ZERO floating!)
    n_pd = int(g["pd_turret_pairs"])
    pd_y_min = y_stern + L * 0.18
    pd_y_max = min(y_bow_join - 0.25, by + bl * 0.55)
    for p in range(n_pd):
        pf = p / max(1, n_pd - 1) if n_pd > 1 else 0.5
        py = pd_y_min + pf * (pd_y_max - pd_y_min)
        for sx in (-1, 1):
            px = sx * (W * 0.64)
            pz = zt + 0.08  # embedded cleanly into upper hull deck
            add_cylinder(f"PDBase_{p}_{sx}", 0.17, 0.15, 0.14, (px, py, pz - 0.02), mats["armor_dark"], segs=12, parent=root)
            add_box(f"PDMount_{p}_{sx}", (0.24, 0.30, 0.15), (px, py, pz + 0.07), mats["armor_light"], bevel=0.015, parent=root)
            for bx_off in (-0.055, 0.055):
                add_cylinder(
                    f"PDBarrel_{p}_{sx}_{bx_off}", 0.020, 0.016, 0.38,
                    (px + bx_off, py + 0.26, pz + 0.08),
                    mats["gunmetal"], rot=(math.radians(90), 0, 0), segs=10, parent=root,
                )

    # 8. Sloped Armored Aft Reactor Cowling & Cooling Vents (covers flat rear deck!)
    aft_y0 = y_stern + 0.15
    aft_y1 = by - bl * 0.48
    if aft_y1 > aft_y0 + 0.4:
        rw = W * 0.54
        r_secs = [
            (aft_y0, rw * 0.65, rw * 0.88, rw * 0.94, zt + 0.34, zt + 0.16, zt - 0.05),
            (aft_y1, rw * 0.72, rw * 0.96, rw * 1.02, zt + 0.46, zt + 0.20, zt - 0.05),
        ]
        add_lofted_hull("AftReactorCowling", r_secs, mats["armor_dark"], bevel=0.03, parent=root)
        # Dorsal cooling ribs on reactor cowling
        for vi in range(5):
            vy = aft_y0 + 0.25 + vi * ((aft_y1 - aft_y0 - 0.45) / 4.0)
            add_box(f"ReactorVent_{vi}", (rw * 1.15, 0.08, 0.06), (0.0, vy, zt + 0.40 + vi * 0.02), mats["gunmetal"], bevel=0.008, parent=root)

    # 9. Lateral Armored Propellant Tanks (smooth cylinders with clamp bands)
    n_tanks = int(g["tank_pairs"])
    tr = g["tank_radius"]
    tlen = L * 0.13
    for sx in (-1, 1):
        for tk in range(n_tanks):
            ty = y_stern + L * 0.14 + tk * (tlen + 0.16)
            tx = sx * (W * 0.94)
            tz = zb * 0.55
            add_cylinder(
                f"PropTank_{sx}_{tk}", tr, tr, tlen,
                (tx, ty, tz),
                mats["armor_light"], rot=(math.radians(90), 0, 0), segs=20, parent=root,
            )
            for dy in (-tlen * 0.32, tlen * 0.32):
                add_cylinder(
                    f"TankBand_{sx}_{tk}_{dy}", tr * 1.08, tr * 1.08, 0.09,
                    (tx, ty + dy, tz),
                    mats["armor_dark"], rot=(math.radians(90), 0, 0), segs=20, parent=root,
                )

    # 10. Symmetrical Clustered Fusion Drive Array (Stern = -Y, smooth De Laval bells + cooling rings)
    er = g["engine_radius"]
    elen = g["engine_len"]
    layout = int(g["engine_layout"])
    if layout == 0:
        eng_offsets = [(-W*0.42, H*0.18), (W*0.42, H*0.18), (-W*0.42, -H*0.18), (W*0.42, -H*0.18)]
    elif layout == 1:
        eng_offsets = [(-W*0.52, H*0.18), (0.0, H*0.20), (W*0.52, H*0.18), (-W*0.52, -H*0.18), (0.0, -H*0.20), (W*0.52, -H*0.18)]
        er *= 0.82
    elif layout == 2:
        eng_offsets = [(-W*0.64, 0.0), (-W*0.22, 0.0), (W*0.22, 0.0), (W*0.64, 0.0)]
        er *= 0.88
    else:
        eng_offsets = [(-W*0.50, H*0.18), (0.0, H*0.22), (W*0.50, H*0.18), (-W*0.32, -H*0.20), (W*0.32, -H*0.20)]
        er *= 0.88

    add_box("SternBulkhead", (W * 1.50, 0.35, H * 0.80), (0.0, y_stern - 0.08, 0.0), mats["armor_dark"], bevel=0.03, parent=root)
    for ei, (ex, ez) in enumerate(eng_offsets):
        add_cylinder(
            f"EngCollar_{ei}", er * 0.92, er * 1.04, elen * 0.55,
            (ex, y_stern - elen * 0.25, ez),
            mats["armor_dark"], rot=(math.radians(90), 0, 0), segs=24, parent=root,
        )
        add_cylinder(
            f"EngBell_{ei}", er * 1.12, er * 0.82, elen * 0.65,
            (ex, y_stern - elen * 0.68, ez),
            mats["gunmetal"], rot=(math.radians(90), 0, 0), segs=24, parent=root,
        )
        # External thermal expansion ring around each fusion bell
        add_cylinder(
            f"EngRing_{ei}", er * 1.04, er * 1.04, 0.07,
            (ex, y_stern - elen * 0.58, ez),
            mats["armor_light"], rot=(math.radians(90), 0, 0), segs=24, parent=root,
        )
        add_cylinder(
            f"EngThroat_{ei}", er * 0.84, er * 0.72, 0.08,
            (ex, y_stern - elen * 0.98, ez),
            mats["nozzle_dark"], rot=(math.radians(90), 0, 0), segs=20, parent=root,
        )

    # 11. Ventral Armored Keel Fin
    add_box(
        "VentralKeel",
        (W * 0.34, L * 0.58, g["ventral_keel"]),
        (0.0, -L * 0.04, zb - g["ventral_keel"] * 0.42),
        mats["armor_dark"],
        bevel=0.03,
        parent=root,
    )

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return root


# ---------------------------------------------------------------------------
# Cycles OptiX studio renderer for QA contact sheets
# ---------------------------------------------------------------------------

def render_hero_view(out_png: Path, hull_len: float):
    scene = bpy.context.scene
    scene.render.engine = "CYCLES"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "OPTIX"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = (d.type == "OPTIX")
        scene.cycles.device = "GPU"
    except Exception:
        scene.cycles.device = "CPU"

    scene.cycles.samples = 40
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 640
    scene.render.resolution_y = 420
    scene.render.filepath = str(out_png)
    scene.render.image_settings.file_format = "PNG"

    # Deep dark-navy studio world with subtle fill
    world = bpy.data.worlds.new("StudioWorld")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    bg.inputs["Color"].default_value = (0.025, 0.035, 0.06, 1.0)
    bg.inputs["Strength"].default_value = 0.85

    # 3-point naval studio lighting
    def add_light(name, ltype, loc, rot, energy, color, size=4.0):
        ldata = bpy.data.lights.new(name, type=ltype)
        ldata.energy = energy
        ldata.color = color
        if ltype == "AREA":
            ldata.size = size
        lobj = bpy.data.objects.new(name, ldata)
        lobj.location = loc
        lobj.rotation_euler = rot
        bpy.context.collection.objects.link(lobj)

    add_light("Key", "AREA", (10.0, -8.0, 11.0), (math.radians(48), 0, math.radians(50)), 4200, (1.0, 0.96, 0.90), size=7.0)
    add_light("Fill", "AREA", (-11.0, 6.0, 5.0), (math.radians(65), 0, math.radians(-120)), 1400, (0.65, 0.82, 1.0), size=9.0)
    add_light("Rim", "AREA", (0.0, 12.0, 7.0), (math.radians(120), 0, 0), 2200, (0.45, 0.78, 1.0), size=6.0)

    # 3/4 front-quarter hero camera (remember bow was rotated to -Y in Blender space)
    cam_data = bpy.data.cameras.new("HeroCam")
    cam_data.lens = 48.0
    cam_obj = bpy.data.objects.new("HeroCam", cam_data)
    dist = hull_len * 1.18
    cam_obj.location = (dist * 0.72, -dist * 0.74, dist * 0.44)
    direction = Vector((0.0, 0.0, 0.25)) - cam_obj.location
    cam_obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.collection.objects.link(cam_obj)
    scene.camera = cam_obj

    bpy.ops.render.render(write_still=True)


def stitch_contact_sheet(renders: list[tuple[str, Path]], out_path: Path):
    from PIL import Image, ImageDraw
    cols, rows = 3, 2
    w, h = 640, 420
    sheet = Image.new("RGB", (cols * w, rows * h), (10, 14, 24))
    draw = ImageDraw.Draw(sheet)
    for idx, (label, p) in enumerate(renders[:6]):
        im = Image.open(p).convert("RGB").resize((w, h), Image.Resampling.LANCZOS)
        r, c = divmod(idx, cols)
        sheet.paste(im, (c * w, r * h))
        draw.rectangle([c * w + 8, r * h + 8, c * w + 250, r * h + 36], fill=(8, 12, 22))
        draw.text((c * w + 16, r * h + 15), label, fill=(110, 220, 255))
    sheet.save(out_path)
    print(f"CONTACT_SHEET_SAVED: {out_path}", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--gen", type=int, default=1)
    ap.add_argument("--count", type=int, default=6)
    ap.add_argument("--seed", type=int, default=100)
    ap.add_argument("--parent-genome", type=Path, default=None)
    args = ap.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    parent = json.loads(args.parent_genome.read_text()) if args.parent_genome else dict(BASE_GENOME)

    renders = []
    for i in range(args.count):
        g = dict(parent) if (i == 0 and args.gen == 1) else mutate_genome(parent, seed=args.seed + i * 37)
        tag = f"gen{args.gen:02d}_v{i}"
        vdir = args.out_dir / tag
        vdir.mkdir(parents=True, exist_ok=True)
        (vdir / "genome.json").write_text(json.dumps(g, indent=2))

        bpy.ops.wm.read_factory_settings(use_empty=True)
        tex_paths = build_hull_panel_textures(vdir / "tex", g["hull_darkness"], g["hull_hue"], seed=args.seed + i)
        mats = make_materials(tex_paths, g)
        build_battleship(g, mats)

        glb_path = vdir / f"{tag}.glb"
        bpy.ops.export_scene.gltf(filepath=str(glb_path), export_format="GLB")
        png_path = vdir / f"{tag}.png"
        render_hero_view(png_path, g["hull_len"])

        label = f"{tag} | T{g['turret_count']}x{g['barrels_per_turret']} E{g['engine_layout']} W{g['wing_span']:.1f}"
        renders.append((label, png_path))
        print(f"BUILT {tag}: glb={glb_path.stat().st_size/1e3:.0f}KB", flush=True)

    stitch_contact_sheet(renders, args.out_dir / f"gen{args.gen:02d}_contact_sheet.png")
    os._exit(0)


if __name__ == "__main__":
    main()
