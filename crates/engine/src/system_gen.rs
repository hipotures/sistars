//! Deterministic, zero-RAM-overhead Dole/Fogg Accrete-style star system generator.
//!
//! Nothing is stored per-star across 100k+ galaxy nodes: calling `generate_star_system`
//! lazily reconstructs the host star and 4..=10 orbiting bodies in <0.5 ms from
//! `hash(map_seed, planet_id)` while anchoring the primary world to the live simulation
//! state (`hab`, terraforming progress, minerals, population, Stargate, and ECM Jammer).

use std::f32::consts::TAU;

use crate::types::{
    BodyType, HabPref, MoonView, PlanetLiveStateView, StarKind, StarSystemView, StarView,
    SystemBodyView,
};

const ROMAN: [&str; 12] = [
    "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII",
];
const MOON_LETTERS: [&str; 8] = ["a", "b", "c", "d", "e", "f", "g", "h"];

/// Input snapshot for the anchored primary world from `Simulation`.
#[derive(Debug, Clone)]
pub struct PrimaryWorldInput {
    pub map_seed: u32,
    pub planet_id: usize, // 1-based display ID
    pub base_hab: f32,    // 0.0..=1.0
    pub terra_bonus: f32, // 0.0..~0.45 from owner's terraforming tech
    pub iron_crust: f32,
    pub bora_crust: f32,
    pub germ_crust: f32,
    pub owner: u8,
    pub owner_color: String,
    pub pop_norm: f32, // pop / max_pop in [0..1]
    pub has_starbase: bool,
    pub has_stargate: bool,
    pub has_jammer: bool,
    pub hab_pref: HabPref,
}

/// Deterministic SplitMix64 PRNG for isolated on-demand generation.
#[derive(Clone)]
struct SysRng {
    state: u64,
}

impl SysRng {
    fn from_seed(map_seed: u32, planet_id: usize) -> (Self, u32) {
        let mut z = ((map_seed as u64) << 32) ^ (planet_id as u64).wrapping_mul(0x9E3779B97F4A7C15);
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^= z >> 31;
        let seed32 = (z as u32) ^ ((z >> 32) as u32);
        (Self { state: z | 1 }, seed32)
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E3779B97F4A7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D049BB133111EB);
        z ^ (z >> 31)
    }

    fn next_u32(&mut self) -> u32 {
        (self.next_u64() >> 32) as u32
    }

    fn next_f32(&mut self) -> f32 {
        ((self.next_u64() >> 40) as f32) / ((1u32 << 24) as f32)
    }

    fn range(&mut self, lo: f32, hi: f32) -> f32 {
        lo + (hi - lo) * self.next_f32()
    }
}

/// Derive physically consistent `(grav_g, temp_k, rad_mr)` from `base_hab`, `terra_bonus`, and owner `HabPref`.
fn derive_primary_env(
    base_hab: f32,
    terra_bonus: f32,
    hab_pref: HabPref,
    rng: &mut SysRng,
) -> (f32, f32, f32, f32, f32) {
    let h = base_hab.clamp(0.05, 1.0);
    let hostility = 1.0 - h; // 0.0 = Earth-like, 0.95 = extreme

    // Pick which environmental axis dominates hostility deterministically
    let mode = rng.next_f32();
    let sign = if rng.next_f32() < 0.5 { -1.0 } else { 1.0 };

    // Base Gravity (0.25g .. 2.8g), centered at 1.0g
    let grav_delta = if mode < 0.28 {
        hostility * sign * rng.range(0.75, 1.55)
    } else {
        hostility * sign * rng.range(0.15, 0.55)
    };
    let mut grav_g = (1.0 + grav_delta).clamp(0.22, 2.85);

    // Base Temperature (85 K .. 780 K), centered at 288 K
    let temp_delta = if mode < 0.68 {
        if sign > 0.0 {
            hostility * rng.range(120.0, 440.0)
        } else {
            -hostility * rng.range(90.0, 195.0)
        }
    } else {
        hostility * sign * rng.range(25.0, 95.0)
    };
    let mut temp_k = (288.0 + temp_delta).clamp(75.0, 820.0);

    // Base Radiation (5 mR .. 98 mR), centered at 32 mR
    let rad_delta = if mode >= 0.62 {
        hostility * rng.range(25.0, 66.0)
    } else {
        hostility * rng.range(5.0, 34.0)
    };
    let mut rad_mr = (32.0 + rad_delta).clamp(4.0, 98.0);

    let base_temp_k = temp_k;
    let base_rad_mr = rad_mr;

    // Live terraforming shifts temperature, gravity & radiation toward the owning race's ideal optimum
    let t = terra_bonus.clamp(0.0, 0.75);
    if t > 0.0 {
        let blend = (t * 1.45).min(0.85);
        temp_k = temp_k + (hab_pref.ideal_temp_k - temp_k) * blend;
        grav_g = grav_g + (hab_pref.ideal_grav_g - grav_g) * (blend * 0.55);
        rad_mr = rad_mr + (hab_pref.ideal_rad_mr - rad_mr) * (blend * 0.65);
    }

    (grav_g, temp_k, rad_mr, base_temp_k, base_rad_mr)
}

/// Fast zero-allocation classification of a system's primary host star kind,
/// guaranteed to match `generate_star_system` regardless of terraforming state.
pub fn classify_primary_star_kind(map_seed: u32, planet_id: usize, base_hab: f32) -> StarKind {
    let (mut rng, _) = SysRng::from_seed(map_seed, planet_id);
    let (_, _, _, base_temp_k, base_rad_mr) =
        derive_primary_env(base_hab, 0.0, HabPref::default(), &mut rng);
    let _seed = rng.next_u32();
    let exotic_roll = rng.next_f32();
    if (base_rad_mr > 82.0 && exotic_roll < 0.04) || exotic_roll < 0.006 {
        StarKind::BlackHole
    } else if (base_rad_mr > 76.0 && exotic_roll < 0.09) || exotic_roll < 0.018 {
        StarKind::Pulsar
    } else if (base_rad_mr > 56.0 && base_temp_k < 360.0 && exotic_roll < 0.24)
        || exotic_roll < 0.052
    {
        StarKind::WhiteDwarf
    } else if base_temp_k < 175.0 && exotic_roll < 0.34 {
        StarKind::BrownDwarf
    } else {
        StarKind::MainSequence
    }
}

/// Generate a host star consistent with the primary world's radiation and temperature,
/// including rare exotic stars (Brown Dwarf, White Dwarf, Pulsar, Black Hole).
fn generate_star(temp_k: f32, rad_mr: f32, rng: &mut SysRng) -> StarView {
    let seed = rng.next_u32();
    let exotic_roll = rng.next_f32();

    // Rare Black Hole (~2% on extreme radiation > 82 mR, or ~0.6% very rare overall)
    if (rad_mr > 82.0 && exotic_roll < 0.04) || exotic_roll < 0.006 {
        let mass = rng.range(4.8, 12.5);
        return StarView {
            star_kind: StarKind::BlackHole,
            spectral_class: "BH".to_string(),
            temp_k: rng.range(18000.0, 42000.0), // accretion disk inner temp
            mass_solar: mass,
            radius_solar: mass * 0.0000042,
            luminosity_solar: rng.range(0.35, 2.4),
            color_rgb: [1.0, 0.72, 0.36],
            seed,
        };
    }

    // Rare Pulsar / Neutron Star (~5% on extreme radiation > 76 mR, or ~1.2% overall)
    if (rad_mr > 76.0 && exotic_roll < 0.09) || exotic_roll < 0.018 {
        return StarView {
            star_kind: StarKind::Pulsar,
            spectral_class: format!("PSR-{}", (rng.next_u32() % 900) + 100),
            temp_k: rng.range(24000.0, 58000.0),
            mass_solar: rng.range(1.38, 2.15),
            radius_solar: 0.000018,
            luminosity_solar: rng.range(0.25, 1.4),
            color_rgb: [0.54, 0.86, 1.0],
            seed,
        };
    }

    // White Dwarf (~18% on high-rad / cooler worlds, or ~3.5% overall)
    if (rad_mr > 56.0 && temp_k < 360.0 && exotic_roll < 0.24) || exotic_roll < 0.052 {
        return StarView {
            star_kind: StarKind::WhiteDwarf,
            spectral_class: format!("DA{}", (rng.next_u32() % 6) + 2),
            temp_k: rng.range(10500.0, 24000.0),
            mass_solar: rng.range(0.54, 1.18),
            radius_solar: rng.range(0.009, 0.016),
            luminosity_solar: rng.range(0.04, 0.28),
            color_rgb: [0.84, 0.93, 1.0],
            seed,
        };
    }

    // Brown Dwarf (L / T / Y classes) for very cold systems
    if temp_k < 175.0 && exotic_roll < 0.34 {
        let sub = rng.next_f32();
        let (cls, bd_temp) = if sub < 0.45 {
            (
                format!("L{}", (rng.next_u32() % 8) + 1),
                rng.range(1350.0, 2100.0),
            )
        } else if sub < 0.82 {
            (
                format!("T{}", (rng.next_u32() % 8) + 1),
                rng.range(720.0, 1300.0),
            )
        } else {
            (
                format!("Y{}", (rng.next_u32() % 3) + 1),
                rng.range(420.0, 680.0),
            )
        };
        return StarView {
            star_kind: StarKind::BrownDwarf,
            spectral_class: cls,
            temp_k: bd_temp,
            mass_solar: rng.range(0.028, 0.074),
            radius_solar: rng.range(0.085, 0.115),
            luminosity_solar: rng.range(0.015, 0.045),
            color_rgb: [0.92, 0.32, 0.44],
            seed,
        };
    }

    let (spectral_class, star_temp, mass, radius, color_rgb) = if rad_mr > 72.0 && temp_k > 390.0 {
        if rng.next_f32() < 0.65 {
            (
                format!("A{}V", (rng.next_u32() % 5) + 1),
                rng.range(7600.0, 9200.0),
                rng.range(1.65, 2.15),
                rng.range(1.55, 2.0),
                [0.76, 0.86, 1.0],
            )
        } else {
            (
                format!("M{}Ve", (rng.next_u32() % 4) + 1),
                rng.range(3100.0, 3650.0),
                rng.range(0.28, 0.48),
                rng.range(0.32, 0.52),
                [1.0, 0.44, 0.28],
            )
        }
    } else if rad_mr > 54.0 || temp_k > 350.0 {
        (
            format!("F{}V", (rng.next_u32() % 7) + 2),
            rng.range(6100.0, 7250.0),
            rng.range(1.15, 1.55),
            rng.range(1.18, 1.48),
            [0.95, 0.96, 1.0],
        )
    } else if temp_k < 185.0 {
        if rng.next_f32() < 0.60 {
            (
                format!("M{}V", (rng.next_u32() % 6) + 1),
                rng.range(2850.0, 3600.0),
                rng.range(0.22, 0.52),
                rng.range(0.26, 0.56),
                [1.0, 0.52, 0.32],
            )
        } else {
            (
                format!("K{}V", (rng.next_u32() % 7) + 2),
                rng.range(3950.0, 5050.0),
                rng.range(0.58, 0.84),
                rng.range(0.65, 0.86),
                [1.0, 0.78, 0.52],
            )
        }
    } else if rng.next_f32() < 0.58 {
        (
            format!("G{}V", (rng.next_u32() % 8) + 1),
            rng.range(5350.0, 6020.0),
            rng.range(0.88, 1.12),
            rng.range(0.90, 1.14),
            [1.0, 0.95, 0.80],
        )
    } else {
        (
            format!("K{}V", (rng.next_u32() % 6) + 1),
            rng.range(4300.0, 5200.0),
            rng.range(0.68, 0.88),
            rng.range(0.72, 0.89),
            [1.0, 0.82, 0.56],
        )
    };

    // Main-sequence mass-luminosity approximation L ~ M^3.5
    let luminosity_solar = mass.powf(3.5).clamp(0.015, 22.0);
    StarView {
        star_kind: StarKind::MainSequence,
        spectral_class,
        temp_k: star_temp,
        mass_solar: mass,
        radius_solar: radius,
        luminosity_solar,
        color_rgb,
        seed,
    }
}

