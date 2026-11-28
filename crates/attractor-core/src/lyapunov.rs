//! Benettin (1980) Gram-Schmidt QR Lyapunov spectrum, Kaplan–Yorke fractal
//! dimension, and twin-trajectory exponential divergence tracker.

use crate::integrator::{is_escaped, step_state, step_state_and_tangent};
use crate::systems::AttractorConfig;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LyapunovSpectrum {
    /// Exponents sorted descending (for 2D Hénon, exponents[2] is 0.0).
    /// Exact tangent-space collapse (e.g. superstable cycle) yields f64::NEG_INFINITY.
    pub exponents: [f64; 3],
    pub dim: usize,
    pub kaplan_yorke_dim: f64,
    pub total_time: f64,
    pub escaped: bool,
}

#[inline]
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

#[inline]
fn norm3(a: [f64; 3]) -> f64 {
    dot3(a, a).sqrt()
}

/// Modified Gram-Schmidt orthonormalization of the first `dim` columns of `q`.
/// Returns the column norms before normalization.
#[inline]
pub fn gram_schmidt(q: &mut [[f64; 3]; 3], dim: usize) -> [f64; 3] {
    let mut norms = [1.0; 3];
    for i in 0..dim {
        for j in 0..i {
            let proj = dot3(q[i], q[j]);
            q[i][0] -= proj * q[j][0];
            q[i][1] -= proj * q[j][1];
            q[i][2] -= proj * q[j][2];
        }
        let n = norm3(q[i]);
        norms[i] = n;
        if n > 1e-300 && n.is_finite() {
            let inv = 1.0 / n;
            q[i][0] *= inv;
            q[i][1] *= inv;
            q[i][2] *= inv;
        } else {
            // Re-seed orthogonal basis vector; caller records exact collapse (log(0) = -inf)
            q[i] = [0.0; 3];
            q[i][i] = 1.0;
        }
    }
    norms
}

/// Compute Kaplan–Yorke (Lyapunov) fractal dimension from descending exponents.
/// Exact zero exponents participate in the nonnegative partial sum so a limit
/// cycle `[0, -1, -2]` yields `1.0`.
pub fn kaplan_yorke_dimension(exponents: &[f64]) -> f64 {
    if exponents.is_empty() || exponents[0].is_nan() || exponents[0] < 0.0 {
        return 0.0;
    }
    let mut partial = 0.0;
    let mut j = 0usize;
    for (idx, &lam) in exponents.iter().enumerate() {
        if !lam.is_finite() {
            // -inf terminates partial sum immediately
            break;
        }
        if partial + lam >= 0.0 {
            partial += lam;
            j = idx + 1;
        } else {
            break;
        }
    }
    if j == 0 {
        0.0
    } else if j >= exponents.len() {
        exponents.len() as f64
    } else {
        let next = exponents[j];
        if !next.is_finite() {
            // partial / | -inf | = 0
            j as f64
        } else {
            let denom = next.abs();
            if denom > 1e-15 {
                (j as f64) + partial / denom
            } else {
                j as f64
            }
        }
    }
}

/// Flow-aware Kaplan–Yorke dimension: on a continuous limit cycle, finite-time
/// drift can place the neutral flow exponent at `-5e-5`. If `is_continuous` and
/// the leading exponent is within `neutral_tol` of 0 while the second exponent
/// is clearly contracting, treat the neutral flow direction as exact 0.0.
fn kaplan_yorke_dimension_live(exponents: &[f64], is_continuous: bool, total_time: f64) -> f64 {
    if is_continuous && exponents.len() >= 2 && total_time >= 20.0 {
        let neutral_tol = 2e-3;
        if exponents[0] < 0.0 && exponents[0].abs() <= neutral_tol && exponents[1] < -1e-2 {
            let mut adjusted = [0.0; 3];
            for (i, &v) in exponents.iter().enumerate() {
                adjusted[i] = v;
            }
            adjusted[0] = 0.0;
            return kaplan_yorke_dimension(&adjusted[..exponents.len()]);
        }
    }
    kaplan_yorke_dimension(exponents)
}

