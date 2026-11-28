//! High-resolution bifurcation diagram & largest Lyapunov exponent sweep:
//! - Lorenz: sweeps rho in [0.5, 45.0], settling transient preturbulence adaptively
//!   and recording local maxima of z(t) (or settled equilibrium z).
//! - Rössler: sweeps c in [1.5, 6.2], settling slow near-bifurcation transients
//!   and recording late Poincaré crossings (-y on x=0, y<0, dx/dt>0) to clearly
//!   resolve the Feigenbaum period-doubling cascade (1 -> 2 -> 4 -> 8 -> chaos).
//! - Hénon: sweeps a in [0.2, 1.42] (at current b), recording x_n iterates and
//!   preserving exact tangent collapse (superstable cycles -> lambda_1 = -inf).

use crate::integrator::{is_escaped, step_state, step_state_and_tangent};
use crate::poincare::detect_crossing;
use crate::systems::{AttractorConfig, AttractorKind};

#[derive(Debug, Clone)]
pub struct BifurcationSweep {
    pub param_min: f32,
    pub param_max: f32,
    pub val_min: f32,
    pub val_max: f32,
    /// Interleaved [param, value] pairs for rendering the bifurcation diagram.
    pub points: Vec<f32>,
    /// Interleaved [param, lambda_1] pairs (one per sweep column).
    pub lyapunov: Vec<f32>,
}

pub fn sweep_range(kind: AttractorKind) -> (f64, f64, f64, f64) {
    match kind {
        AttractorKind::Lorenz => (0.5, 45.0, 0.0, 62.0),
        AttractorKind::Rossler => (1.5, 6.2, 1.0, 14.5),
        AttractorKind::Henon => (0.2, 1.42, -1.4, 1.4),
    }
}