/// Optional binary companion star (~30% of systems) creating dual-tinted illumination on planets.
fn generate_companion_star(primary: &StarView, rng: &mut SysRng) -> Option<StarView> {
    if matches!(primary.star_kind, StarKind::BlackHole | StarKind::Pulsar) {
        return None;
    }
    if rng.next_f32() >= 0.30 {
        return None;
    }
    let seed = rng.next_u32();
    let roll = rng.next_f32();
    if roll < 0.48 {
        let mass = rng.range(0.18, 0.48);
        Some(StarView {
            star_kind: StarKind::MainSequence,
            spectral_class: format!("M{}V", (rng.next_u32() % 7) + 1),
            temp_k: rng.range(2850.0, 3650.0),
            mass_solar: mass,
            radius_solar: rng.range(0.22, 0.50),
            luminosity_solar: mass.powf(3.5).clamp(0.01, 0.12),
            color_rgb: [1.0, 0.48, 0.28],
            seed,
        })
    } else if roll < 0.76 {
        let mass = rng.range(0.55, 0.82);
        Some(StarView {
            star_kind: StarKind::MainSequence,
            spectral_class: format!("K{}V", (rng.next_u32() % 7) + 2),
            temp_k: rng.range(4000.0, 4950.0),
            mass_solar: mass,
            radius_solar: rng.range(0.62, 0.84),
            luminosity_solar: mass.powf(3.5).clamp(0.08, 0.55),
            color_rgb: [1.0, 0.78, 0.48],
            seed,
        })
    } else if roll < 0.90 {
        Some(StarView {
            star_kind: StarKind::WhiteDwarf,
            spectral_class: format!("DA{}", (rng.next_u32() % 5) + 2),
            temp_k: rng.range(12000.0, 22000.0),
            mass_solar: rng.range(0.55, 0.95),
            radius_solar: 0.012,
            luminosity_solar: rng.range(0.04, 0.22),
            color_rgb: [0.76, 0.90, 1.0],
            seed,
        })
    } else {
        Some(StarView {
            star_kind: StarKind::BrownDwarf,
            spectral_class: format!("L{}", (rng.next_u32() % 7) + 2),
            temp_k: rng.range(1150.0, 1950.0),
            mass_solar: rng.range(0.035, 0.072),
            radius_solar: 0.095,
            luminosity_solar: 0.018,
            color_rgb: [0.92, 0.30, 0.44],
            seed,
        })
    }
}

fn classify_and_style_body(
    star_kind: StarKind,
    orbit_au: f32,
    frost_line_au: f32,
    temp_k: f32,
    radius_earth: f32,
    is_gas: bool,
    hab_hint: Option<f32>,
    terra_bonus: f32,
    rng: &mut SysRng,
) -> (
    BodyType,
    f32,
    f32,
    f32,
    [f32; 3],
    f32,
    bool,
    f32,
    f32,
    [f32; 3],
    u8,
) {
    let is_cataclysmic = matches!(star_kind, StarKind::Pulsar | StarKind::BlackHole);
    let is_wd_inner = matches!(star_kind, StarKind::WhiteDwarf) && orbit_au <= 2.5;

    // Supernova remnants (Pulsar / BlackHole): all atmospheres, oceans, ice, gas giants & rings stripped away
    // Only scorched barren rocky/metallic cores & molten volcanic remnants survive (unless heavily terraformed)
    if is_cataclysmic && terra_bonus < 0.25 {
        let is_volcanic = temp_k >= 520.0 || (matches!(star_kind, StarKind::BlackHole) && orbit_au < 1.2);
        let (body_type, atmo_density, atmo_color, cloud_pct) = if is_volcanic {
            (
                BodyType::Volcanic,
                rng.range(0.04, 0.16),
                [0.95, 0.44, 0.22],
                rng.range(0.0, 0.08),
            )
        } else {
            (
                BodyType::Rock,
                rng.range(0.0, 0.04),
                [0.64, 0.66, 0.72],
                0.0,
            )
        };
        let moons = if radius_earth > 0.9 && rng.next_f32() < 0.22 {
            1
        } else {
            0
        };
        return (
            body_type,
            0.0,
            0.0,
            atmo_density,
            atmo_color,
            cloud_pct,
            false, // no rings survive a supernova blast
            0.0,
            0.0,
            [0.7, 0.7, 0.7],
            moons,
        );
    }

    if is_gas && !is_cataclysmic && !is_wd_inner {
        let is_ice_giant = orbit_au > frost_line_au * 2.1 || radius_earth < 6.0;
        let body_type = if is_ice_giant {
            BodyType::IceGiant
        } else {
            BodyType::GasGiant
        };
        let atmo_color = if is_ice_giant {
            [
                rng.range(0.32, 0.55),
                rng.range(0.66, 0.86),
                rng.range(0.88, 1.0),
            ]
        } else {
            [
                rng.range(0.76, 0.96),
                rng.range(0.62, 0.82),
                rng.range(0.42, 0.66),
            ]
        };
        let has_rings = rng.next_f32() < if is_ice_giant { 0.42 } else { 0.55 };
        let ring_inner = rng.range(1.28, 1.52);
        let ring_outer = ring_inner + rng.range(0.55, 1.05);
        let ring_color = if is_ice_giant {
            [0.62, 0.78, 0.92]
        } else {
            [0.86, 0.78, 0.64]
        };
        let moons = (2 + (rng.next_u32() % if is_ice_giant { 5 } else { 9 })) as u8;
        return (
            body_type,
            0.0,
            0.0,
            1.0,
            atmo_color,
            rng.range(0.65, 0.95),
            has_rings,
            ring_inner,
            ring_outer,
            ring_color,
            moons,
        );
    }

    // White Dwarf inner zone (<= 2.5 AU): baked by the former Red Giant phase -> stripped chthonian rock/desert/volcanic cores
    if is_wd_inner && terra_bonus < 0.25 {
        let (body_type, atmo_density, atmo_color, cloud_pct) = if temp_k >= 560.0 {
            (
                BodyType::Volcanic,
                rng.range(0.08, 0.28),
                [0.96, 0.48, 0.24],
                rng.range(0.0, 0.12),
            )
        } else if rng.next_f32() < 0.35 {
            (
                BodyType::Desert,
                rng.range(0.05, 0.22),
                [0.86, 0.70, 0.50],
                0.0,
            )
        } else {
            (
                BodyType::Rock,
                rng.range(0.0, 0.06),
                [0.70, 0.72, 0.76],
                0.0,
            )
        };
        let moons = if radius_earth > 0.85 && rng.next_f32() < 0.25 {
            1
        } else {
            0
        };
        return (
            body_type,
            0.0,
            0.0,
            atmo_density,
            atmo_color,
            cloud_pct,
            false,
            0.0,
            0.0,
            [0.74, 0.72, 0.68],
            moons,
        );
    }

    // Rocky / terrestrial classification
    let eff_hab = hab_hint.unwrap_or_else(|| {
        let t_ok = 1.0 - ((temp_k - 288.0).abs() / 160.0).min(1.0);
        let r_ok = 1.0 - ((radius_earth - 1.0).abs() / 1.2).min(1.0);
        (t_ok * 0.7 + r_ok * 0.3).clamp(0.0, 1.0)
    });

    let (body_type, water_pct, ice_pct, atmo_density, atmo_color, cloud_pct) = if temp_k >= 610.0 {
        (
            BodyType::Volcanic,
            0.0,
            0.0,
            rng.range(0.18, 0.65),
            [0.98, 0.48, 0.22],
            rng.range(0.08, 0.35),
        )
    } else if temp_k <= 205.0 {
        let is_barren_rock = radius_earth < 0.52 && rng.next_f32() < 0.45;
        if is_barren_rock {
            (
                BodyType::Rock,
                0.0,
                rng.range(0.05, 0.25),
                rng.range(0.0, 0.06),
                [0.62, 0.68, 0.76],
                0.0,
            )
        } else {
            (
                BodyType::Ice,
                0.0,
                rng.range(0.65, 0.96),
                rng.range(0.08, 0.55),
                [0.64, 0.84, 0.98],
                rng.range(0.05, 0.32),
            )
        }
    } else if radius_earth < 0.48 && eff_hab < 0.45 {
        (
            BodyType::Rock,
            0.0,
            0.0,
            rng.range(0.0, 0.07),
            [0.72, 0.70, 0.66],
            0.0,
        )
    } else if temp_k >= 355.0 {
        (
            BodyType::Desert,
            rng.range(0.0, 0.14),
            0.0,
            rng.range(0.22, 0.78),
            [0.94, 0.72, 0.46],
            rng.range(0.04, 0.26),
        )
    } else {
        // Temperate zone (205 K .. 355 K)
        let water_base = (eff_hab * 0.72 + rng.range(-0.14, 0.22)).clamp(0.08, 0.92);
        let ice_base = if temp_k < 265.0 {
            ((265.0 - temp_k) / 60.0).clamp(0.12, 0.78)
        } else {
            ((295.0 - temp_k) / 140.0).clamp(0.04, 0.22)
        };
        if water_base > 0.74 {
            (
                BodyType::Oceanic,
                water_base,
                ice_base,
                rng.range(0.62, 1.0),
                [0.34, 0.68, 1.0],
                rng.range(0.32, 0.66),
            )
        } else if water_base < 0.22 {
            (
                BodyType::Desert,
                water_base,
                ice_base * 0.4,
                rng.range(0.28, 0.68),
                [0.88, 0.74, 0.54],
                rng.range(0.08, 0.28),
            )
        } else {
            (
                BodyType::Terrestrial,
                water_base,
                ice_base,
                rng.range(0.55, 0.98),
                [0.40, 0.72, 1.0],
                rng.range(0.24, 0.56),
            )
        }
    };

    let has_rings = radius_earth > 1.25 && rng.next_f32() < 0.10;
    let ring_inner = 1.38;
    let ring_outer = 1.92;
    let ring_color = [0.78, 0.75, 0.70];
    let moons = if radius_earth > 0.75 && rng.next_f32() < 0.58 {
        (1 + (rng.next_u32() % 2)) as u8
    } else {
        0
    };

    (
        body_type,
        water_pct,
        ice_pct,
        atmo_density,
        atmo_color,
        cloud_pct,
        has_rings,
        ring_inner,
        ring_outer,
        ring_color,
        moons,
    )
}

