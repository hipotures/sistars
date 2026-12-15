#!/usr/bin/env python3
"""
SI-Stars Evolutionary Zero-G Axial Hard-SF Warship Generator (Blender bpy 4.5 LTS).

True space-combat physics architecture:
  - Elongated fusiform/octagonal armored spindle (minimal frontal cross-section)
  - True N-fold axial symmetry (4-fold 90 deg for Humanoids; zero sea-ship deck or bridge tower)
  - 360-degree radial weapon turrets, VLS cells, sensor blisters, and RCS thruster pods
  - Cruciform offset thermal radiator fins (clear of weapon arcs)
  - 360-degree transverse naval rank/faction hull bands
  - Centerline axial fusion drive cluster + radial armored propellant tanks
"""

import argparse
import json
import math
import os
import random
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix, Vector

# Reuse our clean PBR hull-panel baker & helpers from ship_evo.py
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from ship_evo import (
    assign_mat_and_uv,
    build_hull_panel_textures,
    hsv_to_rgb,
    make_materials,
    render_hero_view,
    stitch_contact_sheet,
)


AXIAL_BASE_GENOME = {
    "hull_len": 13.5,          # total ship length along +Y (bow=+Y, stern=-Y)
    "max_radius": 1.38,        # max hull core radius (small frontal profile!)
    "bow_radius": 0.44,        # armored nose whipple collar radius
    "stern_radius": 1.12,      # aft thrust bulkhead radius
    "bow_taper_pos": 0.24,     # normalized Y where bow finishes expanding (-0.5..+0.5)
    "hull_sides": 8,           # octagonal (8) or dodecagonal (12) fusiform cross-section
    "symmetry_n": 4,           # 4-fold 90 deg axial symmetry (3 or 4)
    "rib_height": 0.28,        # radial longitudinal armor spine height
    "rib_width": 0.34,         # radial armor spine width
    "collar_count": 3,         # heavy transverse armored bulkhead rings (2..4)
    "turret_rings": 2,         # axial rings of N radial turrets (1..3)
    "barrels_per_turret": 2,   # 2 or 3 horizontal railgun barrels per radial turret
    "barrel_len": 0.95,        # radial turret barrel length
    "spinal_protrusion": 0.85, # forward recessed/protruding axial railgun muzzle
    "rad_span": 1.55,          # radial cruciform thermal radiator fin length
    "rad_chord": 2.65,         # fore-aft chord of thermal radiator fins
    "rad_sweep": 0.65,         # aft sweep of radiator fins
    "rad_pos": -0.22,          # normalized Y position of radiator cluster
    "rad_ribs": 10,            # cooling louver ribs per fin (7..14)
    "tank_len": 2.4,           # radial armored propellant tank length
    "tank_radius": 0.28,       # radial propellant tank radius
    "center_engine": 1,        # 1=central mega-bell + N outer bells, 0=N outer bells only
    "engine_radius": 0.38,     # outer fusion bell exit radius
    "engine_len": 1.25,        # fusion drive assembly length
    "stripe_hue": 0.02,        # transverse naval stripe hue (0.02=crimson, 0.11=gold, 0.56=cyan)
    "hull_hue": 0.58,          # titanium slate hue
    "hull_darkness": 0.27,     # base titanium luminance
    "gold_accent": 0.85,       # stripe metallic intensity
    "emissive_hue": 0.54,      # cyan sensor/coil glow
}