/// Incremental Benettin QR Lyapunov spectrum estimator that can run online
/// alongside the live simulation or offline in batch mode.
#[derive(Debug, Clone)]
pub struct LyapunovEstimator {
    pub cfg: AttractorConfig,
    pub dt: f64,
    pub state: [f64; 3],
    pub q: [[f64; 3]; 3],
    pub log_sums: [f64; 3],
    pub collapsed: [bool; 3],
    pub total_time: f64,
    pub step_count: u64,
    pub qr_interval: u64,
    pub escaped: bool,
}

impl LyapunovEstimator {
    pub fn new(cfg: AttractorConfig) -> Self {
        let dt = cfg.default_dt();
        let qr_interval = if cfg.kind.is_discrete() { 1 } else { 10 };
        let mut s = cfg.initial_state();
        let warmup = if cfg.kind.is_discrete() { 500 } else { 2000 };
        let mut escaped = false;
        for _ in 0..warmup {
            s = step_state(&cfg, s, dt);
            if is_escaped(&cfg, s) {
                escaped = true;
                break;
            }
        }
        Self {
            cfg,
            dt,
            state: s,
            q: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            log_sums: [0.0; 3],
            collapsed: [false; 3],
            total_time: 0.0,
            step_count: 0,
            qr_interval,
            escaped,
        }
    }

    pub fn advance(&mut self, steps: usize) {
        if self.escaped {
            return;
        }
        let dim = self.cfg.kind.phase_dim();
        for _ in 0..steps {
            let (ns, nq) = step_state_and_tangent(&self.cfg, self.state, self.q, self.dt);
            if is_escaped(&self.cfg, ns) {
                self.escaped = true;
                return;
            }
            self.state = ns;
            self.q = nq;
            self.step_count += 1;
            self.total_time += self.dt;
            if self.step_count % self.qr_interval == 0 {
                let norms = gram_schmidt(&mut self.q, dim);
                for i in 0..dim {
                    if !norms[i].is_finite() {
                        self.escaped = true;
                        return;
                    }
                    if norms[i] <= 1e-300 {
                        // Exact rank collapse (e.g. superstable cycle -> multiplier 0 -> log(0) = -inf)
                        self.collapsed[i] = true;
                    } else {
                        self.log_sums[i] += norms[i].ln();
                    }
                }
            }
        }
    }

    pub fn spectrum(&self) -> LyapunovSpectrum {
        let dim = self.cfg.kind.phase_dim();
        let mut exponents = [0.0; 3];
        if !self.escaped && self.total_time > 0.0 {
            let mut sums = self.log_sums;
            let mut col = self.collapsed;
            // Include any pending unfinished QR interval by factoring a temporary copy of Q
            if self.step_count % self.qr_interval != 0 {
                let mut q_tmp = self.q;
                let norms = gram_schmidt(&mut q_tmp, dim);
                for i in 0..dim {
                    if !norms[i].is_finite() {
                        return LyapunovSpectrum {
                            exponents: [0.0; 3],
                            dim,
                            kaplan_yorke_dim: 0.0,
                            total_time: self.total_time,
                            escaped: true,
                        };
                    }
                    if norms[i] <= 1e-300 {
                        col[i] = true;
                    } else {
                        sums[i] += norms[i].ln();
                    }
                }
            }
            let inv_t = 1.0 / self.total_time;
            for i in 0..dim {
                exponents[i] = if col[i] {
                    f64::NEG_INFINITY
                } else {
                    sums[i] * inv_t
                };
            }
            // Sort active exponents descending for Kaplan-Yorke
            if dim == 2 && exponents[1] > exponents[0] {
                exponents.swap(0, 1);
            } else if dim == 3 {
                exponents.sort_by(|a, b| b.total_cmp(a));
            }
        }
        let d_ky = if self.escaped {
            0.0
        } else {
            kaplan_yorke_dimension_live(&exponents[..dim], !self.cfg.kind.is_discrete(), self.total_time)
        };
        LyapunovSpectrum {
            exponents,
            dim,
            kaplan_yorke_dim: d_ky,
            total_time: self.total_time,
            escaped: self.escaped,
        }
    }
}