/// Compute realistic astrophysical mass in Earth masses (M⊕) from body type and radius.
/// Uses mean bulk densities relative to Earth (5.51 g/cm³): rocky ~0.85..1.18, icy ~0.35..0.52,
/// porous comet ~0.11, gas giant ~0.24 (scaled for compression), belts as realistic aggregate mass.
fn compute_body_mass_earth(body_type: BodyType, radius_earth: f32, rng: &mut SysRng) -> f64 {
    let r = (radius_earth.max(0.0001)) as f64;
    let r3 = r * r * r;
    match body_type {
        BodyType::GasGiant => {
            // Jupiter: R=11.2 R⊕ -> 317.8 M⊕; Saturn: R=9.45 R⊕ -> 95.2 M⊕
            let density_rel = rng.range(0.14, 0.34) as f64;
            (r3 * density_rel).clamp(35.0, 2600.0)
        }
        BodyType::IceGiant => {
            // Uranus/Neptune: R~3.9..4.0 R⊕ -> 14.5..17.1 M⊕
            let density_rel = rng.range(0.22, 0.34) as f64;
            (r3 * density_rel).clamp(7.0, 48.0)
        }
        BodyType::Terrestrial | BodyType::Oceanic => r3 * (rng.range(0.90, 1.12) as f64),
        BodyType::Desert | BodyType::Volcanic | BodyType::Rock => {
            r3 * (rng.range(0.82, 1.24) as f64)
        }
        BodyType::Ice => r3 * (rng.range(0.36, 0.56) as f64),
        BodyType::Dwarf => r3 * (rng.range(0.34, 0.54) as f64),
        BodyType::MinorAsteroid => r3 * (rng.range(0.38, 0.88) as f64),
        BodyType::Comet => r3 * (rng.range(0.09, 0.14) as f64),
        BodyType::AsteroidBelt => rng.range(0.00025, 0.0019) as f64,
        BodyType::KuiperBelt => rng.range(0.014, 0.085) as f64,
    }
}

/// Map a body's astrophysical mass & category to the 4-level Mass-Scale detail tier:
/// 1 = Major Planets & Aggregate Belts (≥ 0.05 M⊕ or Belt)
/// 2 = Dwarf Planets / TNOs & Large Moons (≥ 0.0004 M⊕)
/// 3 = Large Individual Minor Asteroids (≥ 1e-8 M⊕ ≈ 60 Tt) & Comets
/// 4 = Small Individual Asteroids & Captured Irregular Moons (All)
fn compute_detail_tier(body_type: BodyType, mass_earth: f64) -> u8 {
    match body_type {
        BodyType::AsteroidBelt | BodyType::KuiperBelt | BodyType::GasGiant | BodyType::IceGiant => 1,
        BodyType::Terrestrial
        | BodyType::Oceanic
        | BodyType::Desert
        | BodyType::Volcanic
        | BodyType::Ice
        | BodyType::Rock => {
            if mass_earth >= 0.05 {
                1
            } else {
                2
            }
        }
        BodyType::Dwarf => 2,
        BodyType::Comet => 3,
        BodyType::MinorAsteroid => {
            if mass_earth >= 1.5e-6 {
                3
            } else {
                4
            }
        }
    }
}

/// Deterministic astrophysical mineral profile `[Ironium, Boranium, Germanium]` (0..=100)
/// for future body-level exploration and mining.
fn compute_mineral_richness(
    body_type: BodyType,
    star_kind: StarKind,
    rng: &mut SysRng,
) -> [f32; 3] {
    let rem_boost = match star_kind {
        StarKind::Pulsar | StarKind::BlackHole => 24.0,
        StarKind::WhiteDwarf => 10.0,
        _ => 0.0,
    };
    let (fe, bo, ge) = match body_type {
        BodyType::Volcanic | BodyType::Rock => (
            rng.range(42.0, 88.0) + rem_boost,
            rng.range(36.0, 82.0) + rem_boost * 0.8,
            rng.range(18.0, 56.0),
        ),
        BodyType::MinorAsteroid | BodyType::AsteroidBelt => (
            rng.range(48.0, 96.0) + rem_boost,
            rng.range(30.0, 78.0) + rem_boost * 0.7,
            rng.range(15.0, 62.0),
        ),
        BodyType::KuiperBelt | BodyType::Comet | BodyType::Ice | BodyType::Dwarf => (
            rng.range(14.0, 48.0),
            rng.range(24.0, 64.0),
            rng.range(52.0, 96.0),
        ),
        BodyType::GasGiant | BodyType::IceGiant => (
            rng.range(8.0, 26.0),
            rng.range(18.0, 48.0),
            rng.range(45.0, 90.0),
        ),
        _ => (
            rng.range(28.0, 78.0),
            rng.range(28.0, 76.0),
            rng.range(28.0, 78.0),
        ),
    };
    [fe.clamp(5.0, 100.0), bo.clamp(5.0, 100.0), ge.clamp(5.0, 100.0)]
}

fn generate_moons(
    star_kind: StarKind,
    parent_name: &str,
    parent_type: BodyType,
    parent_temp_k: f32,
    parent_has_rings: bool,
    ring_outer: f32,
    orbit_au: f32,
    frost_line_au: f32,
    count: u8,
    rng: &mut SysRng,
) -> Vec<MoonView> {
    let capped = (count as usize).min(6);
    if capped == 0 {
        return Vec::new();
    }
    let is_giant = matches!(parent_type, BodyType::GasGiant | BodyType::IceGiant);
    let mut moons = Vec::with_capacity(capped);
    let mut cur_r = if parent_has_rings {
        (ring_outer + 0.32).max(1.85)
    } else {
        rng.range(1.65, 2.05)
    };

    for m in 0..capped {
        if m > 0 {
            cur_r += rng.range(0.36, 0.58);
        }
        let letter = MOON_LETTERS.get(m).copied().unwrap_or("x");
        let name = format!("{parent_name}-{letter}");
        let seed = rng.next_u32();
        let orbit_angle_rad = rng.range(0.0, TAU);
        // Keplerian-like angular speed: inner moons orbit faster
        let orbit_speed = (0.72 / cur_r.powf(1.25)).clamp(0.12, 0.55);
        let radius_earth = if is_giant {
            rng.range(0.16, 0.42)
        } else {
            rng.range(0.12, 0.29)
        };

        // Tidal heating on innermost giant moon (Io-like), icy shells beyond frost line,
        // Titan-like hazy moon occasionally around gas giants, or cratered rocky moons
        let (body_type, temp_k, water_pct, ice_pct, atmo_density, atmo_color_rgb, cloud_pct) =
            if matches!(star_kind, StarKind::Pulsar | StarKind::BlackHole) {
                (
                    BodyType::Rock,
                    parent_temp_k.clamp(180.0, 620.0),
                    0.0,
                    0.0,
                    0.0,
                    [0.66, 0.66, 0.68],
                    0.0,
                )
            } else if is_giant && m == 0 && rng.next_f32() < 0.45 {
                (
                    BodyType::Volcanic,
                    rng.range(640.0, 790.0),
                    0.0,
                    0.0,
                    rng.range(0.05, 0.22),
                    [0.98, 0.54, 0.24],
                    rng.range(0.0, 0.14),
                )
            } else if orbit_au >= frost_line_au * 0.9 || parent_temp_k < 210.0 {
                if is_giant && radius_earth > 0.30 && rng.next_f32() < 0.28 {
                    // Titan-like hazy icy/organic moon
                    (
                        BodyType::Desert,
                        parent_temp_k.clamp(85.0, 145.0),
                        0.08,
                        0.15,
                        rng.range(0.55, 0.85),
                        [0.92, 0.68, 0.34],
                        rng.range(0.35, 0.65),
                    )
                } else {
                    (
                        BodyType::Ice,
                        parent_temp_k.clamp(55.0, 185.0),
                        0.0,
                        rng.range(0.68, 0.96),
                        rng.range(0.0, 0.08),
                        [0.68, 0.84, 0.98],
                        0.0,
                    )
                }
            } else {
                (
                    BodyType::Rock,
                    parent_temp_k.clamp(160.0, 520.0),
                    0.0,
                    if parent_temp_k < 250.0 {
                        rng.range(0.05, 0.25)
                    } else {
                        0.0
                    },
                    rng.range(0.0, 0.05),
                    [0.72, 0.72, 0.74],
                    0.0,
                )
            };

        let moon_mass = compute_body_mass_earth(body_type, radius_earth, rng);
        moons.push(MoonView {
            name,
            orbit_radius_planet: cur_r,
            orbit_angle_rad,
            orbit_speed,
            radius_earth,
            mass_earth: moon_mass,
            is_irregular: false,
            detail_tier: 2,
            body_type,
            world_type: String::new(),
            temp_k,
            water_pct,
            ice_pct,
            atmo_density,
            atmo_color_rgb,
            cloud_pct,
            seed,
        });
    }

    // Occasional captured irregular small moons (Phobos/Deimos style) on rocky/terrestrial/desert planets -> Tier 4
    let can_capture_small = matches!(
        parent_type,
        BodyType::Terrestrial
            | BodyType::Oceanic
            | BodyType::Desert
            | BodyType::Rock
            | BodyType::Ice
            | BodyType::GasGiant
            | BodyType::IceGiant
    );
    if can_capture_small && moons.len() < 6 && rng.next_f32() < 0.36 {
        let cap_n = if rng.next_f32() < 0.45 { 2 } else { 1 };
        for _ in 0..cap_n {
            if moons.len() >= 6 {
                break;
            }
            let idx_m = moons.len();
            cur_r += rng.range(0.55, 1.05);
            let letter = MOON_LETTERS.get(idx_m).copied().unwrap_or("x");
            let name = format!("{parent_name}-{letter}");
            let seed = rng.next_u32();
            let radius_earth = rng.range(0.0018, 0.0095); // ~11 km .. 60 km radius (Phobos/Deimos scale)
            let moon_mass = compute_body_mass_earth(BodyType::MinorAsteroid, radius_earth, rng);
            moons.push(MoonView {
                name,
                orbit_radius_planet: cur_r,
                orbit_angle_rad: rng.range(0.0, TAU),
                orbit_speed: (0.72 / cur_r.powf(1.25)).clamp(0.10, 0.48),
                radius_earth,
                mass_earth: moon_mass,
                is_irregular: true,
                detail_tier: 4,
                body_type: BodyType::MinorAsteroid,
                world_type: String::new(),
                temp_k: parent_temp_k.clamp(60.0, 520.0),
                water_pct: 0.0,
                ice_pct: if parent_temp_k < 180.0 { 0.45 } else { 0.0 },
                atmo_density: 0.0,
                atmo_color_rgb: [0.68, 0.66, 0.64],
                cloud_pct: 0.0,
                seed,
            });
        }
    }
    moons
}