AXIAL_BOUNDS = {
    "hull_len": (11.0, 16.5),
    "max_radius": (1.10, 1.75),
    "bow_radius": (0.32, 0.62),
    "stern_radius": (0.88, 1.40),
    "bow_taper_pos": (0.12, 0.34),
    "hull_sides": (8, 12),
    "symmetry_n": (4, 4),      # keep 4-fold for Humanoids V3 test
    "rib_height": (0.18, 0.42),
    "rib_width": (0.24, 0.48),
    "collar_count": (2, 4),
    "turret_rings": (1, 3),
    "barrels_per_turret": (2, 3),
    "barrel_len": (0.72, 1.25),
    "spinal_protrusion": (0.45, 1.30),
    "rad_span": (1.05, 2.25),
    "rad_chord": (1.85, 3.40),
    "rad_sweep": (0.25, 1.05),
    "rad_pos": (-0.34, -0.10),
    "rad_ribs": (7, 14),
    "tank_len": (1.6, 3.2),
    "tank_radius": (0.20, 0.36),
    "center_engine": (0, 1),
    "engine_radius": (0.30, 0.48),
    "engine_len": (0.95, 1.55),
    "stripe_hue": (0.00, 0.13),
    "hull_hue": (0.54, 0.62),
    "hull_darkness": (0.22, 0.33),
    "gold_accent": (0.70, 1.0),
    "emissive_hue": (0.50, 0.58),
}

AXIAL_INTS = {"hull_sides", "symmetry_n", "collar_count", "turret_rings", "barrels_per_turret", "rad_ribs", "center_engine"}


def mutate_axial(parent: dict, seed: int, rate: float = 0.65, sigma: float = 0.24) -> dict:
    rng = random.Random(seed)
    child = dict(parent)
    for k, (lo, hi) in AXIAL_BOUNDS.items():
        if rng.random() > rate:
            continue
        if k == "hull_sides":
            child[k] = rng.choice([8, 12])
        elif k in AXIAL_INTS:
            child[k] = rng.randint(int(lo), int(hi))
        else:
            span = hi - lo
            val = float(child[k]) + rng.gauss(0.0, span * sigma)
            child[k] = round(max(lo, min(hi, val)), 4)
    return child


def make_stripe_material(hue: float, intensity: float):
    mat = bpy.data.materials.new("NavalRankStripe")
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    # Deep weathered military crimson/amber-bronze (never pastel pink)
    rgb = hsv_to_rgb(hue, 0.86, 0.22 * intensity)
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Metallic"].default_value = 0.45
    bsdf.inputs["Roughness"].default_value = 0.52
    return mat


def add_box_xform(name, size, mat, matrix: Matrix, bevel=0.02, parent=None):
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=Vector(size), verts=bm.verts)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.matrix_basis = matrix
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    return assign_mat_and_uv(obj, mat, bevel_width=bevel)


def add_cyl_xform(name, r1, r2, depth, mat, matrix: Matrix, segs=24, smooth=True, parent=None):
    bm = bmesh.new()
    bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segs, radius1=r1, radius2=r2, depth=depth)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    obj = bpy.data.objects.new(name, me)
    obj.matrix_basis = matrix
    bpy.context.collection.objects.link(obj)
    if parent:
        obj.parent = parent
    assign_mat_and_uv(obj, mat, bevel_width=0.0)
    if smooth:
        for p in obj.data.polygons:
            p.use_smooth = abs(p.normal.z) < 0.7
    return obj


def add_axial_spindle(name, stations, sides, mat, bevel=0.035, parent=None):
    """
    stations: list of (y, radius) along the longitudinal Y axis.
    Creates a watertight N-sided fusiform zero-G armored hull.
    """
    bm = bmesh.new()
    rings = []
    phase = math.pi / sides  # flat faces on cardinal axes (0, 90, 180, 270 deg)
    for (y, r) in stations:
        ring = []
        for i in range(sides):
            ang = phase + (2.0 * math.pi * i) / sides
            ring.append(bm.verts.new((r * math.cos(ang), y, r * math.sin(ang))))
        rings.append(ring)

    for i in range(len(rings) - 1):
        r0, r1 = rings[i], rings[i + 1]
        for j in range(sides):
            jn = (j + 1) % sides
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


def hull_radius_at_y(y: float, stations: list[tuple[float, float]]) -> float:
    if y <= stations[0][0]:
        return stations[0][1]
    if y >= stations[-1][0]:
        return stations[-1][1]
    for i in range(len(stations) - 1):
        y0, r0 = stations[i]
        y1, r1 = stations[i + 1]
        if y0 <= y <= y1:
            t = (y - y0) / max(1e-5, y1 - y0)
            return r0 + t * (r1 - r0)
    return stations[-1][1]