/// Convenience batch Lyapunov spectrum computation.
pub fn compute_lyapunov_spectrum(cfg: AttractorConfig, steps: usize) -> LyapunovSpectrum {
    let mut est = LyapunovEstimator::new(cfg);
    est.advance(steps);
    est.spectrum()
}

/// Live twin-trajectory divergence tracker: starts two points separated by `eps0`
/// on the attractor and records their separation |x_b(t) - x_a(t)| over time.
#[derive(Debug, Clone)]
pub struct TwinTracker {
    pub cfg: AttractorConfig,
    pub dt: f64,
    pub eps0: f64,
    pub state_a: [f64; 3],
    pub state_b: [f64; 3],
    pub elapsed_t: f64,
    pub trail_a_f64: Vec<[f64; 3]>,
    pub trail_b_f64: Vec<[f64; 3]>,
    pub view_offset_2d: [f64; 2],
    pub trail_a: Vec<f32>,            // packed [x, y, z, age_or_metric]
    pub trail_b: Vec<f32>,
    pub divergence_history: Vec<f32>, // packed [t, log10_dist]
    pub max_trail: usize,
    pub max_history: usize,
    pub history_stride: usize,
    pub history_step_counter: usize,
    pub escaped: bool,
}

impl TwinTracker {
    pub fn new(cfg: AttractorConfig, eps0: f64, max_trail: usize, max_history: usize) -> Self {
        let mut tracker = Self {
            cfg,
            dt: cfg.default_dt(),
            eps0,
            state_a: cfg.initial_state(),
            state_b: cfg.initial_state(),
            elapsed_t: 0.0,
            trail_a_f64: Vec::with_capacity(max_trail),
            trail_b_f64: Vec::with_capacity(max_trail),
            view_offset_2d: [0.0, 0.0],
            trail_a: Vec::with_capacity(max_trail * 4),
            trail_b: Vec::with_capacity(max_trail * 4),
            divergence_history: Vec::with_capacity(max_history * 2),
            max_trail,
            max_history,
            history_stride: 1,
            history_step_counter: 0,
            escaped: false,
        };
        tracker.reset_from_warmup();
        tracker
    }

    pub fn set_view_offset_2d(&mut self, cx: f64, cy: f64) {
        self.view_offset_2d = [cx, cy];
        self.repack_trails();
    }

    fn repack_trails(&mut self) {
        let [cx, cy] = if self.cfg.kind.is_discrete() {
            self.view_offset_2d
        } else {
            [0.0, 0.0]
        };
        self.trail_a.clear();
        self.trail_b.clear();
        for s in &self.trail_a_f64 {
            let n = self.cfg.normalize_f64(*s);
            self.trail_a
                .extend_from_slice(&[(n[0] - cx) as f32, (n[1] - cy) as f32, n[2] as f32, 0.0]);
        }
        for s in &self.trail_b_f64 {
            let n = self.cfg.normalize_f64(*s);
            self.trail_b
                .extend_from_slice(&[(n[0] - cx) as f32, (n[1] - cy) as f32, n[2] as f32, 1.0]);
        }
    }

    /// Warm up onto the attractor, then place twin B at exact offset `eps0` along x.
    pub fn reset_from_warmup(&mut self) {
        let mut s = self.cfg.initial_state();
        let warmup = if self.cfg.kind.is_discrete() { 200 } else { 1500 };
        self.escaped = false;
        for _ in 0..warmup {
            s = step_state(&self.cfg, s, self.dt);
            if is_escaped(&self.cfg, s) {
                self.escaped = true;
                break;
            }
        }
        self.reset_at(s);
    }