/// Generate a complete, physically consistent `StarSystemView` anchored to `input`.
pub fn generate_star_system(input: &PrimaryWorldInput) -> StarSystemView {
    let (mut rng, system_seed) = SysRng::from_seed(input.map_seed, input.planet_id);

    // 1. Derive primary world's astrophysical environment & matching host star (+ optional binary companion)
    let (grav_g, primary_temp_k, rad_mr, base_temp_k, base_rad_mr) =
        derive_primary_env(input.base_hab, input.terra_bonus, input.hab_pref, &mut rng);
    let star = generate_star(base_temp_k, base_rad_mr, &mut rng);
    let companion_star = generate_companion_star(&star, &mut rng);

    // Equilibrium orbital radius for the primary world: T_eq ~ 278 * L^0.25 / sqrt(a)
    // Always anchored to native `base_temp_k` so terraforming/owner changes never shift orbits or body indices!
    let lum_quarter = star.luminosity_solar.powf(0.25);
    let frost_line_au = (2.7 * star.luminosity_solar.sqrt()).clamp(0.45, 14.0);
    let primary_orbit_au = ((278.0 * lum_quarter / base_temp_k.max(70.0)).powi(2))
        .clamp(0.12 * lum_quarter, 18.0 * lum_quarter);

    // 2. Dole/Fogg geometric Bode-like accretion spacing
    // Cataclysmic remnants (BlackHole / Pulsar) retain fewer surviving/second-gen cores
    let is_cataclysmic = matches!(star.star_kind, StarKind::Pulsar | StarKind::BlackHole);
    let total_bodies = match star.star_kind {
        StarKind::BlackHole => (2 + (rng.next_u32() % 2)) as usize, // 2..=3 barren cores
        StarKind::Pulsar => (3 + (rng.next_u32() % 3)) as usize,    // 3..=5 pulsar planets
        StarKind::WhiteDwarf => (4 + (rng.next_u32() % 4)) as usize, // 4..=7 post-RGB survivors
        _ => (4 + (rng.next_u32() % 7)) as usize,                   // 4..=10 normal
    };
    let inner_count = if primary_orbit_au < 0.35 * lum_quarter {
        0
    } else {
        (rng.next_u32() as usize % (total_bodies.min(4))).min(total_bodies - 1)
    };
    let outer_count = total_bodies - 1 - inner_count;

    let mut orbits: Vec<f32> = Vec::with_capacity(total_bodies);

    // Build inner orbits stepping inward from primary_orbit_au
    let mut inner_orbits: Vec<f32> = Vec::with_capacity(inner_count);
    let mut cur_in = primary_orbit_au;
    for _ in 0..inner_count {
        cur_in /= rng.range(1.48, 1.92);
        if cur_in < 0.045 {
            break;
        }
        inner_orbits.push(cur_in);
    }
    inner_orbits.reverse();
    let primary_index = inner_orbits.len();
    orbits.extend_from_slice(&inner_orbits);
    orbits.push(primary_orbit_au);

    // Build outer orbits stepping outward from primary_orbit_au
    let mut cur_out = primary_orbit_au;
    for _ in 0..outer_count {
        cur_out *= rng.range(1.52, 2.08);
        orbits.push(cur_out);
    }

    // Ensure minimum body count even if primary was very close to star
    let min_bodies = match star.star_kind {
        StarKind::BlackHole => 2,
        StarKind::Pulsar => 3,
        _ => 4,
    };
    while orbits.len() < min_bodies {
        cur_out *= rng.range(1.55, 2.0);
        orbits.push(cur_out);
    }

    // Compute normalized mineral tint [Fe, Bo, Ge] for the primary world
    let m_sum = (input.iron_crust + input.bora_crust + input.germ_crust).max(1.0);
    let mineral_tint = [
        (input.iron_crust / m_sum).clamp(0.0, 1.0),
        (input.bora_crust / m_sum).clamp(0.0, 1.0),
        (input.germ_crust / m_sum).clamp(0.0, 1.0),
    ];

    // 3. Instantiate all bodies along the accreted orbits
    let mut bodies = Vec::with_capacity(orbits.len() + 3);
    for (idx, &orbit_au) in orbits.iter().enumerate() {
        let body_seed = rng.next_u32();
        let angle = rng.range(0.0, TAU);
        let suffix = ROMAN.get(idx).copied().unwrap_or("X");
        let name = format!("System #{} {}", input.planet_id, suffix);

        if idx == primary_index {
            // Anchored Primary World: directly driven by SI-STARS simulation state.
            // Use an isolated sub-RNG cloned from `rng` so terraforming or owner `HabPref`
            // changes can NEVER perturb the main RNG stream for sibling planets, belts, or TNOs.
            let mut primary_rng = rng.clone();
            let eff_hab = (input.base_hab + input.terra_bonus).clamp(0.05, 1.0);
            let radius_earth = grav_g.powf(0.45).clamp(0.55, 1.75);
            // Compute exact native baseline (terra_bonus = 0) using a cloned RNG
            let (native_bt, native_water_pct, native_atmo_density) = if input.terra_bonus > 0.005 {
                let mut native_rng = primary_rng.clone();
                let (n_bt, n_w, _, n_atmo, _, _, _, _, _, _, _) = classify_and_style_body(
                    star.star_kind,
                    orbit_au,
                    frost_line_au,
                    base_temp_k,
                    radius_earth,
                    false,
                    Some(input.base_hab.clamp(0.05, 1.0)),
                    0.0,
                    &mut native_rng,
                );
                (Some(n_bt), n_w, n_atmo)
            } else {
                (None, 0.0, 0.0)
            };
            let (
                body_type,
                water_pct,
                ice_pct,
                atmo_density,
                atmo_color_rgb,
                cloud_pct,
                has_rings,
                ring_inner,
                ring_outer,
                ring_color_rgb,
                moons_count,
            ) = classify_and_style_body(
                star.star_kind,
                orbit_au,
                frost_line_au,
                primary_temp_k,
                radius_earth,
                false,
                Some(eff_hab),
                input.terra_bonus,
                &mut primary_rng,
            );
            let (final_native_water, final_native_atmo, final_native_bt) =
                if input.terra_bonus > 0.005 {
                    (
                        native_water_pct,
                        native_atmo_density,
                        native_bt.filter(|&nb| nb != body_type),
                    )
                } else {
                    (water_pct, atmo_density, None)
                };

            let moons = generate_moons(
                star.star_kind,
                &name,
                body_type,
                primary_temp_k,
                has_rings,
                ring_outer,
                orbit_au,
                frost_line_au,
                moons_count,
                &mut primary_rng,
            );
            let actual_moons_count = moons.len() as u8;
            let primary_mass = (grav_g as f64) * (radius_earth as f64) * (radius_earth as f64);
            let primary_richness = [
                (input.iron_crust / 12.0).clamp(5.0, 100.0),
                (input.bora_crust / 12.0).clamp(5.0, 100.0),
                (input.germ_crust / 12.0).clamp(5.0, 100.0),
            ];

            bodies.push(SystemBodyView {
                name,
                orbit_au,
                orbit_angle_rad: angle,
                inclination_rad: primary_rng.range(-0.04, 0.04),
                eccentricity: primary_rng.range(0.01, 0.04),
                radius_earth,
                mass_earth: primary_mass,
                detail_tier: 1,
                mineral_richness: primary_richness,
                body_type,
                world_type: String::new(),
                temp_k: primary_temp_k,
                water_pct,
                ice_pct,
                atmo_density,
                atmo_color_rgb,
                cloud_pct,
                has_rings,
                ring_inner,
                ring_outer,
                ring_color_rgb,
                moons_count: actual_moons_count,
                moons,
                seed: body_seed,
                live_state: Some(PlanetLiveStateView {
                    owner: input.owner,
                    owner_color: input.owner_color.clone(),
                    pop_norm: input.pop_norm.clamp(0.0, 1.0),
                    has_starbase: input.has_starbase,
                    has_stargate: input.has_stargate,
                    has_jammer: input.has_jammer,
                    mineral_tint,
                    grav_g,
                    rad_mr,
                    terra_pct: (input.terra_bonus * 100.0).clamp(0.0, 100.0),
                    native_temp_k: base_temp_k,
                    native_rad_mr: base_rad_mr,
                    native_water_pct: final_native_water,
                    native_atmo_density: final_native_atmo,
                    native_body_type: final_native_bt,
                    ideal_temp_k: input.hab_pref.ideal_temp_k,
                    ideal_rad_mr: input.hab_pref.ideal_rad_mr,
                    ideal_water_pct: input.hab_pref.ideal_water_pct,
                    ideal_atmo_density: input.hab_pref.ideal_atmo_density,
                    inbound_mission_owner: 0,
                    inbound_mission_eta_yr: 0.0,
                }),
            });
        } else {
            // Companion accreted planet (or Dwarf / Plutoid on outer/tiny orbits)
            let eq_temp = (278.0 * lum_quarter / orbit_au.sqrt()).clamp(38.0, 1450.0);
            let beyond_frost = orbit_au >= frost_line_au * 0.92;
            let is_outermost = idx + 1 == orbits.len();
            let is_dwarf = (is_outermost && beyond_frost && rng.next_f32() < 0.42)
                || (!beyond_frost && orbit_au > frost_line_au * 0.62 && rng.next_f32() < 0.16);

            if is_dwarf && !is_cataclysmic {
                let radius_earth = rng.range(0.16, 0.34);
                let is_plutoid = eq_temp < 140.0;
                let dwarf_ice = if is_plutoid {
                    rng.range(0.45, 0.82)
                } else {
                    rng.range(0.08, 0.28)
                };
                let moons_n = if is_plutoid && rng.next_f32() < 0.45 {
                    1
                } else {
                    0
                };
                let moons = generate_moons(
                    star.star_kind,
                    &name,
                    BodyType::Dwarf,
                    eq_temp,
                    false,
                    0.0,
                    orbit_au,
                    frost_line_au,
                    moons_n,
                    &mut rng,
                );
                let actual_moons_count = moons.len() as u8;
                let dwarf_mass = compute_body_mass_earth(BodyType::Dwarf, radius_earth, &mut rng);
                let dwarf_richness =
                    compute_mineral_richness(BodyType::Dwarf, star.star_kind, &mut rng);
                bodies.push(SystemBodyView {
                    name,
                    orbit_au,
                    orbit_angle_rad: angle,
                    inclination_rad: rng.range(-0.18, 0.18),
                    eccentricity: rng.range(0.04, 0.16),
                    radius_earth,
                    mass_earth: dwarf_mass,
                    detail_tier: 2,
                    mineral_richness: dwarf_richness,
                    body_type: BodyType::Dwarf,
                    world_type: String::new(),
                    temp_k: eq_temp,
                    water_pct: 0.0,
                    ice_pct: dwarf_ice,
                    atmo_density: rng.range(0.0, 0.04),
                    atmo_color_rgb: if is_plutoid {
                        [0.72, 0.80, 0.92]
                    } else {
                        [0.68, 0.64, 0.60]
                    },
                    cloud_pct: 0.0,
                    has_rings: false,
                    ring_inner: 0.0,
                    ring_outer: 0.0,
                    ring_color_rgb: [0.7, 0.7, 0.7],
                    moons_count: actual_moons_count,
                    moons,
                    seed: body_seed,
                    live_state: None,
                });
                continue;
            }

            let is_gas = !is_cataclysmic
                && !(matches!(star.star_kind, StarKind::WhiteDwarf) && orbit_au <= 2.5)
                && beyond_frost
                && rng.next_f32() < 0.72;
            let radius_earth = if is_gas {
                if orbit_au > frost_line_au * 2.2 {
                    rng.range(3.6, 5.8)
                } else {
                    rng.range(6.8, 12.2)
                }
            } else {
                rng.range(0.35, 1.65)
            };

            let (
                body_type,
                water_pct,
                ice_pct,
                atmo_density,
                atmo_color_rgb,
                cloud_pct,
                has_rings,
                ring_inner,
                ring_outer,
                ring_color_rgb,
                moons_count,
            ) = classify_and_style_body(
                star.star_kind,
                orbit_au,
                frost_line_au,
                eq_temp,
                radius_earth,
                is_gas,
                None,
                0.0,
                &mut rng,
            );

            let moons = generate_moons(
                star.star_kind,
                &name,
                body_type,
                eq_temp,
                has_rings,
                ring_outer,
                orbit_au,
                frost_line_au,
                moons_count,
                &mut rng,
            );
            let actual_moons_count = moons.len() as u8;
            let body_mass = compute_body_mass_earth(body_type, radius_earth, &mut rng);
            let body_tier = compute_detail_tier(body_type, body_mass);
            let body_richness = compute_mineral_richness(body_type, star.star_kind, &mut rng);

            bodies.push(SystemBodyView {
                name,
                orbit_au,
                orbit_angle_rad: angle,
                inclination_rad: rng.range(-0.05, 0.05),
                eccentricity: rng.range(0.012, 0.045),
                radius_earth,
                mass_earth: body_mass,
                detail_tier: body_tier,
                mineral_richness: body_richness,
                body_type,
                world_type: String::new(),
                temp_k: eq_temp,
                water_pct,
                ice_pct,
                atmo_density,
                atmo_color_rgb,
                cloud_pct,
                has_rings,
                ring_inner,
                ring_outer,
                ring_color_rgb,
                moons_count: actual_moons_count,
                moons,
                seed: body_seed,
                live_state: None,
            });
        }
    }

    // 4. Optional intra-system astrophysical features: Main Asteroid / Debris Belt, Kuiper Belt & Comet
    // 4a. Main Asteroid Belt (or shattered Debris Belt around White Dwarf / Pulsar / Black Hole)
    let belt_prob = if is_cataclysmic {
        0.78
    } else if matches!(star.star_kind, StarKind::WhiteDwarf) {
        0.82
    } else {
        0.68
    };
    if rng.next_f32() < belt_prob {
        let mut insert_pos = None;
        for i in 0..bodies.len().saturating_sub(1) {
            let a = bodies[i].orbit_au;
            let b = bodies[i + 1].orbit_au;
            let is_rocky_a =
                !matches!(bodies[i].body_type, BodyType::GasGiant | BodyType::IceGiant);
            let is_giant_b = matches!(
                bodies[i + 1].body_type,
                BodyType::GasGiant | BodyType::IceGiant
            );
            if (is_rocky_a && is_giant_b) || (a < frost_line_au && b >= frost_line_au) {
                insert_pos = Some((i + 1, (a + b) * 0.5));
                break;
            }
        }
        // Cataclysmic remnants have no gas giants, so place a shattered Debris Belt in the outer/mid gap
        if insert_pos.is_none() && (is_cataclysmic || matches!(star.star_kind, StarKind::WhiteDwarf)) {
            if bodies.len() >= 2 {
                let mid = bodies.len() - 1;
                insert_pos = Some((mid, (bodies[mid - 1].orbit_au + bodies[mid].orbit_au) * 0.5));
            }
        }
        if let Some((pos, belt_au)) = insert_pos {
            let eq_temp = (278.0 * lum_quarter / belt_au.sqrt()).clamp(60.0, 420.0);
            let belt_name = if is_cataclysmic || matches!(star.star_kind, StarKind::WhiteDwarf) {
                "Debris Belt"
            } else {
                "Main Belt"
            };
            let belt_mass = compute_body_mass_earth(BodyType::AsteroidBelt, 0.0, &mut rng);
            let belt_richness =
                compute_mineral_richness(BodyType::AsteroidBelt, star.star_kind, &mut rng);
            bodies.insert(
                pos,
                SystemBodyView {
                    name: belt_name.to_string(),
                    orbit_au: belt_au,
                    orbit_angle_rad: rng.range(0.0, TAU),
                    inclination_rad: rng.range(-0.09, 0.09),
                    eccentricity: 0.0,
                    radius_earth: 0.0,
                    mass_earth: belt_mass,
                    detail_tier: 1,
                    mineral_richness: belt_richness,
                    body_type: BodyType::AsteroidBelt,
                    world_type: String::new(),
                    temp_k: eq_temp,
                    water_pct: 0.0,
                    ice_pct: if is_cataclysmic { 0.0 } else { 0.12 },
                    atmo_density: 0.0,
                    atmo_color_rgb: [0.72, 0.66, 0.58],
                    cloud_pct: 0.0,
                    has_rings: false,
                    ring_inner: 0.52,
                    ring_outer: 0.92,
                    ring_color_rgb: [0.76, 0.68, 0.58],
                    moons_count: 0,
                    moons: Vec::new(),
                    seed: rng.next_u32(),
                    live_state: None,
                },
            );
        }
    }

    // 4b. Kuiper Belt (outer icy rim — stripped/ejected in Pulsar & Black Hole supernovae, survives around White Dwarfs)
    if !is_cataclysmic && bodies.len() >= 5 && rng.next_f32() < 0.72 {
        let outer_au = bodies.last().map(|b| b.orbit_au).unwrap_or(5.0) * rng.range(1.38, 1.65);
        let eq_temp = (278.0 * lum_quarter / outer_au.sqrt()).clamp(28.0, 95.0);
        let kb_mass = compute_body_mass_earth(BodyType::KuiperBelt, 0.0, &mut rng);
        let kb_richness =
            compute_mineral_richness(BodyType::KuiperBelt, star.star_kind, &mut rng);
        bodies.push(SystemBodyView {
            name: "Kuiper Belt".to_string(),
            orbit_au: outer_au,
            orbit_angle_rad: rng.range(0.0, TAU),
            inclination_rad: rng.range(-0.12, 0.12),
            eccentricity: 0.0,
            radius_earth: 0.0,
            mass_earth: kb_mass,
            detail_tier: 1,
            mineral_richness: kb_richness,
            body_type: BodyType::KuiperBelt,
            world_type: String::new(),
            temp_k: eq_temp,
            water_pct: 0.0,
            ice_pct: 0.92,
            atmo_density: 0.0,
            atmo_color_rgb: [0.64, 0.84, 0.98],
            cloud_pct: 0.0,
            has_rings: false,
            ring_inner: 0.48,
            ring_outer: 0.95,
            ring_color_rgb: [0.68, 0.86, 1.0],
            moons_count: 0,
            moons: Vec::new(),
            seed: rng.next_u32(),
            live_state: None,
        });
    }

    // 4c. Eccentric Comets (0..=3): richer in systems with a Kuiper Belt or destabilized White Dwarf reservoirs;
    // vaporized/ejected around cataclysmic Pulsars & Black Holes.
    if !is_cataclysmic {
        let has_kuiper = bodies
            .iter()
            .any(|b| matches!(b.body_type, BodyType::KuiperBelt));
        let is_wd = matches!(star.star_kind, StarKind::WhiteDwarf);
        let p1 = if is_wd && has_kuiper {
            0.55
        } else if has_kuiper || is_wd {
            0.46
        } else {
            0.22
        };
        let p2 = if has_kuiper || is_wd { 0.42 } else { 0.18 };
        let p3 = if has_kuiper || is_wd { 0.30 } else { 0.0 };

        let mut comet_count = 0usize;
        if rng.next_f32() < p1 {
            comet_count = 1;
            if rng.next_f32() < p2 {
                comet_count = 2;
                if p3 > 0.0 && rng.next_f32() < p3 {
                    comet_count = 3;
                }
            }
        }

        const COMET_LETTERS: [char; 3] = ['A', 'B', 'C'];
        for ci in 0..comet_count {
            let prev_au = bodies.last().map(|b| b.orbit_au).unwrap_or(6.0);
            let comet_au = (prev_au * rng.range(1.12, 1.38)).max(1.2);
            let eq_temp = (278.0 * lum_quarter / comet_au.sqrt()).clamp(45.0, 260.0);
            let yr = 2400 + ((system_seed.wrapping_add((ci as u32) * 19)) % 95);
            let idx_num = ((system_seed.wrapping_add((ci as u32) * 7)) % 26) + 1;
            let prefix = if ci == 0 { "C" } else { "P" };
            let code = format!("{prefix}/{yr}-{}{idx_num}", COMET_LETTERS[ci]);
            let comet_rad = rng.range(0.0005, 0.0024); // ~3..15 km radius
            let comet_mass = compute_body_mass_earth(BodyType::Comet, comet_rad, &mut rng);
            let comet_richness =
                compute_mineral_richness(BodyType::Comet, star.star_kind, &mut rng);
            bodies.push(SystemBodyView {
                name: format!("Comet {code}"),
                orbit_au: comet_au,
                orbit_angle_rad: rng.range(0.0, TAU),
                inclination_rad: (if rng.next_f32() < 0.5 { -1.0 } else { 1.0 })
                    * rng.range(0.18, 0.58),
                eccentricity: rng.range(0.44, 0.70),
                radius_earth: comet_rad,
                mass_earth: comet_mass,
                detail_tier: 3,
                mineral_richness: comet_richness,
                body_type: BodyType::Comet,
                world_type: String::new(),
                temp_k: eq_temp,
                water_pct: 0.0,
                ice_pct: 0.85,
                atmo_density: 0.22,
                atmo_color_rgb: [0.48, 0.82, 1.0],
                cloud_pct: 0.0,
                has_rings: false,
                ring_inner: 0.0,
                ring_outer: 0.0,
                ring_color_rgb: [0.55, 0.82, 1.0],
                moons_count: 0,
                moons: Vec::new(),
                seed: rng.next_u32(),
                live_state: None,
            });
        }
    }

    // 4d. Individual Minor Asteroids outside main belts (3..=5 per system: Inner/Trojan/Centaur; Tier 3 & Tier 4)
    let max_body_au = bodies.last().map(|b| b.orbit_au).unwrap_or(6.0);
    let minor_count = (3 + (rng.next_u32() % 3)) as usize;
    const MINOR_LETTERS: [char; 5] = ['A', 'B', 'C', 'D', 'E'];
    for mi in 0..minor_count {
        let minor_au = rng.range((0.35 * lum_quarter).max(0.18), (max_body_au * 0.96).max(1.8));
        let eq_temp = (278.0 * lum_quarter / minor_au.sqrt()).clamp(32.0, 950.0);
        // Mix of larger Vesta/Pallas-scale asteroids (Tier 3) and smaller rocks (Tier 4)
        let is_large = mi < 2;
        let radius_earth = if is_large {
            rng.range(0.016, 0.052) // ~100..330 km radius
        } else {
            rng.range(0.0012, 0.0095) // ~8..60 km radius
        };
        let mass_earth = compute_body_mass_earth(BodyType::MinorAsteroid, radius_earth, &mut rng);
        let tier = compute_detail_tier(BodyType::MinorAsteroid, mass_earth);
        let richness = compute_mineral_richness(BodyType::MinorAsteroid, star.star_kind, &mut rng);
        let is_icy = !is_cataclysmic && eq_temp < 165.0;
        let code = 100 + ((system_seed.wrapping_add((mi as u32) * 137)) % 890);
        let label = if is_icy {
            format!("Centaur {code}-{}", MINOR_LETTERS[mi])
        } else {
            format!("Asteroid {code}-{}", MINOR_LETTERS[mi])
        };
        bodies.push(SystemBodyView {
            name: label,
            orbit_au: minor_au,
            orbit_angle_rad: rng.range(0.0, TAU),
            inclination_rad: (if rng.next_f32() < 0.5 { -1.0 } else { 1.0 })
                * rng.range(0.10, 0.34),
            eccentricity: rng.range(0.06, 0.28),
            radius_earth,
            mass_earth,
            detail_tier: tier,
            mineral_richness: richness,
            body_type: BodyType::MinorAsteroid,
            world_type: String::new(),
            temp_k: eq_temp,
            water_pct: 0.0,
            ice_pct: if is_icy { rng.range(0.35, 0.75) } else { 0.0 },
            atmo_density: 0.0,
            atmo_color_rgb: if is_icy {
                [0.64, 0.80, 0.94]
            } else {
                [0.68, 0.62, 0.54]
            },
            cloud_pct: 0.0,
            has_rings: false,
            ring_inner: 0.0,
            ring_outer: 0.0,
            ring_color_rgb: [0.68, 0.64, 0.60],
            moons_count: 0,
            moons: Vec::new(),
            seed: rng.next_u32(),
            live_state: None,
        });
    }

    // 4e. Trans-Neptunian Objects (TNOs / Plutoids) beyond Kuiper Belt in non-cataclysmic systems (1..=2, Tier 2)
    let has_kuiper_belt = bodies
        .iter()
        .any(|b| matches!(b.body_type, BodyType::KuiperBelt));
    if !is_cataclysmic && has_kuiper_belt {
        let tno_count = if rng.next_f32() < 0.48 { 2 } else { 1 };
        let mut tno_au = bodies
            .iter()
            .filter(|b| matches!(b.body_type, BodyType::KuiperBelt))
            .map(|b| b.orbit_au)
            .next()
            .unwrap_or(max_body_au)
            * rng.range(1.12, 1.28);
        for ti in 0..tno_count {
            if ti > 0 {
                tno_au *= rng.range(1.16, 1.34);
            }
            let eq_temp = (278.0 * lum_quarter / tno_au.sqrt()).clamp(24.0, 75.0);
            let radius_earth = rng.range(0.11, 0.24); // Pluto/Eris/Makemake scale
            let mass_earth = compute_body_mass_earth(BodyType::Dwarf, radius_earth, &mut rng);
            let richness = compute_mineral_richness(BodyType::Dwarf, star.star_kind, &mut rng);
            let code = 2000 + ((system_seed.wrapping_add((ti as u32) * 311)) % 7900);
            bodies.push(SystemBodyView {
                name: format!("TNO {code}"),
                orbit_au: tno_au,
                orbit_angle_rad: rng.range(0.0, TAU),
                inclination_rad: (if rng.next_f32() < 0.5 { -1.0 } else { 1.0 })
                    * rng.range(0.14, 0.36),
                eccentricity: rng.range(0.12, 0.30),
                radius_earth,
                mass_earth,
                detail_tier: 2,
                mineral_richness: richness,
                body_type: BodyType::Dwarf,
                world_type: String::new(),
                temp_k: eq_temp,
                water_pct: 0.0,
                ice_pct: rng.range(0.62, 0.92),
                atmo_density: rng.range(0.0, 0.03),
                atmo_color_rgb: [0.76, 0.84, 0.96],
                cloud_pct: 0.0,
                has_rings: false,
                ring_inner: 0.0,
                ring_outer: 0.0,
                ring_color_rgb: [0.72, 0.78, 0.86],
                moons_count: 0,
                moons: Vec::new(),
                seed: rng.next_u32(),
                live_state: None,
            });
        }
    }

    // Keep bodies strictly sorted by semi-major axis (orbit_au) and preserve primary_index
    bodies.sort_by(|a, b| a.orbit_au.total_cmp(&b.orbit_au));
    for i in 1..bodies.len() {
        if bodies[i].orbit_au <= bodies[i - 1].orbit_au {
            bodies[i].orbit_au = bodies[i - 1].orbit_au + 0.005;
        }
    }
    let primary_index = bodies
        .iter()
        .position(|b| b.live_state.is_some())
        .unwrap_or(0);

    let mut sys = StarSystemView {
        planet_id: input.planet_id,
        system_seed,
        star,
        companion_star,
        primary_index,
        bodies,
    };
    assign_world_types(&mut sys);
    sys
}