def radial_frame(angle_rad: float, y: float, r: float) -> Matrix:
    """
    Returns a Matrix whose local:
      +Z points radially outward along (cos(a), 0, sin(a))
      +Y points forward along ship +Y (bow)
      +X is tangent to the hull circumference
    """
    # Rotate around Y by angle_rad: local +Z (0,0,1) -> (sin(a), 0, cos(a))
    # Let's define angle=0 as +Z (dorsal), angle=90 as +X (starboard), 180 as -Z (ventral), 270 as -X (port)
    rot = Matrix.Rotation(angle_rad, 4, "Y")
    pos = Vector((r * math.sin(angle_rad), y, r * math.cos(angle_rad)))
    return Matrix.Translation(pos) @ rot


def build_axial_dreadnought(g: dict, mats: dict):
    root = bpy.data.objects.new("AxialDreadnoughtRoot", None)
    bpy.context.collection.objects.link(root)

    stripe_mat = make_stripe_material(g["stripe_hue"], g["gold_accent"])

    L = g["hull_len"]
    R = g["max_radius"]
    Rb = g["bow_radius"]
    Rs = g["stern_radius"]
    y_bow = L * 0.5
    y_stern = -L * 0.5
    y_shld = L * g["bow_taper_pos"]
    sides = int(g["hull_sides"])
    N = int(g["symmetry_n"])

    # 1. Main Fusiform Zero-G Armored Spindle (minimal frontal cross-section, smooth ellipsoidal waist)
    stations = [
        (y_stern,            Rs * 0.90),
        (y_stern + L * 0.14, Rs * 1.04),
        (y_stern + L * 0.34, R * 1.00),
        (y_shld,             R * 0.94),
        (y_bow - L * 0.14,   Rb * 1.48),
        (y_bow,              Rb),
    ]
    add_axial_spindle("FusiformCore", stations, sides, mats["hull"], bevel=0.04, parent=root)

    # 2. Heavy Armored Frontal Whipple Nose Collar + Central Axial Spinal Railgun
    add_axial_spindle(
        "NoseArmorCollar",
        [(y_bow - 0.55, Rb * 1.24), (y_bow + 0.05, Rb * 1.06), (y_bow + 0.18, Rb * 0.84)],
        sides, mats["armor_dark"], bevel=0.025, parent=root,
    )
    # Central recessed spinal railgun bore + twin/quad magnetic accelerator rails
    sp_len = g["spinal_protrusion"]
    rot_y90 = Matrix.Rotation(math.radians(90), 4, "X")
    add_cyl_xform(
        "SpinalBore", Rb * 0.38, Rb * 0.32, sp_len + 0.4, mats["gunmetal"],
        Matrix.Translation((0, y_bow + sp_len * 0.35, 0)) @ rot_y90, segs=20, parent=root,
    )
    add_cyl_xform(
        "SpinalMuzzleGlow", Rb * 0.24, Rb * 0.22, 0.10, mats["emissive_cyan"],
        Matrix.Translation((0, y_bow + sp_len * 0.55, 0)) @ rot_y90, segs=16, parent=root,
    )
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        m_rail = radial_frame(ang, y_bow + sp_len * 0.38, Rb * 0.52)
        add_box_xform(f"SpinalGuide_{k}", (0.09, sp_len * 1.15, 0.14), mats["armor_light"], m_rail, bevel=0.012, parent=root)

    # 3. Heavy Transverse Armored Bulkhead Collars + 360-degree Naval Rank Stripes
    n_collars = int(g["collar_count"])
    for c in range(n_collars):
        cy = y_stern + L * (0.22 + c * (0.50 / max(1, n_collars - 1))) if n_collars > 1 else 0.0
        cr = hull_radius_at_y(cy, stations)
        add_axial_spindle(
            f"ArmorCollar_{c}",
            [(cy - 0.36, cr * 1.08), (cy + 0.36, cr * 1.08)],
            sides, mats["armor_dark"], bevel=0.025, parent=root,
        )
        # Forward-most collar gets the 360-degree painted naval rank/faction stripe!
        if c == n_collars - 1:
            add_axial_spindle(
                "RankStripeRing",
                [(cy + 0.38, cr * 1.06), (cy + 0.64, cr * 1.04)],
                sides, stripe_mat, bevel=0.01, parent=root,
            )

    # 4. N-Fold Longitudinal Armored Spine Ribs + Recessed 360-deg CIC Optical Slits + RCS Blocks
    # Keep ribs flush within the full-radius hull section (y_stern+0.12*L .. y_shld) so nothing overhangs the tapered bow!
    rib_y0 = y_stern + L * 0.12
    rib_y1 = y_shld - 0.10
    rib_len = max(2.0, rib_y1 - rib_y0)
    rib_cy = (rib_y0 + rib_y1) * 0.5
    apothem_scale = math.cos(math.pi / sides)
    r_mid = hull_radius_at_y(rib_cy, stations) * apothem_scale
    rib_top_r = r_mid * 0.90 + g["rib_height"] * 0.85
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        # Main longitudinal armored spine ridge (embedded cleanly into hull flat face)
        m_rib = radial_frame(ang, rib_cy, rib_top_r - g["rib_height"] * 0.50)
        add_box_xform(
            f"ArmorSpine_{k}",
            (g["rib_width"], rib_len, g["rib_height"]),
            mats["armor_light"],
            m_rib,
            bevel=0.028,
            parent=root,
        )
        # Armored recessed CIC / sensor blister embedded flush INTO the spine (zero floating gap!)
        cic_y = rib_cy - rib_len * 0.18
        m_cic = radial_frame(ang, cic_y, rib_top_r + 0.06)
        add_box_xform(f"SensorPod_{k}", (g["rib_width"] * 1.18, 1.35, 0.24), mats["armor_dark"], m_cic, bevel=0.022, parent=root)
        # Micro cyan optical sensor slit on forward face of each radial blister
        m_slit = radial_frame(ang, cic_y + 0.68, rib_top_r + 0.08)
        add_box_xform(f"SensorSlit_{k}", (g["rib_width"] * 0.68, 0.04, 0.045), mats["emissive_cyan"], m_slit, bevel=0.0, parent=root)

        # Forward & aft zero-G RCS attitude thruster clusters (seated flush on hull apothem)
        for tag_rcs, y_rcs in (("Fwd", y_bow - L * 0.14), ("Aft", y_stern + L * 0.10)):
            r_rcs = hull_radius_at_y(y_rcs, stations) * apothem_scale
            m_rcs = radial_frame(ang + math.pi / N, y_rcs, r_rcs * 0.94)
            add_box_xform(f"RCS_{tag_rcs}_{k}", (0.20, 0.28, 0.18), mats["gunmetal"], m_rcs, bevel=0.015, parent=root)

    # 5. 360-Degree Axial Weapon Turret Rings (STRICTLY mounted on top of the armored spines — ZERO floating!)
    n_rings = int(g["turret_rings"])
    n_barrels = int(g["barrels_per_turret"])
    t_y0 = rib_cy + rib_len * 0.04
    t_y1 = rib_y1 - 0.55
    for r_idx in range(n_rings):
        rf = r_idx / max(1, n_rings - 1) if n_rings > 1 else 0.5
        ty = t_y0 + rf * (t_y1 - t_y0)
        for k in range(N):
            ang = (2.0 * math.pi * k) / N
            # Armored turret barbette embedded 0.06m INTO the spine (guaranteed solid contact)
            m_barb = radial_frame(ang, ty, rib_top_r + 0.04)
            add_cyl_xform(f"RadBarb_{r_idx}_{k}", 0.24, 0.22, 0.20, mats["armor_dark"], m_barb, segs=16, parent=root)
            # Low-profile beveled turret housing seated directly onto barbette
            m_tur = radial_frame(ang, ty - 0.04, rib_top_r + 0.19)
            add_box_xform(f"RadTurret_{r_idx}_{k}", (0.44, 0.58, 0.22), mats["armor_light"], m_tur, bevel=0.025, parent=root)
            # Horizontal railgun barrels pointing strictly along ship +Y!
            b_sp = 0.11 if n_barrels == 3 else 0.15
            for b in range(n_barrels):
                bx = (b - (n_barrels - 1) * 0.5) * b_sp
                m_bar = radial_frame(ang, ty + 0.24 + g["barrel_len"] * 0.5, rib_top_r + 0.21) @ Matrix.Translation((bx, 0, 0)) @ rot_y90
                add_cyl_xform(f"RadBarrel_{r_idx}_{k}_{b}", 0.026, 0.022, g["barrel_len"], mats["gunmetal"], m_bar, segs=12, parent=root)

    # 6. Offset 45-deg Cruciform Thermal Radiator Fins + Radial Propellant Tanks + VLS Missile Cells
    rad_y = L * g["rad_pos"]
    rad_r = hull_radius_at_y(rad_y, stations)
    n_ribs = int(g["rad_ribs"])
    for k in range(N):
        ang = (2.0 * math.pi * k) / N + math.pi / N  # offset 45 deg from weapon spines!

        # Cruciform thermal radiator fin with structural frame & dark cooling louvers
        m_fin_root = radial_frame(ang, rad_y, rad_r * 0.90 + g["rad_span"] * 0.5)
        add_box_xform(
            f"RadFrame_{k}",
            (0.08, g["rad_chord"], g["rad_span"]),
            mats["armor_dark"],
            m_fin_root,
            bevel=0.012,
            parent=root,
        )
        # Leading & trailing structural radiator spars
        m_spar_f = radial_frame(ang, rad_y + g["rad_chord"] * 0.48, rad_r * 0.90 + g["rad_span"] * 0.5)
        add_box_xform(f"RadSparF_{k}", (0.14, 0.14, g["rad_span"] * 1.02), mats["armor_light"], m_spar_f, bevel=0.012, parent=root)
        for ri in range(n_ribs):
            rf = (ri + 0.5) / n_ribs
            rz = rad_r * 0.94 + rf * g["rad_span"] * 0.92
            m_louver = radial_frame(ang, rad_y - rf * g["rad_sweep"] * 0.25, rz)
            add_box_xform(f"RadLouver_{k}_{ri}", (0.12, g["rad_chord"] * (0.90 - rf * 0.12), 0.04), mats["gunmetal"], m_louver, bevel=0.0, parent=root)

        # Recessed VLS missile / drone launch pod forward of each radiator fin
        vls_y = L * 0.02
        r_vls = hull_radius_at_y(vls_y, stations)
        m_vls = radial_frame(ang, vls_y, r_vls * 0.94)
        add_box_xform(f"VLSPod_{k}", (0.42, 1.55, 0.22), mats["armor_dark"], m_vls, bevel=0.02, parent=root)
        # Warm amber recessed drone/VLS bay status slit
        m_vls_g = radial_frame(ang, vls_y, r_vls * 0.94 + 0.115)
        add_box_xform(f"VLSGlow_{k}", (0.08, 1.10, 0.02), mats["emissive_amber"], m_vls_g, bevel=0.0, parent=root)

        # Cylindrical armored propellant tank nestled in aft radial bay
        tk_y = y_stern + g["tank_len"] * 0.58 + 0.20
        r_tk = hull_radius_at_y(tk_y, stations)
        m_tk = radial_frame(ang, tk_y, r_tk * 0.88 + g["tank_radius"] * 0.45) @ rot_y90
        add_cyl_xform(f"PropTank_{k}", g["tank_radius"], g["tank_radius"], g["tank_len"], mats["armor_light"], m_tk, segs=20, parent=root)
        for dy in (-g["tank_len"] * 0.30, g["tank_len"] * 0.30):
            m_band = radial_frame(ang, tk_y + dy, r_tk * 0.88 + g["tank_radius"] * 0.45) @ rot_y90
            add_cyl_xform(f"TankBand_{k}_{dy}", g["tank_radius"] * 1.08, g["tank_radius"] * 1.08, 0.10, mats["armor_dark"], m_band, segs=20, parent=root)

    # 7. Symmetrical Centerline Axial Fusion Drive Cluster (Stern = -Y)
    er = g["engine_radius"]
    elen = g["engine_len"]
    # Armored stern thrust bulkhead
    add_axial_spindle(
        "SternThrustBlock",
        [(y_stern - 0.32, Rs * 0.86), (y_stern + 0.10, Rs * 0.92)],
        sides, mats["armor_dark"], bevel=0.03, parent=root,
    )

    eng_list = []
    if int(g["center_engine"]) == 1:
        eng_list.append((0.0, 0.0, er * 1.18))
    ring_r = Rs * 0.56
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        eng_list.append((ring_r * math.sin(ang), ring_r * math.cos(ang), er * 0.88))

    for ei, (ex, ez, rad) in enumerate(eng_list):
        m_col = Matrix.Translation((ex, y_stern - elen * 0.28, ez)) @ rot_y90
        add_cyl_xform(f"EngCollar_{ei}", rad * 0.92, rad * 1.04, elen * 0.52, mats["armor_dark"], m_col, segs=24, parent=root)
        m_bell = Matrix.Translation((ex, y_stern - elen * 0.72, ez)) @ rot_y90
        add_cyl_xform(f"EngBell_{ei}", rad * 1.12, rad * 0.82, elen * 0.66, mats["gunmetal"], m_bell, segs=24, parent=root)
        m_ring = Matrix.Translation((ex, y_stern - elen * 0.62, ez)) @ rot_y90
        add_cyl_xform(f"EngRing_{ei}", rad * 1.05, rad * 1.05, 0.07, mats["armor_light"], m_ring, segs=24, parent=root)
        m_thr = Matrix.Translation((ex, y_stern - elen * 1.02, ez)) @ rot_y90
        add_cyl_xform(f"EngThroat_{ei}", rad * 0.84, rad * 0.72, 0.08, mats["nozzle_dark"], m_thr, segs=20, parent=root)

    # Rotate so bow (+Y in Blender) maps to +Z in glTF/SI-Stars
    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return root


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=Path, required=True)
    ap.add_argument("--gen", type=int, default=3)
    ap.add_argument("--count", type=int, default=6)
    ap.add_argument("--seed", type=int, default=300)
    ap.add_argument("--parent-genome", type=Path, default=None)
    args = ap.parse_args()

    args.out_dir.mkdir(parents=True, exist_ok=True)
    parent = json.loads(args.parent_genome.read_text()) if args.parent_genome else dict(AXIAL_BASE_GENOME)

    renders = []
    for i in range(args.count):
        g = dict(parent) if (i == 0 and args.parent_genome is None) else mutate_axial(parent, seed=args.seed + i * 41)
        tag = f"gen{args.gen:02d}_v{i}"
        vdir = args.out_dir / tag
        vdir.mkdir(parents=True, exist_ok=True)
        (vdir / "genome.json").write_text(json.dumps(g, indent=2))

        bpy.ops.wm.read_factory_settings(use_empty=True)
        tex_paths = build_hull_panel_textures(vdir / "tex", g["hull_darkness"], g["hull_hue"], seed=args.seed + i)
        mats = make_materials(tex_paths, g)
        build_axial_dreadnought(g, mats)

        glb_path = vdir / f"{tag}.glb"
        bpy.ops.export_scene.gltf(filepath=str(glb_path), export_format="GLB")
        png_path = vdir / f"{tag}.png"
        render_hero_view(png_path, g["hull_len"])

        label = f"{tag} | {g['hull_sides']}s TR{g['turret_rings']}x{g['barrels_per_turret']} R{g['rad_span']:.1f}"
        renders.append((label, png_path))
        print(f"BUILT {tag}: glb={glb_path.stat().st_size/1e3:.0f}KB", flush=True)

    stitch_contact_sheet(renders, args.out_dir / f"gen{args.gen:02d}_contact_sheet.png")
    os._exit(0)


if __name__ == "__main__":
    main()
