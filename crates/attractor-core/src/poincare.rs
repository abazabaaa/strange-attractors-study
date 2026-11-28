//! Oriented Poincaré cross-section detector with linear crossing interpolation.
//!
//! - Lorenz: upward crossings of the exact horizontal plane z = rho - 1
//!   (containing both nonzero equilibria C+ and C- for rho > 1), returning (x, y).
//! - Rössler: crossings of the half-plane x = 0 with dx/dt > 0 and y < 0,
//!   returning (-y, z) where period-1/2/4/chaos cleanly appear.
//! - Hénon: discrete 2D map itself IS a Poincaré-like return section (x_n, y_n).

use crate::systems::{AttractorConfig, AttractorKind};

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PoincareCrossing {
    pub u: f64,
    pub v: f64,
    pub metric: f32,
}

/// Detect an oriented Poincaré section crossing between `prev` and `next`,
/// returning both the 2D section crossing and the exact 3D physical intersection point.
#[inline]
pub fn detect_crossing_full(
    cfg: &AttractorConfig,
    prev: [f64; 3],
    next: [f64; 3],
) -> Option<(PoincareCrossing, [f64; 3])> {
    match cfg.kind {
        AttractorKind::Lorenz => {
            if cfg.p2 <= 1.0 {
                return None;
            }
            let z0 = cfg.p2 - 1.0;
            if prev[2] < z0 && next[2] >= z0 {
                let dz = next[2] - prev[2];
                if dz.abs() < 1e-15 {
                    return None;
                }
                let alpha = ((z0 - prev[2]) / dz).clamp(0.0, 1.0);
                let x = prev[0] + alpha * (next[0] - prev[0]);
                let y = prev[1] + alpha * (next[1] - prev[1]);
                let s = [x, y, z0];
                Some((
                    PoincareCrossing {
                        u: x,
                        v: y,
                        metric: cfg.point_metric(s),
                    },
                    s,
                ))
            } else {
                None
            }
        }
        AttractorKind::Rossler => {
            // Half-plane x = 0, dx/dt > 0 (prev.x < 0 <= next.x), lower half y < 0
            if prev[0] < 0.0 && next[0] >= 0.0 {
                let dx = next[0] - prev[0];
                if dx.abs() < 1e-15 {
                    return None;
                }
                let alpha = (-prev[0] / dx).clamp(0.0, 1.0);
                let y = prev[1] + alpha * (next[1] - prev[1]);
                let z = prev[2] + alpha * (next[2] - prev[2]);
                if y < 0.0 {
                    let s = [0.0, y, z];
                    Some((
                        PoincareCrossing {
                            u: -y, // radial distance from origin along negative y-axis
                            v: z,
                            metric: cfg.point_metric(s),
                        },
                        s,
                    ))
                } else {
                    None
                }
            } else {
                None
            }
        }
        AttractorKind::Henon => Some((
            PoincareCrossing {
                u: next[0],
                v: next[1],
                metric: cfg.point_metric(next),
            },
            next,
        )),
    }
}

/// Detect an oriented Poincaré section crossing between `prev` and `next`.
#[inline]
pub fn detect_crossing(
    cfg: &AttractorConfig,
    prev: [f64; 3],
    next: [f64; 3],
) -> Option<PoincareCrossing> {
    detect_crossing_full(cfg, prev, next).map(|(c, _)| c)
}

/// Detect exact temporal orbit period `p in 1..=8` from a single trajectory's
/// chronological Poincaré crossings `[(u, v)]`. Returns `0` when chaotic/aperiodic
/// or when fewer than 16 crossings are available.
pub fn estimate_orbit_period(crossings_uv: &[[f64; 2]], tol: f64) -> u32 {
    let n = crossings_uv.len();
    if n < 16 {
        return 0;
    }
    let tol2 = tol * tol;
    for p in 1..=8usize {
        let check_len = (p * 3).max(12).min(n - p);
        let start = n - check_len;
        let mut matches = true;
        for i in start..n {
            let du = crossings_uv[i][0] - crossings_uv[i - p][0];
            let dv = crossings_uv[i][1] - crossings_uv[i - p][1];
            if du * du + dv * dv > tol2 {
                matches = false;
                break;
            }
        }
        if matches {
            return p as u32;
        }
    }
    0
}

/// Canonical 2D bounding box [u_min, u_max, v_min, v_max] for the Poincaré view.
pub fn section_bounds(cfg: &AttractorConfig) -> [f64; 4] {
    match cfg.kind {
        AttractorKind::Lorenz => [-22.0, 22.0, -28.0, 28.0],
        AttractorKind::Rossler => [0.0, 15.0, -0.5, 2.5],
        AttractorKind::Henon => [-1.5, 1.5, -0.45, 0.45],
    }
}

/// Exact 4 normalized 3D corners of the Poincaré section patch, derived from
/// `section_bounds(cfg)` and `cfg.normalize(...)` so the 3D overlay matches
/// `detect_crossing` and `fixed_points` with zero coordinate drift.
pub fn section_plane_corners(cfg: &AttractorConfig) -> [[f32; 3]; 4] {
    let [u_min, u_max, v_min, v_max] = section_bounds(cfg);
    match cfg.kind {
        AttractorKind::Lorenz => {
            let z0 = cfg.p2 - 1.0;
            [
                cfg.normalize([u_min, v_min, z0]),
                cfg.normalize([u_max, v_min, z0]),
                cfg.normalize([u_max, v_max, z0]),
                cfg.normalize([u_min, v_max, z0]),
            ]
        }
        AttractorKind::Rossler => {
            // Half-plane x = 0, y = -u in [-u_max, -u_min], z = v in [v_min, v_max]
            [
                cfg.normalize([0.0, -u_min, v_min]),
                cfg.normalize([0.0, -u_max, v_min]),
                cfg.normalize([0.0, -u_max, v_max]),
                cfg.normalize([0.0, -u_min, v_max]),
            ]
        }
        AttractorKind::Henon => [
            cfg.normalize([u_min, v_min, 0.0]),
            cfg.normalize([u_max, v_min, 0.0]),
            cfg.normalize([u_max, v_max, 0.0]),
            cfg.normalize([u_min, v_max, 0.0]),
        ],
    }
}