/// Evaluate a single column `col` of `total_cols` and append to `points` and `lyapunov`.
pub fn compute_bifurcation_column(
    base_cfg: AttractorConfig,
    col: usize,
    total_cols: usize,
    max_samples_per_col: usize,
    points: &mut Vec<f32>,
    lyapunov: &mut Vec<f32>,
) {
    let cols = total_cols.max(2);
    let (p_min, p_max, _, _) = sweep_range(base_cfg.kind);
    let t = (col as f64) / ((cols - 1) as f64);
    let param = p_min + t * (p_max - p_min);
    let mut cfg = base_cfg;
    match cfg.kind {
        AttractorKind::Lorenz => cfg.p2 = param,
        AttractorKind::Rossler => cfg.p3 = param,
        AttractorKind::Henon => cfg.p1 = param,
    }
    let dt = cfg.default_dt();
    let mut s = cfg.initial_state();
    let mut escaped = false;

    match cfg.kind {
        AttractorKind::Henon => {
            for _ in 0..800 {
                s = step_state(&cfg, s, 1.0);
                if is_escaped(&cfg, s) {
                    escaped = true;
                    break;
                }
            }
            if escaped {
                lyapunov.extend_from_slice(&[param as f32, f32::NAN]);
                return;
            }
            let mut q = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
            let mut log_sum = 0.0;
            let mut collapsed = false;
            let collect_steps = max_samples_per_col.max(250);
            let mut stored = 0usize;
            for step_idx in 0..collect_steps {
                let (ns, nq) = step_state_and_tangent(&cfg, s, q, 1.0);
                if is_escaped(&cfg, ns) {
                    escaped = true;
                    break;
                }
                s = ns;
                q = nq;
                let n0 = (q[0][0] * q[0][0] + q[0][1] * q[0][1]).sqrt();
                if !n0.is_finite() {
                    escaped = true;
                    break;
                }
                if n0 <= 1e-300 {
                    collapsed = true;
                    q[0] = [1.0, 0.0, 0.0];
                } else {
                    log_sum += n0.ln();
                    q[0][0] /= n0;
                    q[0][1] /= n0;
                }
                if step_idx + max_samples_per_col >= collect_steps && stored < max_samples_per_col {
                    points.extend_from_slice(&[param as f32, s[0] as f32]);
                    stored += 1;
                }
            }
            let lam = if escaped {
                f32::NAN
            } else if collapsed {
                f32::NEG_INFINITY
            } else {
                (log_sum / (collect_steps as f64)) as f32
            };
            lyapunov.extend_from_slice(&[param as f32, lam]);
        }
        AttractorKind::Rossler => {
            let sweep_dt = 0.04;
            // Generous warmup (320 time units) to settle slow decay near period-doubling bifurcations
            for _ in 0..8000 {
                s = step_state(&cfg, s, sweep_dt);
                if is_escaped(&cfg, s) {
                    escaped = true;
                    break;
                }
            }
            if escaped {
                lyapunov.extend_from_slice(&[param as f32, f32::NAN]);
                return;
            }
            let mut q = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
            let mut log_sum = 0.0;
            let collect_steps = 6000usize;
            let mut crossings = Vec::with_capacity(64);
            for i in 0..collect_steps {
                let prev = s;
                let (ns, nq) = step_state_and_tangent(&cfg, s, q, sweep_dt);
                if is_escaped(&cfg, ns) {
                    escaped = true;
                    break;
                }
                s = ns;
                q = nq;
                if (i + 1) % 10 == 0 {
                    let n0 = (q[0][0] * q[0][0] + q[0][1] * q[0][1] + q[0][2] * q[0][2]).sqrt();
                    if n0 > 1e-300 && n0.is_finite() {
                        log_sum += n0.ln();
                        q[0][0] /= n0;
                        q[0][1] /= n0;
                        q[0][2] /= n0;
                    }
                }
                if let Some(cross) = detect_crossing(&cfg, prev, s) {
                    crossings.push(cross.u as f32);
                }
            }
            // Keep the LATEST crossings (discarding any residual early transient)
            if !escaped {
                let keep = crossings.len().min(max_samples_per_col);
                let start = crossings.len() - keep;
                for &u in &crossings[start..] {
                    points.extend_from_slice(&[param as f32, u]);
                }
            }
            let lam = if escaped {
                f32::NAN
            } else {
                (log_sum / ((collect_steps as f64) * sweep_dt)) as f32
            };
            lyapunov.extend_from_slice(&[param as f32, lam]);
        }
        AttractorKind::Lorenz => {
            let sweep_dt = dt * 2.0; // 0.01
            // Adaptive settling up to 150 time units (15_000 steps) so preturbulence
            // in the subcritical Hopf window (13.926 < rho < 24.06) settles to C±.
            for step_i in 0..15_000 {
                s = step_state(&cfg, s, sweep_dt);
                if is_escaped(&cfg, s) {
                    escaped = true;
                    break;
                }
                if step_i >= 3000 && step_i % 500 == 0 {
                    let f = cfg.rhs(s);
                    let speed2 = f[0] * f[0] + f[1] * f[1] + f[2] * f[2];
                    if speed2 < 1e-8 {
                        break;
                    }
                }
            }
            if escaped {
                lyapunov.extend_from_slice(&[param as f32, f32::NAN]);
                return;
            }
            let mut q = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
            let mut log_sum = 0.0;
            let collect_steps = 4000usize;
            let mut maxima = Vec::with_capacity(64);
            let mut z_prev2 = s[2];
            let mut z_prev1 = s[2];
            for i in 0..collect_steps {
                let (ns, nq) = step_state_and_tangent(&cfg, s, q, sweep_dt);
                if is_escaped(&cfg, ns) {
                    escaped = true;
                    break;
                }
                s = ns;
                q = nq;
                if (i + 1) % 10 == 0 {
                    let n0 = (q[0][0] * q[0][0] + q[0][1] * q[0][1] + q[0][2] * q[0][2]).sqrt();
                    if n0 > 1e-300 && n0.is_finite() {
                        log_sum += n0.ln();
                        q[0][0] /= n0;
                        q[0][1] /= n0;
                        q[0][2] /= n0;
                    }
                }
                if i >= 2 {
                    let f = cfg.rhs(s);
                    let speed2 = f[0] * f[0] + f[1] * f[1] + f[2] * f[2];
                    // Only record genuine oscillatory maxima (not numerical noise at a fixed point)
                    if speed2 > 1e-4 && z_prev1 > z_prev2 && z_prev1 >= s[2] {
                        maxima.push(z_prev1 as f32);
                    }
                }
                z_prev2 = z_prev1;
                z_prev1 = s[2];
            }
            if !escaped {
                if maxima.is_empty() {
                    points.extend_from_slice(&[param as f32, s[2] as f32]);
                } else {
                    let keep = maxima.len().min(max_samples_per_col);
                    let start = maxima.len() - keep;
                    for &z_max in &maxima[start..] {
                        points.extend_from_slice(&[param as f32, z_max]);
                    }
                }
            }
            let lam = if escaped {
                f32::NAN
            } else {
                (log_sum / ((collect_steps as f64) * sweep_dt)) as f32
            };
            lyapunov.extend_from_slice(&[param as f32, lam]);
        }
    }
}

/// Compute a full bifurcation sweep, growing storage from observed output
/// rather than blindly pre-allocating `cols * max_samples_per_col`.
pub fn compute_bifurcation(
    base_cfg: AttractorConfig,
    num_cols: usize,
    max_samples_per_col: usize,
) -> BifurcationSweep {
    let cols = num_cols.max(8);
    let (p_min, p_max, v_min, v_max) = sweep_range(base_cfg.kind);
    let mut points = Vec::with_capacity(cols.saturating_mul(16).saturating_mul(2).min(524_288));
    let mut lyapunov = Vec::with_capacity(cols * 2);

    for col in 0..cols {
        compute_bifurcation_column(
            base_cfg,
            col,
            cols,
            max_samples_per_col,
            &mut points,
            &mut lyapunov,
        );
    }

    BifurcationSweep {
        param_min: p_min as f32,
        param_max: p_max as f32,
        val_min: v_min as f32,
        val_max: v_max as f32,
        points,
        lyapunov,
    }
}
