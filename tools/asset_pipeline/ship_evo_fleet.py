#!/usr/bin/env python3
"""
SI-Stars Complete 6-Race x 4-Class Zero-G Fleet Generator (Blender bpy 4.5 LTS).

Generates 24 distinct, race-authentic zero-G PBR spacecraft:
  Classes: cruiser, bomber, freight, col
  Races:   humanoids, rabbitoids, insectoids, nucleids, silicanoids, antethereals

Each race retains its exact zero-G architectural DNA, symmetry, materials, and
emissive language while each class has an unmistakable functional silhouette:
  - cruiser : sleek fast-strike axial warship (high speed, forward lance, 1 turret ring)
  - bomber  : compact heavily armored siege platform (thick bow shield, radial ordnance pods)
  - freight : long industrial truss spine carrying race-styled modular cargo containers
  - col     : colony ark with rotating centrifuge habitat rings/discs + forward cryo dome
"""

import argparse
import math
import os
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, str(Path(__file__).resolve().parent))
from ship_evo import (
    build_hull_panel_textures,
    hsv_to_rgb,
    make_materials,
    render_hero_view,
    stitch_contact_sheet,
)
from ship_evo_axial import (
    add_axial_spindle,
    add_box_xform,
    add_cyl_xform,
    radial_frame,
)
from ship_evo_races import (
    add_sphere_xform,
    add_torus_xform,
    make_solid_pbr,
)


RACE_PALETTES = {
    "humanoids": {
        "label": "Humanoids",
        "sym": 4, "sides": 12, "bevel": 0.03,
        "darkness": 0.27, "hue": 0.58, "em_hue": 0.54,
        "accent_rgb": (0.42, 0.08, 0.06), "accent_met": 0.45,
        "em_rgb": (0.20, 0.85, 1.0), "em2_rgb": (1.0, 0.58, 0.14),
        "seed": 1101,
    },
    "rabbitoids": {
        "label": "Rabbitoids",
        "sym": 3, "sides": 6, "bevel": 0.025,
        "darkness": 0.56, "hue": 0.56, "em_hue": 0.39,
        "accent_rgb": (0.78, 0.82, 0.86), "accent_met": 0.94,
        "em_rgb": (0.12, 1.0, 0.52), "em2_rgb": (0.35, 1.0, 0.72),
        "seed": 1202,
    },
    "insectoids": {
        "label": "Insectoids",
        "sym": 3, "sides": 6, "bevel": 0.025,
        "darkness": 0.19, "hue": 0.11, "em_hue": 0.0,
        "accent_rgb": (0.28, 0.22, 0.11), "accent_met": 0.82,
        "em_rgb": (1.0, 0.12, 0.08), "em2_rgb": (1.0, 0.32, 0.08),
        "seed": 1303,
    },
    "nucleids": {
        "label": "Nucleids",
        "sym": 4, "sides": 8, "bevel": 0.035,
        "darkness": 0.22, "hue": 0.26, "em_hue": 0.28,
        "accent_rgb": (0.76, 0.56, 0.08), "accent_met": 0.45,
        "em_rgb": (0.42, 1.0, 0.15), "em2_rgb": (0.85, 1.0, 0.20),
        "seed": 1404,
    },
    "silicanoids": {
        "label": "Silicanoids",
        "sym": 3, "sides": 6, "bevel": 0.0,
        "darkness": 0.08, "hue": 0.68, "em_hue": 0.07,
        "accent_rgb": (0.14, 0.13, 0.18), "accent_met": 0.62,
        "em_rgb": (1.0, 0.38, 0.04), "em2_rgb": (1.0, 0.62, 0.12),
        "seed": 1505,
    },
    "antethereals": {
        "label": "Antethereals",
        "sym": 4, "sides": 12, "bevel": 0.02,
        "darkness": 0.14, "hue": 0.62, "em_hue": 0.56,
        "accent_rgb": (0.58, 0.44, 0.18), "accent_met": 0.92,
        "em_rgb": (0.18, 0.78, 1.0), "em2_rgb": (0.45, 0.92, 1.0),
        "seed": 1606,
    },
}