    pub fn reset_at(&mut self, base_state: [f64; 3]) {
        self.state_a = base_state;
        self.state_b = [base_state[0] + self.eps0, base_state[1], base_state[2]];
        self.elapsed_t = 0.0;
        self.trail_a_f64.clear();
        self.trail_b_f64.clear();
        self.trail_a.clear();
        self.trail_b.clear();
        self.divergence_history.clear();
        self.history_stride = 1;
        self.history_step_counter = 0;
        self.push_sample_raw(true);
    }

    #[inline]
    pub fn separation(&self) -> f64 {
        let dx = self.state_b[0] - self.state_a[0];
        let dy = self.state_b[1] - self.state_a[1];
        let dz = self.state_b[2] - self.state_a[2];
        (dx * dx + dy * dy + dz * dz).sqrt()
    }

    #[inline]
    fn push_sample_raw(&mut self, force_history: bool) {
        let [cx, cy] = if self.cfg.kind.is_discrete() {
            self.view_offset_2d
        } else {
            [0.0, 0.0]
        };
        self.trail_a_f64.push(self.state_a);
        self.trail_b_f64.push(self.state_b);
        let na = self.cfg.normalize_f64(self.state_a);
        let nb = self.cfg.normalize_f64(self.state_b);
        self.trail_a.extend_from_slice(&[
            (na[0] - cx) as f32,
            (na[1] - cy) as f32,
            na[2] as f32,
            0.0,
        ]);
        self.trail_b.extend_from_slice(&[
            (nb[0] - cx) as f32,
            (nb[1] - cy) as f32,
            nb[2] as f32,
            1.0,
        ]);

        if force_history || (self.history_step_counter % self.history_stride == 0) {
            let dist = self.separation().max(1e-16);
            self.divergence_history
                .extend_from_slice(&[self.elapsed_t as f32, dist.log10() as f32]);
        }
        self.history_step_counter += 1;
    }

    fn compact(&mut self) {
        if self.trail_a_f64.len() > self.max_trail {
            let excess = self.trail_a_f64.len() - self.max_trail;
            self.trail_a_f64.drain(0..excess);
            self.trail_b_f64.drain(0..excess);
        }
        let max_trail_f = self.max_trail * 4;
        if self.trail_a.len() > max_trail_f {
            let excess = self.trail_a.len() - max_trail_f;
            self.trail_a.drain(0..excess);
            self.trail_b.drain(0..excess);
        }
        // Decimate by 2x instead of draining the front so t = 0 through t_pred
        // always remain visible alongside the chaotic saturation plateau!
        if self.max_history == 0 {
            self.divergence_history.clear();
            return;
        }
        if self.max_history == 1 {
            if self.divergence_history.len() > 2 {
                let len = self.divergence_history.len();
                let t = self.divergence_history[len - 2];
                let d = self.divergence_history[len - 1];
                self.divergence_history.clear();
                self.divergence_history.extend_from_slice(&[t, d]);
            }
            return;
        }
        let max_hist_f = self.max_history * 2;
        while self.divergence_history.len() > max_hist_f {
            let pairs = self.divergence_history.len() / 2;
            let mut decimated = Vec::with_capacity(max_hist_f);
            for i in (0..pairs).step_by(2) {
                decimated.push(self.divergence_history[i * 2]);
                decimated.push(self.divergence_history[i * 2 + 1]);
            }
            if pairs % 2 == 0 && pairs >= 2 && decimated.len() + 2 <= max_hist_f {
                let last = (pairs - 1) * 2;
                decimated.push(self.divergence_history[last]);
                decimated.push(self.divergence_history[last + 1]);
            }
            self.divergence_history = decimated;
            self.history_stride = self.history_stride.saturating_mul(2);
        }
    }

    pub fn step(&mut self, substeps: usize) {
        if self.escaped {
            return;
        }
        for _ in 0..substeps {
            self.state_a = step_state(&self.cfg, self.state_a, self.dt);
            self.state_b = step_state(&self.cfg, self.state_b, self.dt);
            if is_escaped(&self.cfg, self.state_a) || is_escaped(&self.cfg, self.state_b) {
                self.escaped = true;
                break;
            }
            self.elapsed_t += self.dt;
            self.push_sample_raw(false);
        }
        self.compact();
    }
}
