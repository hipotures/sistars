#!/usr/bin/env python3
"""
SI-Stars 6-Race Zero-G Battleship Showcase Generator (Blender bpy 4.5 LTS).

Generates 6 structurally distinct zero-G warship architectures (one per classic SI-Stars race):
  1. humanoids    - 4-fold (90 deg) axial titanium dreadnought (The Expanse / naval hard-SF)
  2. rabbitoids   - 3-fold (120 deg) ultra-sleek silver-pearl dart with swept thermal sails
  3. insectoids   - 3-fold (120 deg) segmented bronze-olive carapace with forward mandible prongs
  4. nucleids     - Heavy brutalist 4-fold isotope dreadnought with armored containment spheres
  5. silicanoids  - Faceted obsidian crystal prism monolith with molten amber energy seams
  6. antethereals - Armored zero-G sphere + axial lance encircled by concentric brass stabilizer rings
"""

import argparse
import json
import math
import os
import sys
from pathlib import Path

import bpy
import bmesh
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ship_evo import (
    assign_mat_and_uv,
    build_hull_panel_textures,
    hsv_to_rgb,
    make_materials,
    render_hero_view,
    stitch_contact_sheet,
)
from ship_evo_axial import (
    AXIAL_BASE_GENOME,
    add_axial_spindle,
    add_box_xform,
    add_cyl_xform,
    build_axial_dreadnought,
    hull_radius_at_y,
    radial_frame,
)