ROT_Y90 = Matrix.Rotation(math.radians(90), 4, "X")


def load_race_mats(vdir: Path, race: str):
    p = RACE_PALETTES[race]
    tex = build_hull_panel_textures(vdir / "tex", p["darkness"], p["hue"], seed=p["seed"])
    g_mat = {"hull_darkness": p["darkness"], "hull_hue": p["hue"], "gold_accent": 0.85, "emissive_hue": p["em_hue"]}
    mats = make_materials(tex, g_mat)
    mats["accent"] = make_solid_pbr("RaceAccent", p["accent_rgb"], p["accent_met"], 0.34)
    mats["em1"] = make_solid_pbr("RaceEm1", p["em_rgb"], 0.1, 0.18, p["em_rgb"], 5.2)
    mats["em2"] = make_solid_pbr("RaceEm2", p["em2_rgb"], 0.1, 0.20, p["em2_rgb"], 4.2)
    if race == "silicanoids":
        mats["hull"] = make_solid_pbr("ObsidianGlass", (0.045, 0.05, 0.068), 0.50, 0.16)
    return mats, p


# ---------------------------------------------------------------------------
# Class 1: CRUISER (Fast Strike Cruiser)
# ---------------------------------------------------------------------------
def build_cruiser(vdir: Path, race: str):
    root = bpy.data.objects.new(f"Cruiser_{race}", None)
    bpy.context.collection.objects.link(root)
    mats, p = load_race_mats(vdir, race)
    N, sides, bev = p["sym"], p["sides"], p["bevel"]

    L = 11.2
    R = 0.92 if race != "nucleids" else 1.12
    stations = [
        (-L * 0.50, R * 0.78),
        (-L * 0.22, R * 1.00),
        ( L * 0.14, R * 0.88),
        ( L * 0.36, R * 0.44),
        ( L * 0.50, R * 0.18),
    ]
    add_axial_spindle("CruiserCore", stations, sides, mats["hull"], bevel=bev, parent=root)

    # Race-specific signature midship/bow feature
    if race == "antethereals":
        add_sphere_xform("AetherCore", R * 1.38, mats["hull"], Matrix.Identity(4), segs=26, rings=16, parent=root)
        add_torus_xform("CruiserRing", R * 2.15, 0.13, mats["accent"], ROT_Y90, major_segs=40, minor_segs=12, parent=root)
        add_torus_xform("CruiserRingGlow", R * 2.02, 0.04, mats["em1"], ROT_Y90, major_segs=40, minor_segs=8, parent=root)
        for k in range(4):
            ang = (2.0 * math.pi * k) / 4.0
            add_box_xform(f"Strut_{k}", (0.16, 0.28, R * 1.05), mats["accent"], radial_frame(ang, 0.0, R * 1.65), bevel=0.015, parent=root)
    elif race == "insectoids":
        for si, (sy, sr) in enumerate(((-2.4, 1.05), (-0.6, 1.18), (1.2, 1.08), (2.8, 0.82))):
            add_axial_spindle(f"Seg_{si}", [(sy - 0.55, sr * 0.85), (sy + 0.15, sr * 1.05), (sy + 0.55, sr * 0.78)], 6, mats["accent"] if si % 2 else mats["hull"], bevel=0.02, parent=root)
        add_sphere_xform("BowCore", 0.32, mats["em1"], Matrix.Translation((0, L * 0.42, 0)), segs=16, rings=10, parent=root)
        for k in range(3):
            ang = (2.0 * math.pi * k) / 3.0
            m_pr = radial_frame(ang, L * 0.44, 0.58) @ Matrix.Rotation(math.radians(-16), 4, "X")
            add_box_xform(f"Mandible_{k}", (0.20, 1.95, 0.22), mats["accent"], m_pr, bevel=0.02, parent=root)
    elif race == "silicanoids":
        # Glowing amber magma collar seams + multi-tier obsidian crystal blade cluster
        for my, mr in ((-L * 0.20, R * 1.04), (L * 0.14, R * 0.94)):
            add_axial_spindle(f"MagmaBand_{my:.1f}", [(my - 0.12, mr), (my + 0.12, mr)], 6, mats["em1"], bevel=0.0, parent=root)
        add_axial_spindle("BowCrystalTip", [(L * 0.46, 0.24), (L * 0.58, 0.04)], 6, mats["em2"], bevel=0.0, parent=root)
        for k in range(3):
            ang = (2.0 * math.pi * k) / 3.0
            sh = add_axial_spindle(f"CrystalBlade_{k}", [(-2.0, 0.05), (0.0, 0.44), (2.4, 0.03)], 6, mats["accent"], bevel=0.0, parent=root)
            sh.matrix_basis = radial_frame(ang, -0.9, 1.25) @ Matrix.Rotation(math.radians(-22), 4, "X")
            sh2 = add_axial_spindle(f"CrystalShard_{k}", [(-1.1, 0.04), (0.0, 0.26), (1.3, 0.02)], 6, mats["accent"], bevel=0.0, parent=root)
            sh2.matrix_basis = radial_frame(ang + math.pi / 3.0, 1.35, 0.85) @ Matrix.Rotation(math.radians(-16), 4, "X")
    else:
        # Transverse race collar + forward axial railgun lance
        add_axial_spindle("CruiserCollar", [(L * 0.12, R * 0.98), (L * 0.18, R * 0.94)], sides, mats["accent"], bevel=bev, parent=root)
        add_cyl_xform("BowLance", 0.14, 0.06, 1.45, mats["gunmetal"], Matrix.Translation((0, L * 0.50 + 0.55, 0)) @ ROT_Y90, segs=14, parent=root)

    # N-fold radial strike turrets & swept aft radiator fins
    apothem = math.cos(math.pi / sides)
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        r_surf = R * 0.92 * apothem
        if race not in ("antethereals", "silicanoids"):
            m_tur = radial_frame(ang, L * 0.04, r_surf + 0.12)
            add_box_xform(f"StrikeTurret_{k}", (0.34, 0.54, 0.20), mats["armor_light"], m_tur, bevel=0.02, parent=root)
            for bx in (-0.08, 0.08):
                m_b = radial_frame(ang, L * 0.04 + 0.65, r_surf + 0.14) @ Matrix.Translation((bx, 0, 0)) @ ROT_Y90
                add_cyl_xform(f"Barrel_{k}_{bx}", 0.022, 0.018, 0.90, mats["gunmetal"], m_b, segs=10, parent=root)

        if race == "nucleids":
            # 2 pairs of compact isotope pods on cruiser waist
            m_iso = radial_frame(ang + math.pi / N, -L * 0.14, R * 1.05)
            add_sphere_xform(f"CruiserIso_{k}", 0.44, mats["armor_dark"], m_iso, segs=18, rings=12, parent=root)
            add_torus_xform(f"CruiserIsoGlow_{k}", 0.45, 0.04, mats["em1"], m_iso, major_segs=24, minor_segs=8, parent=root)
        elif race not in ("antethereals", "silicanoids"):
            fin_ang = ang + math.pi / N
            m_fin = radial_frame(fin_ang, -L * 0.24, r_surf + 0.72) @ Matrix.Rotation(math.radians(-16), 4, "X")
            add_box_xform(f"RadFin_{k}", (0.06, 2.35, 1.38), mats["armor_dark"], m_fin, bevel=0.01, parent=root)
            m_gl = radial_frame(fin_ang, -L * 0.24 + 0.95, r_surf + 0.68) @ Matrix.Rotation(math.radians(-16), 4, "X")
            add_box_xform(f"FinGlow_{k}", (0.08, 0.08, 1.15), mats["em1"], m_gl, bevel=0.0, parent=root)

        # Aft thruster bells
        ex, ez = R * 0.48 * math.sin(ang), R * 0.48 * math.cos(ang)
        add_cyl_xform(f"Eng_{k}", 0.30, 0.22, 1.05, mats["gunmetal"], Matrix.Translation((ex, -L * 0.50 - 0.38, ez)) @ ROT_Y90, segs=18, parent=root)
        add_cyl_xform(f"EngG_{k}", 0.20, 0.18, 0.06, mats["em1"], Matrix.Translation((ex, -L * 0.50 - 0.90, ez)) @ ROT_Y90, segs=14, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


# ---------------------------------------------------------------------------
# Class 2: BOMBER (Compact Heavily Armored Orbital Siege Bomber)
# ---------------------------------------------------------------------------
def build_bomber(vdir: Path, race: str):
    root = bpy.data.objects.new(f"Bomber_{race}", None)
    bpy.context.collection.objects.link(root)
    mats, p = load_race_mats(vdir, race)
    N, sides, bev = p["sym"], p["sides"], p["bevel"]

    L = 7.8
    R = 1.18
    # Squat, heavily armored forward-heavy wedge/pod
    stations = [
        (-L * 0.50, R * 0.72),
        (-L * 0.12, R * 1.05),
        ( L * 0.28, R * 1.12),
        ( L * 0.46, R * 0.88),
        ( L * 0.50, R * 0.62),
    ]
    add_axial_spindle("BomberHull", stations, sides, mats["hull"], bevel=bev, parent=root)
    # Heavy frontal ablative Whipple siege shield
    add_axial_spindle("AblativeShield", [(L * 0.32, R * 1.24), (L * 0.46, R * 1.06)], sides, mats["accent"], bevel=bev, parent=root)

    if race == "antethereals":
        add_torus_xform("SiegeHalo", R * 1.65, 0.14, mats["accent"], Matrix.Translation((0, 0.2, 0)) @ ROT_Y90, major_segs=36, minor_segs=12, parent=root)
        add_torus_xform("SiegeHaloGlow", R * 1.52, 0.045, mats["em1"], Matrix.Translation((0, 0.2, 0)) @ ROT_Y90, major_segs=36, minor_segs=8, parent=root)
    elif race == "silicanoids":
        # Glowing amber magma fissure seams + faceted crystal ridge
        for my, mr in ((-L * 0.14, R * 1.10), (L * 0.24, R * 1.18)):
            add_axial_spindle(f"BombMagma_{my:.1f}", [(my - 0.11, mr), (my + 0.11, mr)], 6, mats["em1"], bevel=0.0, parent=root)
        add_axial_spindle("BombCoreGlow", [(L * 0.44, R * 0.68), (L * 0.53, R * 0.35)], 6, mats["em2"], bevel=0.0, parent=root)

    # N-fold radial heavy torpedo / siege ordnance bays + stubby armored stabilizer fins
    apothem = math.cos(math.pi / sides)
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        r_bay = R * 1.02 * apothem
        if race == "silicanoids":
            pod = add_axial_spindle(f"CrystalBombPod_{k}", [(-1.4, 0.08), (0.0, 0.48), (1.4, 0.08)], 6, mats["accent"], bevel=0.0, parent=root)
            pod.matrix_basis = radial_frame(ang, 0.15, r_bay + 0.18)
        elif race == "nucleids":
            m_b = radial_frame(ang, 0.15, r_bay + 0.28)
            add_sphere_xform(f"NukePod_{k}", 0.56, mats["armor_dark"], m_b, segs=18, rings=12, parent=root)
            add_torus_xform(f"NukeRing_{k}", 0.57, 0.045, mats["em1"], m_b, major_segs=22, minor_segs=8, parent=root)
        else:
            m_bay = radial_frame(ang, 0.18, r_bay + 0.22)
            add_box_xform(f"OrdnancePod_{k}", (0.64, 2.65, 0.44), mats["armor_dark"], m_bay, bevel=0.025, parent=root)
            # Glowing torpedo launch tubes on front of pod
            for bx in (-0.16, 0.16):
                m_t = radial_frame(ang, 0.18 + 1.34, r_bay + 0.22) @ Matrix.Translation((bx, 0, 0)) @ ROT_Y90
                add_cyl_xform(f"TorpTube_{k}_{bx}", 0.11, 0.10, 0.16, mats["em2"], m_t, segs=12, parent=root)

        # Stubby armored rear stabilizer fin
        f_ang = ang + math.pi / N
        m_fin = radial_frame(f_ang, -L * 0.28, r_bay + 0.35)
        add_box_xform(f"StubFin_{k}", (0.12, 1.55, 0.85), mats["armor_light"], m_fin, bevel=0.015, parent=root)

        # Heavy rear siege thruster bell
        ex, ez = R * 0.46 * math.sin(ang), R * 0.46 * math.cos(ang)
        add_cyl_xform(f"BombEng_{k}", 0.38, 0.28, 0.95, mats["gunmetal"], Matrix.Translation((ex, -L * 0.50 - 0.36, ez)) @ ROT_Y90, segs=18, parent=root)
        add_cyl_xform(f"BombEngG_{k}", 0.26, 0.22, 0.06, mats["em1"], Matrix.Translation((ex, -L * 0.50 - 0.84, ez)) @ ROT_Y90, segs=14, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L * 1.15


# ---------------------------------------------------------------------------
# Class 3: FREIGHT (Interstellar Bulk Freighter — truss spine + modular cargo pods)
# ---------------------------------------------------------------------------
def build_freight(vdir: Path, race: str):
    root = bpy.data.objects.new(f"Freight_{race}", None)
    bpy.context.collection.objects.link(root)
    mats, p = load_race_mats(vdir, race)
    N, sides, bev = p["sym"], p["sides"], p["bevel"]

    L = 13.4
    # Central exposed structural freight spine
    add_axial_spindle("TrussSpine", [(-L * 0.48, 0.52), (L * 0.44, 0.48)], sides, mats["armor_dark"], bevel=bev, parent=root)

    # Forward armored command & navigation nose module
    add_axial_spindle(
        "CommandNose",
        [(L * 0.34, 0.92), (L * 0.44, 0.98), (L * 0.50, 0.58)],
        sides, mats["hull"], bevel=bev, parent=root,
    )
    add_axial_spindle("FreightStripe", [(L * 0.36, 1.02), (L * 0.40, 1.02)], sides, mats["accent"], bevel=0.01, parent=root)
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        add_box_xform(f"NavSlit_{k}", (0.36, 0.05, 0.05), mats["em1"], radial_frame(ang, L * 0.47, 0.72), bevel=0.0, parent=root)

    # 3 longitudinal bays x N radial modular race-styled cargo containers!
    for bay_i, by in enumerate((-L * 0.22, 0.0, L * 0.22)):
        # Structural bulkhead clamp ring between cargo bays
        add_axial_spindle(f"CargoRing_{bay_i}", [(by - 1.18, 0.88), (by - 0.98, 0.88)], sides, mats["armor_dark"], bevel=0.015, parent=root)
        for k in range(N):
            ang = (2.0 * math.pi * k) / N
            if race == "nucleids":
                m_c = radial_frame(ang, by, 1.08)
                add_sphere_xform(f"CargoDrum_{bay_i}_{k}", 0.68, mats["hull"] if bay_i % 2 == 0 else mats["accent"], m_c, segs=18, rings=12, parent=root)
                add_torus_xform(f"DrumBand_{bay_i}_{k}", 0.69, 0.04, mats["em1"], m_c, major_segs=22, minor_segs=8, parent=root)
            elif race == "silicanoids":
                c = add_axial_spindle(f"OrePrism_{bay_i}_{k}", [(-0.92, 0.14), (0.0, 0.58), (0.92, 0.14)], 6, mats["hull"] if bay_i % 2 == 0 else mats["accent"], bevel=0.0, parent=root)
                c.matrix_basis = radial_frame(ang, by, 1.02)
            elif race == "antethereals":
                m_c = radial_frame(ang, by, 1.05) @ ROT_Y90
                add_cyl_xform(f"StasisPod_{bay_i}_{k}", 0.48, 0.48, 1.85, mats["hull"], m_c, segs=18, parent=root)
                add_torus_xform(f"PodRing_{bay_i}_{k}", 0.52, 0.05, mats["accent"], radial_frame(ang, by, 1.05) @ ROT_Y90, major_segs=24, minor_segs=8, parent=root)
            elif race == "insectoids":
                c = add_axial_spindle(f"EggSac_{bay_i}_{k}", [(-0.95, 0.25), (0.0, 0.62), (0.95, 0.25)], 6, mats["hull"] if bay_i % 2 == 0 else mats["accent"], bevel=0.02, parent=root)
                c.matrix_basis = radial_frame(ang, by, 1.02)
            else:
                # Industrial beveled armored cargo container pods (Humanoids / Rabbitoids)
                m_c = radial_frame(ang, by, 1.05)
                add_box_xform(f"CargoBox_{bay_i}_{k}", (0.86, 1.88, 0.78), mats["hull"] if (bay_i + k) % 2 == 0 else mats["armor_light"], m_c, bevel=0.03, parent=root)
                add_box_xform(f"CargoStrap_{bay_i}_{k}", (0.90, 0.16, 0.82), mats["accent"], m_c, bevel=0.01, parent=root)

    # Heavy rear cargo drive block + N thrusters
    add_axial_spindle("AftDriveBlock", [(-L * 0.50, 1.15), (-L * 0.38, 1.22)], sides, mats["armor_dark"], bevel=0.03, parent=root)
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        ex, ez = 0.68 * math.sin(ang), 0.68 * math.cos(ang)
        add_cyl_xform(f"FrtEng_{k}", 0.40, 0.30, 1.15, mats["gunmetal"], Matrix.Translation((ex, -L * 0.50 - 0.42, ez)) @ ROT_Y90, segs=20, parent=root)
        add_cyl_xform(f"FrtEngG_{k}", 0.28, 0.24, 0.06, mats["em1"], Matrix.Translation((ex, -L * 0.50 - 0.98, ez)) @ ROT_Y90, segs=16, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


# ---------------------------------------------------------------------------
# Class 4: COL (Colony Ark Ship — centrifuge habitat rings + biosphere dome)
# ---------------------------------------------------------------------------
def build_colony(vdir: Path, race: str):
    root = bpy.data.objects.new(f"Colony_{race}", None)
    bpy.context.collection.objects.link(root)
    mats, p = load_race_mats(vdir, race)
    N, sides, bev = p["sym"], p["sides"], p["bevel"]

    L = 13.8
    # Central ark truss spine
    add_axial_spindle("ArkSpine", [(-L * 0.48, 0.62), (L * 0.36, 0.58)], sides, mats["armor_dark"], bevel=bev, parent=root)

    # Forward biosphere / cryo-vault dome (faceted geodesic crystal for Silicanoids)
    dome_segs = 8 if race == "silicanoids" else 28
    dome_rings = 6 if race == "silicanoids" else 18
    dome_ring_segs = 6 if race == "silicanoids" else 36
    add_sphere_xform("BiosphereDome", 1.38, mats["hull"], Matrix.Translation((0, L * 0.38, 0)), segs=dome_segs, rings=dome_rings, parent=root)
    add_torus_xform("DomeCollar", 1.40, 0.12, mats["accent"], Matrix.Translation((0, L * 0.38, 0)) @ ROT_Y90, major_segs=dome_ring_segs, minor_segs=12, smooth=(race != "silicanoids"), parent=root)
    add_torus_xform("DomeGlow", 1.42, 0.045, mats["em1"], Matrix.Translation((0, L * 0.38, 0)) @ ROT_Y90, major_segs=dome_ring_segs, minor_segs=8, smooth=(race != "silicanoids"), parent=root)

    # Dual counter-rotating centrifuge habitat rings (or faceted crystal/brass rings per race!)
    ring_segs = 6 if race == "silicanoids" else (12 if race == "insectoids" else 44)
    for ri, ry in enumerate((-L * 0.10, L * 0.12)):
        maj_r = 2.45 if ri == 0 else 2.05
        add_torus_xform(f"HabRing_{ri}", maj_r, 0.34, mats["hull"], Matrix.Translation((0, ry, 0)) @ ROT_Y90, major_segs=ring_segs, minor_segs=14, smooth=(race != "silicanoids"), parent=root)
        add_torus_xform(f"HabTrim_{ri}", maj_r + 0.32, 0.07, mats["accent"], Matrix.Translation((0, ry, 0)) @ ROT_Y90, major_segs=ring_segs, minor_segs=10, smooth=(race != "silicanoids"), parent=root)
        # Warm glowing habitat viewport ring along inner/outer rim
        add_torus_xform(f"HabWindows_{ri}", maj_r - 0.31, 0.055, mats["em2"], Matrix.Translation((0, ry, 0)) @ ROT_Y90, major_segs=ring_segs, minor_segs=8, parent=root)
        # N radial spokes physically connecting centrifuge ring to central ark spine
        for k in range(N):
            ang = (2.0 * math.pi * k) / N + (ri * math.pi / N)
            add_box_xform(f"HabSpoke_{ri}_{k}", (0.20, 0.30, maj_r * 0.92), mats["armor_light"], radial_frame(ang, ry, maj_r * 0.48), bevel=0.015, parent=root)

    # Aft thermal radiator array + heavy ark fusion drive cluster
    add_axial_spindle("ArkEngineBlock", [(-L * 0.50, 1.18), (-L * 0.32, 1.24)], sides, mats["hull"], bevel=bev, parent=root)
    for k in range(N):
        ang = (2.0 * math.pi * k) / N
        m_rad = radial_frame(ang + math.pi / N, -L * 0.36, 1.75)
        add_box_xform(f"ArkRad_{k}", (0.07, 1.85, 1.45), mats["armor_dark"], m_rad, bevel=0.01, parent=root)
        ex, ez = 0.65 * math.sin(ang), 0.65 * math.cos(ang)
        add_cyl_xform(f"ArkEng_{k}", 0.42, 0.32, 1.15, mats["gunmetal"], Matrix.Translation((ex, -L * 0.50 - 0.44, ez)) @ ROT_Y90, segs=20, parent=root)
        add_cyl_xform(f"ArkEngG_{k}", 0.30, 0.26, 0.06, mats["em1"], Matrix.Translation((ex, -L * 0.50 - 1.00, ez)) @ ROT_Y90, segs=16, parent=root)

    root.rotation_euler = (0.0, 0.0, math.pi)
    bpy.context.view_layer.update()
    return L


CLASS_BUILDERS = [
    ("cruiser", build_cruiser),
    ("bomber",  build_bomber),
    ("freight", build_freight),
    ("col",     build_colony),
]

RACES = ["humanoids", "rabbitoids", "insectoids", "nucleids", "silicanoids", "antethereals"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out-dir", type=Path, required=True)
    args = ap.parse_args()
    args.out_dir.mkdir(parents=True, exist_ok=True)

    for cls_name, builder in CLASS_BUILDERS:
        renders = []
        for idx, race in enumerate(RACES):
            vdir = args.out_dir / race / cls_name
            vdir.mkdir(parents=True, exist_ok=True)
            bpy.ops.wm.read_factory_settings(use_empty=True)
            hull_len = builder(vdir, race)
            glb_path = vdir / f"{cls_name}.glb"
            bpy.ops.export_scene.gltf(filepath=str(glb_path), export_format="GLB")
            png_path = vdir / f"{cls_name}.png"
            render_hero_view(png_path, hull_len)
            label = f"{idx + 1}. {RACE_PALETTES[race]['label']} — {cls_name.upper()}"
            renders.append((label, png_path))
            print(f"BUILT {race}/{cls_name}: glb={glb_path.stat().st_size/1e3:.0f}KB", flush=True)
        stitch_contact_sheet(renders, args.out_dir / f"fleet_{cls_name}_sheet.png")

    print("ALL_24_SHIPS_DONE", flush=True)
    os._exit(0)


if __name__ == "__main__":
    main()