/// All 101 visible Worldsmith world type IDs (MIT, ovidiuvio/worldsmith).
pub const WORLDSMITH_TYPES: &[&str] = &[
    // Telluric / Dry
    "desert", "arid", "savannah", "dune", "badlands", "salt-flat", "rust-desert", "storm-marble",
    // Telluric / Wet & Fertile & Temperate
    "ocean", "continental", "terran", "tropical", "jungle", "swamp", "archipelago", "pelagic",
    "forest", "atoll", "mediterranean", "boreal", "monsoon", "steppes", "prairie", "highland",
    "super-earth", "emerald-world", "crimson-forest", "haze-ocean",
    // Telluric / Cold
    "arctic", "tundra", "alpine", "glacial", "snow", "ice", "frozen", "subsurface-ocean",
    "eyeball", "ember-ice", "geothermal", "ochre-fracture", "tholin-mosaic", "sage-ice",
    "teal-ice", "ash-rust", "rose-slate", "two-tone-moon", "dark-ice-moon", "grooved-ice-moon",
    // Telluric / Volcanic, Sterile & Exotic
    "lava", "molten", "ash", "sulfuric", "crimson-ember", "barren", "toxic", "greenhouse",
    "irradiated", "hydrocarbon", "ammonia", "carbon", "crystalline", "metallic",
    "tidally-locked", "jasper-marble", "olive-marble", "industrial-wasteland",
    // Special / Biological, Habitable & Artificial
    "bioluminescent", "fungal", "gaia-world", "tomb-world", "relic-world",
    "ecumenopolis", "hive-world", "machine-world", "nanite-world", "cybernetic",
    // Megastructures & Anomalies
    "ring-world", "noetic-loom", "dyson-swarm", "crescent", "broken", "shattered", "shrouded",
    // Gas & Ice Giants (17)
    "gas-giant", "hot-gas-giant", "temperate-gas-giant", "cold-gas-giant", "ice-giant",
    "hot-jupiter", "gas-methane", "gas-hydrogen", "gas-helium", "azure-giant", "alkali-giant",
    "rose-giant", "cobalt-giant", "furnace-giant", "verdant-giant", "haze-dwarf",
    "biosphere-giant",
    // Belts
    "asteroids",
];