def make_solid_pbr(name, rgb, metallic, roughness, emission_rgb=None, emission_strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    bsdf.inputs["Base Color"].default_value = (*rgb, 1.0)
    bsdf.inputs["Metallic"].default_value = metallic
    bsdf.inputs["Roughness"].default_value = min(0.98, roughness)
    if emission_rgb is not None and emission_strength > 0.0:
        bsdf.inputs["Emission Color"].default_value = (*emission_rgb, 1.0)
        bsdf.inputs["Emission Strength"].default_value = emission_strength
    return mat


def add_sphere_xform(name, radius, mat, matrix: Matrix, segs=24, rings=16, smooth=True, parent=None):
    bm = bmesh.new()
    bmesh.ops.create_uvsphere(bm, u_segments=segs, v_segments=rings, radius=radius)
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
            p.use_smooth = True
    return obj


def add_torus_xform(name, major_r, minor_r, mat, matrix: Matrix, major_segs=36, minor_segs=14, smooth=True, parent=None):
    bm = bmesh.new()
    ring_verts = []
    for i in range(major_segs):
        theta = (2.0 * math.pi * i) / major_segs
        ct, st = math.cos(theta), math.sin(theta)
        sub = []
        for j in range(minor_segs):
            phi = (2.0 * math.pi * j) / minor_segs
            r = major_r + minor_r * math.cos(phi)
            z = minor_r * math.sin(phi)
            sub.append(bm.verts.new((r * ct, r * st, z)))
        ring_verts.append(sub)
    for i in range(major_segs):
        inext = (i + 1) % major_segs
        for j in range(minor_segs):
            jnext = (j + 1) % minor_segs
            bm.faces.new((ring_verts[i][j], ring_verts[inext][j], ring_verts[inext][jnext], ring_verts[i][jnext]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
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
            p.use_smooth = True
    return obj


# ---------------------------------------------------------------------------
# 1. Humanoids (4-fold axial titanium dreadnought)
# ---------------------------------------------------------------------------
def build_humanoids(vdir: Path):
    g = dict(AXIAL_BASE_GENOME)
    g.update({"hull_sides": 12, "turret_rings": 2, "barrels_per_turret": 2, "stripe_hue": 0.01, "hull_darkness": 0.27})
    tex = build_hull_panel_textures(vdir / "tex", g["hull_darkness"], g["hull_hue"], seed=304)
    mats = make_materials(tex, g)
    build_axial_dreadnought(g, mats)
    return g["hull_len"]


# ---------------------------------------------------------------------------
# 2. Rabbitoids (3-fold ultra-sleek silver-pearl dart + swept emerald sails)
# ---------------------------------------------------------------------------
def build_rabbitoids(vdir: Path):
    root = bpy.data.objects.new("RabbitoidsRoot", None)
    bpy.context.collection.objects.link(root)

    tex = build_hull_panel_textures(vdir / "tex", 0.56, 0.56, seed=401)
    g_mat = {"hull_darkness": 0.56, "hull_hue": 0.56, "gold_accent": 0.85, "emissive_hue": 0.39}
    mats = make_materials(tex, g_mat)
    pearl = mats["hull"]
    trim = mats["armor_dark"]
    chrome = make_solid_pbr("SilverChrome", (0.78, 0.82, 0.86), 0.94, 0.22)
    em_green = make_solid_pbr("EmeraldGlow", (0.15, 1.0, 0.55), 0.1, 0.2, (0.12, 1.0, 0.52), 4.8)

    L = 15.2
    stations = [
        (-L * 0.50, 0.72),
        (-L * 0.32, 0.96),
        (-L * 0.05, 1.04),
        (L * 0.22,  0.76),
        (L * 0.40,  0.34),
        (L * 0.50,  0.12),
    ]
    add_axial_spindle("DartHull", stations, 6, pearl, bevel=0.03, parent=root)

    rot_y90 = Matrix.Rotation(math.radians(90), 4, "X")
    # Forward needle sensor lance
    add_cyl_xform("BowLance", 0.10, 0.03, 1.8, chrome, Matrix.Translation((0, L * 0.50 + 0.75, 0)) @ rot_y90, segs=12, parent=root)

    # 3-fold (120 deg) swept thermal/magnetic sail fins + sleek weapon nacelles + emerald strips
    N = 3
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        # Swept-back streamlined sail pylon
        m_sail = radial_frame(ang, -L * 0.18, 1.85) @ Matrix.Rotation(math.radians(-18), 4, "X")
        add_box_xform(f"SweptSail_{k}", (0.07, 4.6, 2.35), pearl, m_sail, bevel=0.018, parent=root)
        # Leading edge chrome spar + glowing emerald energy conduit
        m_lead = radial_frame(ang, -L * 0.18 + 2.15, 1.75) @ Matrix.Rotation(math.radians(-18), 4, "X")
        add_box_xform(f"SailEdge_{k}", (0.11, 0.18, 2.35), chrome, m_lead, bevel=0.01, parent=root)
        m_conduit = radial_frame(ang, -L * 0.18 + 1.60, 1.80) @ Matrix.Rotation(math.radians(-18), 4, "X")
        add_box_xform(f"EmeraldStrip_{k}", (0.10, 0.08, 2.05), em_green, m_conduit, bevel=0.0, parent=root)

        # Forward streamlined autocannon pod embedded flush along 3-fold spine
        m_pod = radial_frame(ang, L * 0.14, 0.84)
        add_box_xform(f"GunPod_{k}", (0.26, 2.4, 0.28), trim, m_pod, bevel=0.02, parent=root)
        m_bar = radial_frame(ang, L * 0.14 + 1.65, 0.86) @ rot_y90
        add_cyl_xform(f"GunBarrel_{k}", 0.032, 0.024, 1.45, chrome, m_bar, segs=12, parent=root)

        # 3 streamlined ion drive nacelles at stern
        eng_ang = ang + math.pi / 3.0
        ex, ez = 0.52 * math.sin(eng_ang), 0.52 * math.cos(eng_ang)
        add_cyl_xform(f"IonNacelle_{k}", 0.34, 0.24, 1.8, trim, Matrix.Translation((ex, -L * 0.50 - 0.55, ez)) @ rot_y90, segs=20, parent=root)
        add_cyl_xform(f"IonGlow_{k}", 0.22, 0.20, 0.08, em_green, Matrix.Translation((ex, -L * 0.50 - 1.45, ez)) @ rot_y90, segs=16, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


# ---------------------------------------------------------------------------
# 3. Insectoids (3-fold segmented bronze-olive chitin carapace + forward mandibles)
# ---------------------------------------------------------------------------
def build_insectoids(vdir: Path):
    root = bpy.data.objects.new("InsectoidsRoot", None)
    bpy.context.collection.objects.link(root)

    tex = build_hull_panel_textures(vdir / "tex", 0.19, 0.11, seed=502)
    g_mat = {"hull_darkness": 0.19, "hull_hue": 0.11, "gold_accent": 0.65, "emissive_hue": 0.0}
    mats = make_materials(tex, g_mat)
    chitin = mats["hull"]
    chitin_dark = make_solid_pbr("ChitinDark", (0.10, 0.11, 0.07), 0.72, 0.36)
    bronze = make_solid_pbr("ChitinBronze", (0.28, 0.22, 0.11), 0.82, 0.32)
    em_red = make_solid_pbr("CrimsonBio", (1.0, 0.12, 0.08), 0.1, 0.2, (1.0, 0.10, 0.06), 5.0)

    L = 13.0
    # Segmented overlapping carapace plates (7 overlapping tapered rings like an armored thorax!)
    add_axial_spindle("InnerSpine", [(-L * 0.48, 0.72), (0.0, 1.05), (L * 0.35, 0.78)], 6, chitin_dark, bevel=0.02, parent=root)
    seg_radii = [0.95, 1.24, 1.44, 1.50, 1.38, 1.18, 0.92]
    for si, sr in enumerate(seg_radii):
        sy = -L * 0.42 + si * (L * 0.72 / (len(seg_radii) - 1))
        add_axial_spindle(
            f"CarapaceSeg_{si}",
            [(sy - 0.62, sr * 0.86), (sy + 0.10, sr * 1.06), (sy + 0.56, sr * 0.78)],
            6, chitin if si % 2 == 0 else bronze, bevel=0.03, parent=root,
        )

    rot_y90 = Matrix.Rotation(math.radians(90), 4, "X")
    # Glowing crimson bio-plasma maw recessed at the bow
    add_sphere_xform("BioMawCore", 0.52, em_red, Matrix.Translation((0, L * 0.32, 0)), segs=18, rings=12, parent=root)

    # 3-fold (120 deg) predatory forward mandibles + dorsal ribbed spines + rear thruster pods
    N = 3
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        # Heavy base mandible arm sweeping outward then curving inward like pincers
        m_m1 = radial_frame(ang, L * 0.34, 1.05) @ Matrix.Rotation(math.radians(16), 4, "X")
        add_box_xform(f"MandibleBase_{k}", (0.36, 2.35, 0.42), bronze, m_m1, bevel=0.03, parent=root)
        m_m2 = radial_frame(ang, L * 0.50, 0.92) @ Matrix.Rotation(math.radians(-22), 4, "X")
        add_box_xform(f"MandibleTip_{k}", (0.24, 2.15, 0.28), chitin_dark, m_m2, bevel=0.025, parent=root)
        # Crimson glowing vent strip inside each mandible
        m_mg = radial_frame(ang, L * 0.36, 0.82)
        add_box_xform(f"MandibleGlow_{k}", (0.10, 1.25, 0.08), em_red, m_mg, bevel=0.0, parent=root)

        # 3 armored lateral carapace wings/claws sweeping aft
        m_wing = radial_frame(ang + math.pi / 3.0, -L * 0.14, 1.75) @ Matrix.Rotation(math.radians(-24), 4, "X")
        add_box_xform(f"ChitinWing_{k}", (0.22, 3.6, 1.35), chitin_dark, m_wing, bevel=0.03, parent=root)
        m_wrib = radial_frame(ang + math.pi / 3.0, -L * 0.14, 2.25) @ Matrix.Rotation(math.radians(-24), 4, "X")
        add_box_xform(f"ChitinSpine_{k}", (0.14, 3.2, 0.25), bronze, m_wrib, bevel=0.015, parent=root)

        # 3 heavy rear bio-thruster bells
        ex, ez = 0.65 * math.sin(ang), 0.65 * math.cos(ang)
        add_cyl_xform(f"BugEngine_{k}", 0.44, 0.32, 1.25, chitin_dark, Matrix.Translation((ex, -L * 0.48 - 0.45, ez)) @ rot_y90, segs=18, parent=root)
        add_cyl_xform(f"BugThroat_{k}", 0.30, 0.24, 0.08, em_red, Matrix.Translation((ex, -L * 0.48 - 1.06, ez)) @ rot_y90, segs=16, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


# ---------------------------------------------------------------------------
# 4. Nucleids (Heavy brutalist isotope dreadnought + 4 armored containment spheres)
# ---------------------------------------------------------------------------
def build_nucleids(vdir: Path):
    root = bpy.data.objects.new("NucleidsRoot", None)
    bpy.context.collection.objects.link(root)

    tex = build_hull_panel_textures(vdir / "tex", 0.22, 0.26, seed=603)
    g_mat = {"hull_darkness": 0.22, "hull_hue": 0.26, "gold_accent": 0.75, "emissive_hue": 0.28}
    mats = make_materials(tex, g_mat)
    steel = mats["hull"]
    dark = mats["armor_dark"]
    hazard = make_solid_pbr("HazardYellow", (0.76, 0.56, 0.08), 0.42, 0.48)
    em_nuc = make_solid_pbr("NuclearGlow", (0.45, 1.0, 0.18), 0.1, 0.2, (0.42, 1.0, 0.15), 5.2)

    L = 11.4
    stations = [
        (-L * 0.50, 1.48),
        (-L * 0.18, 1.68),
        (L * 0.22,  1.58),
        (L * 0.42,  1.15),
        (L * 0.50,  0.82),
    ]
    add_axial_spindle("ReactorCore", stations, 8, steel, bevel=0.045, parent=root)

    # 3 massive heavy radiation-shield bulkhead collars
    for ci, cy in enumerate((-L * 0.32, 0.0, L * 0.28)):
        add_axial_spindle(f"RadShield_{ci}", [(cy - 0.52, 1.88), (cy + 0.52, 1.88)], 8, dark, bevel=0.035, parent=root)
        if ci == 2:
            add_axial_spindle("HazardRing", [(cy + 0.54, 1.82), (cy + 0.78, 1.76)], 8, hazard, bevel=0.015, parent=root)

    rot_y90 = Matrix.Rotation(math.radians(90), 4, "X")
    # 4 huge armored spherical isotope containment pods nested into midship cradles (4-fold 90 deg!)
    for k in range(4):
        ang = (2.0 * math.pi * k) / 4 + math.pi / 4.0
        # Spherical isotope tank seated firmly into hull waist
        m_sph = radial_frame(ang, -L * 0.14, 1.78)
        add_sphere_xform(f"IsotopeSphere_{k}", 0.88, dark, m_sph, segs=22, rings=14, parent=root)
        # Equatorial glowing nuclear status ring around each sphere
        add_torus_xform(f"SphereBand_{k}", 0.89, 0.07, em_nuc, m_sph, major_segs=28, minor_segs=10, parent=root)
        # Heavy cradle clamp collar anchoring sphere to hull
        m_clamp = radial_frame(ang, -L * 0.14, 1.40)
        add_box_xform(f"SphereCradle_{k}", (0.52, 1.85, 0.72), steel, m_clamp, bevel=0.03, parent=root)

        # 4 heavy cardinal twin-cannon siege batteries at 0/90/180/270 deg
        gang = (2.0 * math.pi * k) / 4
        m_tur = radial_frame(gang, L * 0.14, 1.78)
        add_box_xform(f"SiegeTurret_{k}", (0.68, 1.25, 0.42), dark, m_tur, bevel=0.03, parent=root)
        for bx in (-0.18, 0.18):
            m_b = radial_frame(gang, L * 0.14 + 1.15, 1.80) @ Matrix.Translation((bx, 0, 0)) @ rot_y90
            add_cyl_xform(f"SiegeBarrel_{k}_{bx}", 0.065, 0.055, 1.35, mats["gunmetal"], m_b, segs=12, parent=root)

        # 4 massive industrial fusion thruster bells
        ex, ez = 0.85 * math.sin(gang), 0.85 * math.cos(gang)
        add_cyl_xform(f"NucBell_{k}", 0.58, 0.44, 1.35, mats["gunmetal"], Matrix.Translation((ex, -L * 0.50 - 0.55, ez)) @ rot_y90, segs=22, parent=root)
        add_cyl_xform(f"NucGlow_{k}", 0.42, 0.36, 0.08, em_nuc, Matrix.Translation((ex, -L * 0.50 - 1.22, ez)) @ rot_y90, segs=18, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


# ---------------------------------------------------------------------------
# 5. Silicanoids (Multi-crystal hexagonal obsidian geode warship + molten amber core)
# ---------------------------------------------------------------------------
def build_silicanoids(vdir: Path):
    root = bpy.data.objects.new("SilicanoidsRoot", None)
    bpy.context.collection.objects.link(root)

    tex = build_hull_panel_textures(vdir / "tex", 0.08, 0.68, seed=704)
    g_mat = {"hull_darkness": 0.08, "hull_hue": 0.68, "gold_accent": 0.85, "emissive_hue": 0.07}
    mats = make_materials(tex, g_mat)
    obsidian = make_solid_pbr("ObsidianGlass", (0.04, 0.045, 0.06), 0.48, 0.16)
    basalt = mats["hull"]
    quartz = make_solid_pbr("SmokyQuartz", (0.14, 0.13, 0.18), 0.62, 0.22)
    em_amber = make_solid_pbr("MoltenCrystal", (1.0, 0.40, 0.05), 0.1, 0.15, (1.0, 0.36, 0.03), 6.0)

    L = 13.8
    # Inner glowing molten magma crystal core running through the spine
    add_axial_spindle(
        "MagmaCore",
        [(-L * 0.44, 0.45), (-L * 0.15, 0.96), (L * 0.18, 0.88), (L * 0.42, 0.26)],
        6, em_amber, bevel=0.0, parent=root,
    )

    # Outer 6-sided faceted obsidian hull split into 3 stepped armored crystal segments (leaving glowing fissures!)
    hull_segs = [
        (-L * 0.46, -L * 0.20, 0.85, 1.48, 1.56),
        (-L * 0.16,  L * 0.14, 1.62, 1.78, 1.48),
        ( L * 0.18,  L * 0.46, 1.38, 0.92, 0.18),
    ]
    for si, (y0, y1, r0, rm, r1) in enumerate(hull_segs):
        ym = (y0 + y1) * 0.5
        add_axial_spindle(
            f"ObsidianHullSeg_{si}",
            [(y0, r0), (ym, rm), (y1, r1)],
            6, basalt if si == 1 else obsidian, bevel=0.0, parent=root,
        )

    # 3-fold (120 deg) layered crystalline geode cluster — 3 tiers of hexagonal crystal spires!
    for k in range(3):
        ang = (2.0 * math.pi * k) / 3.0
        # Tier A: massive aft swept obsidian crystal wing-spire + twin flanking daughter crystals
        m_main = radial_frame(ang, -L * 0.16, 1.85) @ Matrix.Rotation(math.radians(-28), 4, "X")
        sh_main = add_axial_spindle(
            f"GeodeMain_{k}",
            [(-2.4, 0.10), (-0.8, 0.62), (1.4, 0.42), (2.8, 0.04)],
            6, obsidian, bevel=0.0, parent=root,
        )
        sh_main.matrix_basis = m_main

        for side_s, y_off, r_off, tilt_z in ((-1, -0.55, 1.55, -18), (1, 0.45, 1.62, 18)):
            m_sub = (
                radial_frame(ang + math.radians(tilt_z), -L * 0.16 + y_off, r_off)
                @ Matrix.Rotation(math.radians(-34), 4, "X")
            )
            sh_sub = add_axial_spindle(
                f"GeodeSub_{k}_{side_s}",
                [(-1.6, 0.06), (-0.2, 0.38), (1.7, 0.03)],
                6, quartz, bevel=0.0, parent=root,
            )
            sh_sub.matrix_basis = m_sub

        # Tier B: midship crystalline armor ridge + glowing amber vein shard
        m_mid = radial_frame(ang + math.pi / 3.0, L * 0.02, 1.58) @ Matrix.Rotation(math.radians(-14), 4, "X")
        sh_mid = add_axial_spindle(
            f"MidPrism_{k}",
            [(-1.9, 0.08), (0.0, 0.46), (1.8, 0.06)],
            6, basalt, bevel=0.0, parent=root,
        )
        sh_mid.matrix_basis = m_mid
        m_vein = radial_frame(ang + math.pi / 3.0, L * 0.02, 1.42) @ Matrix.Rotation(math.radians(-14), 4, "X")
        sh_vein = add_axial_spindle(
            f"AmberVein_{k}",
            [(-1.3, 0.04), (0.0, 0.18), (1.2, 0.03)],
            6, em_amber, bevel=0.0, parent=root,
        )
        sh_vein.matrix_basis = m_vein

        # Tier C: 3 forward crystal focusing lances framing the glowing bow aperture
        m_bow = radial_frame(ang, L * 0.34, 0.86) @ Matrix.Rotation(math.radians(10), 4, "X")
        sh_bow = add_axial_spindle(
            f"BowCrystalLance_{k}",
            [(-1.4, 0.08), (0.0, 0.34), (2.2, 0.03)],
            6, quartz, bevel=0.0, parent=root,
        )
        sh_bow.matrix_basis = m_bow

    # Stern 6-petal crystalline resonance crown around molten amber drive core
    add_sphere_xform("SternMagmaDrive", 0.72, em_amber, Matrix.Translation((0, -L * 0.46, 0)), segs=18, rings=12, parent=root)
    for p in range(6):
        ang = (2.0 * math.pi * p) / 6.0
        m_pet = radial_frame(ang, -L * 0.44, 1.02) @ Matrix.Rotation(math.radians(-22), 4, "X")
        sh_pet = add_axial_spindle(
            f"SternPetal_{p}",
            [(-1.2, 0.04), (0.0, 0.28), (1.1, 0.06)],
            4, obsidian, bevel=0.0, parent=root,
        )
        sh_pet.matrix_basis = m_pet

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


# ---------------------------------------------------------------------------
# 6. Antethereals (Armored zero-G sphere + axial lance + concentric brass rings!)
# ---------------------------------------------------------------------------
def build_antethereals(vdir: Path):
    root = bpy.data.objects.new("AntetherealsRoot", None)
    bpy.context.collection.objects.link(root)

    tex = build_hull_panel_textures(vdir / "tex", 0.14, 0.62, seed=805)
    g_mat = {"hull_darkness": 0.14, "hull_hue": 0.62, "gold_accent": 0.90, "emissive_hue": 0.56}
    mats = make_materials(tex, g_mat)
    navy = mats["hull"]
    brass = make_solid_pbr("AncientBrass", (0.58, 0.44, 0.18), 0.92, 0.26)
    em_azure = make_solid_pbr("AzureAether", (0.20, 0.80, 1.0), 0.1, 0.15, (0.18, 0.78, 1.0), 5.5)

    L = 12.6
    # Central armored geodesic zero-G sphere!
    add_sphere_xform("AetherSphere", 2.05, navy, Matrix.Identity(4), segs=32, rings=20, smooth=True, parent=root)
    # Equatorial glowing azure trench + brass collar around the sphere
    rot_y90 = Matrix.Rotation(math.radians(90), 4, "X")
    add_torus_xform("SphereBeltBrass", 2.06, 0.14, brass, rot_y90, major_segs=40, minor_segs=14, parent=root)
    add_torus_xform("SphereBeltGlow", 2.08, 0.055, em_azure, rot_y90, major_segs=40, minor_segs=10, parent=root)

    # Slim tapered axial spindle piercing the sphere (bow emitter + stern drive cone)
    add_axial_spindle(
        "AxialSpindle",
        [(-L * 0.46, 0.42), (-2.1, 0.95), (0.0, 1.10), (2.1, 0.95), (L * 0.48, 0.18)],
        12, navy, bevel=0.02, parent=root,
    )
    add_cyl_xform("BowAetherEmitter", 0.22, 0.08, 0.75, em_azure, Matrix.Translation((0, L * 0.48 + 0.30, 0)) @ rot_y90, segs=18, parent=root)
    add_cyl_xform("SternAetherDrive", 0.62, 0.38, 0.95, brass, Matrix.Translation((0, -L * 0.46 - 0.35, 0)) @ rot_y90, segs=24, parent=root)
    add_cyl_xform("SternAetherGlow", 0.46, 0.34, 0.10, em_azure, Matrix.Translation((0, -L * 0.46 - 0.82, 0)) @ rot_y90, segs=20, parent=root)

    # Outer concentric armored stabilizer ring (perpendicular to thrust axis) braced by 4 structural brass struts
    add_torus_xform("OuterRingMain", 3.35, 0.20, navy, rot_y90, major_segs=48, minor_segs=14, parent=root)
    add_torus_xform("OuterRingTrim", 3.52, 0.06, brass, rot_y90, major_segs=48, minor_segs=10, parent=root)
    add_torus_xform("OuterRingGlow", 3.16, 0.045, em_azure, rot_y90, major_segs=48, minor_segs=10, parent=root)

    # Secondary tilted gyroscopic inner ring
    tilt = rot_y90 @ Matrix.Rotation(math.radians(32), 4, "X")
    add_torus_xform("InnerGyroRing", 2.70, 0.11, brass, tilt, major_segs=40, minor_segs=12, parent=root)

    # 4 radial structural struts physically anchoring OuterRingMain to AetherSphere (zero floating!)
    for k in range(4):
        ang = (2.0 * math.pi * k) / 4
        m_strut = radial_frame(ang, 0.0, 2.65)
        add_box_xform(f"RingStrut_{k}", (0.24, 0.38, 1.45), brass, m_strut, bevel=0.02, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


RACE_BUILDERS = [
    ("humanoids",    "1. Humanoids (4-fold Axial)",      build_humanoids),
    ("rabbitoids",   "2. Rabbitoids (3-fold Dart)",      build_rabbitoids),
    ("insectoids",   "3. Insectoids (3-fold Carapace)",  build_insectoids),
    ("nucleids",     "4. Nucleids (Isotope Spheres)",    build_nucleids),
    ("silicanoids",  "5. Silicanoids (Obsidian Prism)",  build_silicanoids),
    ("antethereals", "6. Antethereals (Sphere + Rings)", build_antethereals),
]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=Path, required=True)
    args = ap.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)

    renders = []
    for slug, label, builder in RACE_BUILDERS:
        vdir = args.out_dir / slug
        vdir.mkdir(parents=True, exist_ok=True)
        bpy.ops.wm.read_factory_settings(use_empty=True)
        hull_len = builder(vdir)
        glb_path = vdir / "battleship.glb"
        bpy.ops.export_scene.gltf(filepath=str(glb_path), export_format="GLB")
        png_path = vdir / "battleship.png"
        render_hero_view(png_path, hull_len)
        renders.append((label, png_path))
        print(f"BUILT {slug}: glb={glb_path.stat().st_size/1e3:.0f}KB", flush=True)

    stitch_contact_sheet(renders, args.out_dir / "races_01_contact_sheet.png")
    os._exit(0)


if __name__ == "__main__":
    main()