#[inline]
fn ws_hash(seed: u32, salt: u32) -> u32 {
    let mut x = seed ^ salt.wrapping_mul(0x9E37_79B9);
    x ^= x >> 16;
    x = x.wrapping_mul(0x7FEB_352D);
    x ^= x >> 15;
    x = x.wrapping_mul(0x846C_A68B);
    x ^ (x >> 16)
}

#[inline]
fn ws_pick<'a>(seed: u32, salt: u32, list: &'a [&'a str]) -> &'a str {
    list[(ws_hash(seed, salt) as usize) % list.len()]
}

#[allow(clippy::too_many_arguments)]
fn classify_world_type(
    body_type: BodyType,
    star: &StarView,
    temp_k: f32,
    water_pct: f32,
    ice_pct: f32,
    atmo_density: f32,
    cloud_pct: f32,
    mass_earth: f64,
    orbit_au: f32,
    mineral_richness: [f32; 3],
    live_state: Option<&PlanetLiveStateView>,
    is_moon: bool,
    seed: u32,
) -> &'static str {
    match body_type {
        BodyType::Comet | BodyType::MinorAsteroid => return "",
        BodyType::AsteroidBelt | BodyType::KuiperBelt => return "asteroids",
        _ => {}
    }

    let h0 = ws_hash(seed, 1);
    let r0 = (h0 & 0xFFFF) as f32 / 65535.0;

    // 1. Civilization / endgame world evolution for colonized worlds
    if let Some(ls) = live_state {
        if ls.owner > 0 && !is_moon {
            if ls.pop_norm >= 0.88 {
                return ws_pick(
                    seed,
                    11,
                    &[
                        "ecumenopolis",
                        "cybernetic",
                        "machine-world",
                        "nanite-world",
                        "hive-world",
                    ],
                );
            }
            if ls.pop_norm >= 0.65 && ls.terra_pct < 20.0 && r0 < 0.28 {
                return "industrial-wasteland";
            }
            if ls.terra_pct >= 85.0 && matches!(body_type, BodyType::Terrestrial | BodyType::Oceanic)
            {
                return "gaia-world";
            }
        }
    }

    // 2. Gas & Ice Giants (all 17 Worldsmith gas types)
    if matches!(body_type, BodyType::GasGiant | BodyType::IceGiant) {
        if temp_k >= 1200.0 {
            return ws_pick(seed, 21, &["furnace-giant", "hot-jupiter"]);
        }
        if temp_k >= 650.0 {
            return ws_pick(seed, 22, &["hot-gas-giant", "alkali-giant", "cobalt-giant"]);
        }
        if temp_k >= 260.0 {
            return ws_pick(
                seed,
                23,
                &[
                    "temperate-gas-giant",
                    "biosphere-giant",
                    "rose-giant",
                    "azure-giant",
                    "gas-giant",
                ],
            );
        }
        if body_type == BodyType::IceGiant || temp_k < 120.0 {
            return ws_pick(
                seed,
                24,
                &[
                    "ice-giant",
                    "gas-methane",
                    "verdant-giant",
                    "azure-giant",
                    "haze-dwarf",
                ],
            );
        }
        return ws_pick(
            seed,
            25,
            &[
                "cold-gas-giant",
                "gas-hydrogen",
                "gas-helium",
                "gas-giant",
                "haze-dwarf",
            ],
        );
    }

    // 3. Rare anomalies, precursor worlds & megastructures (~2.5% of non-moon planets)
    if !is_moon && r0 < 0.025 {
        let h_anom = ws_hash(seed, 31) % 100;
        return match h_anom {
            0..=14 => "relic-world",
            15..=28 => "tomb-world",
            29..=42 => "bioluminescent",
            43..=54 => "fungal",
            55..=65 => "broken",
            66..=74 => "shattered",
            75..=82 => "shrouded",
            83..=88 => "ring-world",
            89..=93 => "dyson-swarm",
            94..=97 => "noetic-loom",
            _ => "crescent",
        };
    }

    let is_red_star = matches!(star.star_kind, StarKind::BrownDwarf)
        || star.spectral_class.starts_with('M')
        || star.temp_k < 3900.0;
    let is_high_rad_star = matches!(
        star.star_kind,
        StarKind::Pulsar | StarKind::WhiteDwarf | StarKind::BlackHole
    );
    let rad_mr = live_state.map(|ls| ls.rad_mr).unwrap_or(0.0);
    let max_mineral = mineral_richness[0]
        .max(mineral_richness[1])
        .max(mineral_richness[2]);

    match body_type {
        BodyType::Terrestrial => {
            if is_red_star && r0 < 0.35 {
                return ws_pick(seed, 41, &["crimson-forest", "tidally-locked", "eyeball"]);
            }
            if mass_earth >= 2.2 && r0 < 0.45 {
                return "super-earth";
            }
            if temp_k < 268.0 {
                return ws_pick(
                    seed,
                    42,
                    &["boreal", "alpine", "tundra", "highland", "steppes"],
                );
            }
            if temp_k > 296.0 && water_pct > 0.35 {
                return ws_pick(
                    seed,
                    43,
                    &["tropical", "jungle", "emerald-world", "monsoon", "swamp"],
                );
            }
            if r0 > 0.92 {
                return ws_pick(seed, 44, &["gaia-world", "bioluminescent", "fungal"]);
            }
            ws_pick(
                seed,
                45,
                &[
                    "terran",
                    "continental",
                    "mediterranean",
                    "forest",
                    "prairie",
                    "savannah",
                    "highland",
                    "steppes",
                ],
            )
        }
        BodyType::Oceanic => {
            if water_pct >= 0.88 {
                return ws_pick(seed, 51, &["pelagic", "haze-ocean", "ocean"]);
            }
            if temp_k >= 292.0 {
                return ws_pick(
                    seed,
                    52,
                    &["atoll", "archipelago", "emerald-world", "monsoon", "swamp"],
                );
            }
            ws_pick(
                seed,
                53,
                &["ocean", "archipelago", "pelagic", "haze-ocean", "atoll"],
            )
        }
        BodyType::Desert => {
            if orbit_au < 0.25 && is_red_star {
                return "tidally-locked";
            }
            if cloud_pct >= 0.35 && r0 < 0.30 {
                return "storm-marble";
            }
            if temp_k >= 340.0 {
                return ws_pick(seed, 61, &["dune", "badlands", "rust-desert", "desert"]);
            }
            ws_pick(
                seed,
                62,
                &[
                    "desert",
                    "arid",
                    "savannah",
                    "badlands",
                    "salt-flat",
                    "rust-desert",
                    "dune",
                ],
            )
        }
        BodyType::Volcanic => {
            if temp_k >= 950.0 {
                return ws_pick(seed, 71, &["molten", "lava", "crimson-ember"]);
            }
            if temp_k < 260.0 {
                return ws_pick(seed, 72, &["ember-ice", "geothermal", "crimson-ember"]);
            }
            if atmo_density >= 0.45 {
                return ws_pick(seed, 73, &["sulfuric", "ash", "lava"]);
            }
            ws_pick(seed, 74, &["lava", "ash", "sulfuric", "crimson-ember", "molten"])
        }
        BodyType::Ice => {
            if is_moon {
                if atmo_density >= 0.35 {
                    return ws_pick(seed, 81, &["hydrocarbon", "ammonia"]);
                }
                return ws_pick(
                    seed,
                    82,
                    &[
                        "subsurface-ocean",
                        "grooved-ice-moon",
                        "dark-ice-moon",
                        "sage-ice",
                        "teal-ice",
                        "ochre-fracture",
                        "tholin-mosaic",
                        "rose-slate",
                    ],
                );
            }
            if atmo_density >= 0.45 && temp_k < 180.0 {
                return ws_pick(seed, 83, &["hydrocarbon", "ammonia"]);
            }
            if temp_k >= 210.0 {
                return ws_pick(
                    seed,
                    84,
                    &[
                        "glacial",
                        "arctic",
                        "snow",
                        "tundra",
                        "alpine",
                        "eyeball",
                        "geothermal",
                        "ember-ice",
                    ],
                );
            }
            ws_pick(
                seed,
                85,
                &[
                    "ice",
                    "frozen",
                    "subsurface-ocean",
                    "sage-ice",
                    "teal-ice",
                    "ochre-fracture",
                    "tholin-mosaic",
                    "rose-slate",
                ],
            )
        }
        BodyType::Rock | BodyType::Dwarf => {
            if is_high_rad_star || rad_mr >= 75.0 {
                return ws_pick(seed, 91, &["irradiated", "tomb-world"]);
            }
            if atmo_density >= 0.65 {
                return ws_pick(seed, 92, &["greenhouse", "toxic", "sulfuric"]);
            }
            if is_moon {
                if ice_pct >= 0.45 {
                    return ws_pick(
                        seed,
                        93,
                        &[
                            "two-tone-moon",
                            "dark-ice-moon",
                            "grooved-ice-moon",
                            "ochre-fracture",
                            "ash-rust",
                        ],
                    );
                }
                return ws_pick(
                    seed,
                    94,
                    &["barren", "two-tone-moon", "ash-rust", "metallic", "carbon"],
                );
            }
            if max_mineral >= 0.72 {
                return ws_pick(
                    seed,
                    95,
                    &[
                        "metallic",
                        "crystalline",
                        "carbon",
                        "jasper-marble",
                        "olive-marble",
                    ],
                );
            }
            ws_pick(
                seed,
                96,
                &[
                    "barren",
                    "metallic",
                    "carbon",
                    "crystalline",
                    "ash-rust",
                    "jasper-marble",
                    "olive-marble",
                    "toxic",
                ],
            )
        }
        BodyType::GasGiant
        | BodyType::IceGiant
        | BodyType::AsteroidBelt
        | BodyType::KuiperBelt
        | BodyType::Comet
        | BodyType::MinorAsteroid => unreachable!(),
    }
}

/// Deterministically assigns a Worldsmith 101-type ID (`world_type`) to every planet, dwarf,
/// belt, and moon in `sys`. Call after `generate_star_system` and after any live terraforming
/// or colony state overlay.
pub fn assign_world_types(sys: &mut StarSystemView) {
    let star = sys.star.clone();
    for body in &mut sys.bodies {
        body.world_type = classify_world_type(
            body.body_type,
            &star,
            body.temp_k,
            body.water_pct,
            body.ice_pct,
            body.atmo_density,
            body.cloud_pct,
            body.mass_earth,
            body.orbit_au,
            body.mineral_richness,
            body.live_state.as_ref(),
            false,
            body.seed,
        )
        .to_string();

        for moon in &mut body.moons {
            if moon.is_irregular {
                moon.world_type.clear();
            } else {
                moon.world_type = classify_world_type(
                    moon.body_type,
                    &star,
                    moon.temp_k,
                    moon.water_pct,
                    moon.ice_pct,
                    moon.atmo_density,
                    moon.cloud_pct,
                    moon.mass_earth,
                    body.orbit_au,
                    body.mineral_richness,
                    None,
                    true,
                    moon.seed,
                )
                .to_string();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_input(planet_id: usize, hab: f32, terra: f32, pop_norm: f32) -> PrimaryWorldInput {
        PrimaryWorldInput {
            map_seed: 123456,
            planet_id,
            base_hab: hab,
            terra_bonus: terra,
            iron_crust: 800.0,
            bora_crust: 600.0,
            germ_crust: 900.0,
            owner: 1,
            owner_color: "#38bdf8".to_string(),
            pop_norm,
            has_starbase: true,
            has_stargate: true,
            has_jammer: true,
            hab_pref: HabPref::default(),
        }
    }

    #[test]
    fn deterministic_and_valid_orbits() {
        let inp = sample_input(42, 0.85, 0.0, 0.5);
        let a = generate_star_system(&inp);
        let b = generate_star_system(&inp);

        assert_eq!(a.system_seed, b.system_seed);
        assert_eq!(a.primary_index, b.primary_index);
        assert_eq!(a.bodies.len(), b.bodies.len());
        assert!((4..=24).contains(&a.bodies.len()));
        assert!(a.primary_index < a.bodies.len());

        // Strictly increasing orbits
        for w in a.bodies.windows(2) {
            assert!(w[1].orbit_au > w[0].orbit_au);
        }

        // Only primary body carries live_state, and all moons have valid strictly increasing orbits
        for (i, body) in a.bodies.iter().enumerate() {
            assert_eq!(body.live_state.is_some(), i == a.primary_index);
            assert_eq!(body.moons.len(), body.moons_count as usize);
            for m in &body.moons {
                assert!(m.orbit_radius_planet > 1.4);
            }
            for w in body.moons.windows(2) {
                assert!(w[1].orbit_radius_planet > w[0].orbit_radius_planet);
            }
        }
    }

    #[test]
    fn live_state_and_terraforming_affect_primary_world() {
        let raw = generate_star_system(&sample_input(77, 0.25, 0.0, 0.1));
        let terra = generate_star_system(&sample_input(77, 0.25, 0.40, 0.85));

        let p_raw = &raw.bodies[raw.primary_index];
        let p_terra = &terra.bodies[terra.primary_index];

        // Terraforming moderates temperature closer to 288 K
        assert!(
            (p_terra.temp_k - 288.0).abs() < (p_raw.temp_k - 288.0).abs(),
            "expected terraforming to moderate temp: raw={}K, terra={}K",
            p_raw.temp_k,
            p_terra.temp_k
        );

        let ls = p_terra.live_state.as_ref().expect("primary live state");
        assert!((ls.pop_norm - 0.85).abs() < 1e-4);
        assert!(ls.has_starbase);
        assert!(ls.has_stargate);
        assert!(ls.has_jammer);
    }

    #[test]
    fn generates_belts_dwarfs_and_comets_across_systems() {
        let mut saw_belt = false;
        let mut saw_kuiper = false;
        let mut saw_dwarf = false;
        let mut saw_comet = false;
        for id in 1..=60 {
            let sys = generate_star_system(&sample_input(id, 0.65, 0.0, 0.2));
            assert!(sys.bodies[sys.primary_index].live_state.is_some());
            for w in sys.bodies.windows(2) {
                assert!(w[1].orbit_au > w[0].orbit_au);
            }
            for b in &sys.bodies {
                match b.body_type {
                    BodyType::AsteroidBelt => saw_belt = true,
                    BodyType::KuiperBelt => saw_kuiper = true,
                    BodyType::Dwarf => saw_dwarf = true,
                    BodyType::Comet => saw_comet = true,
                    _ => {}
                }
            }
        }
        assert!(
            saw_belt,
            "expected Main Asteroid Belt in at least one system"
        );
        assert!(saw_kuiper, "expected Kuiper Belt in at least one system");
        assert!(saw_dwarf, "expected Dwarf planet in at least one system");
        assert!(saw_comet, "expected Comet in at least one system");
    }

    #[test]
    fn generates_binary_and_exotic_stars() {
        let mut saw_binary = false;
        let mut saw_brown = false;
        let mut saw_white = false;
        let mut saw_pulsar = false;
        let mut saw_bh = false;
        for id in 1..=350 {
            let hab = if id % 3 == 0 { 0.12 } else { 0.55 };
            let sys = generate_star_system(&sample_input(id, hab, 0.0, 0.1));
            if sys.companion_star.is_some() {
                saw_binary = true;
            }
            match sys.star.star_kind {
                StarKind::BrownDwarf => saw_brown = true,
                StarKind::WhiteDwarf => saw_white = true,
                StarKind::Pulsar => saw_pulsar = true,
                StarKind::BlackHole => saw_bh = true,
                StarKind::MainSequence => {}
            }
        }
        assert!(saw_binary, "expected Binary star system");
        assert!(saw_brown, "expected Brown Dwarf");
        assert!(saw_white, "expected White Dwarf");
        assert!(saw_pulsar, "expected Pulsar");
        assert!(saw_bh, "expected Black Hole");
    }

    #[test]
    fn remnant_systems_follow_astrophysical_rules() {
        let mut checked_cataclysmic = 0;
        let mut checked_wd = 0;
        for id in 1..=350 {
            let hab = if id % 3 == 0 { 0.12 } else { 0.55 };
            let sys = generate_star_system(&sample_input(id, hab, 0.0, 0.1));
            match sys.star.star_kind {
                StarKind::Pulsar | StarKind::BlackHole => {
                    checked_cataclysmic += 1;
                    for b in &sys.bodies {
                        assert!(
                            !matches!(
                                b.body_type,
                                BodyType::Terrestrial
                                    | BodyType::Oceanic
                                    | BodyType::Ice
                                    | BodyType::GasGiant
                                    | BodyType::IceGiant
                                    | BodyType::KuiperBelt
                                    | BodyType::Comet
                            ),
                            "unexpected {:?} around {:?}",
                            b.body_type,
                            sys.star.star_kind
                        );
                        assert!(
                            !b.has_rings,
                            "rings should not survive around {:?}",
                            sys.star.star_kind
                        );
                    }
                }
                StarKind::WhiteDwarf => {
                    checked_wd += 1;
                    for b in &sys.bodies {
                        if b.orbit_au <= 2.5 {
                            assert!(
                                !matches!(
                                    b.body_type,
                                    BodyType::Terrestrial
                                        | BodyType::Oceanic
                                        | BodyType::GasGiant
                                        | BodyType::IceGiant
                                ),
                                "inner WD orbit should not have {:?} at {} AU",
                                b.body_type,
                                b.orbit_au
                            );
                        }
                    }
                }
                _ => {}
            }
        }
        assert!(checked_cataclysmic > 0);
        assert!(checked_wd > 0);
    }

    #[test]
    fn star_system_layout_is_invariant_under_terraforming_and_owner_change() {
        let cold_pref = HabPref {
            ideal_temp_k: 185.0,
            ideal_grav_g: 0.72,
            ideal_rad_mr: 45.0,
            ideal_water_pct: 0.25,
            ideal_atmo_density: 0.55,
        };
        let hot_pref = HabPref {
            ideal_temp_k: 368.0,
            ideal_grav_g: 1.45,
            ideal_rad_mr: 52.0,
            ideal_water_pct: 0.14,
            ideal_atmo_density: 0.45,
        };
        for pid in 1..=100 {
            let base_hab = 0.15 + ((pid * 37) % 80) as f32 / 100.0;
            let mut inp0 = sample_input(pid, base_hab, 0.0, 0.0);
            inp0.owner = 0;
            let s0 = generate_star_system(&inp0);

            let mut inp1 = sample_input(pid, base_hab, 0.42, 0.8);
            inp1.owner = 2;
            inp1.hab_pref = cold_pref;
            let s1 = generate_star_system(&inp1);

            let mut inp2 = sample_input(pid, base_hab, 0.45, 0.95);
            inp2.owner = 5;
            inp2.hab_pref = hot_pref;
            let s2 = generate_star_system(&inp2);

            for other in [&s1, &s2] {
                assert_eq!(s0.primary_index, other.primary_index, "pid={pid}");
                assert_eq!(s0.bodies.len(), other.bodies.len(), "pid={pid}");
                for (bi, (b0, bo)) in s0.bodies.iter().zip(other.bodies.iter()).enumerate() {
                    assert_eq!(b0.name, bo.name, "pid={pid} bi={bi}");
                    assert!(
                        (b0.orbit_au - bo.orbit_au).abs() < 1e-5,
                        "pid={pid} bi={bi} orbit shifted {} -> {}",
                        b0.orbit_au,
                        bo.orbit_au
                    );
                    if bi != s0.primary_index {
                        assert_eq!(b0.body_type, bo.body_type, "pid={pid} bi={bi}");
                    }
                }
            }
        }
    }

    #[test]
    fn worldsmith_types_catalog_and_assignment_are_valid() {
        let unique: std::collections::HashSet<&str> = WORLDSMITH_TYPES.iter().copied().collect();
        assert_eq!(unique.len(), 101, "expected 101 unique Worldsmith types");

        let mut seen = std::collections::HashSet::<String>::new();
        for id in 0..250 {
            let hab = ((id % 10) as f32) * 0.1;
            let pop = if id % 7 == 0 { 0.92 } else { 0.2 };
            let mut inp = sample_input(id, hab, if id % 9 == 0 { 0.9 } else { 0.0 }, pop);
            if id % 7 == 0 {
                inp.owner = 1;
            }
            let sys = generate_star_system(&inp);
            for b in &sys.bodies {
                if matches!(b.body_type, BodyType::Comet | BodyType::MinorAsteroid) {
                    assert!(b.world_type.is_empty());
                } else {
                    assert!(
                        unique.contains(b.world_type.as_str()),
                        "invalid world_type '{}' for {:?}",
                        b.world_type,
                        b.body_type
                    );
                    seen.insert(b.world_type.clone());
                }
                for m in &b.moons {
                    if m.is_irregular || matches!(m.body_type, BodyType::Comet | BodyType::MinorAsteroid) {
                        assert!(m.world_type.is_empty());
                    } else {
                        assert!(
                            unique.contains(m.world_type.as_str()),
                            "invalid moon world_type '{}'",
                            m.world_type
                        );
                        seen.insert(m.world_type.clone());
                    }
                }
            }
        }
        assert!(
            seen.len() >= 60,
            "expected broad Worldsmith type diversity across 250 systems, got {}",
            seen.len()
        );
    }
}
