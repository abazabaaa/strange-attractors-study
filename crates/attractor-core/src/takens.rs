//! Ring-buffered Takens' delay embedding reconstruction:
//! (x(t), x(t - tau), x(t - 2*tau)) from a single 1D scalar observable x(t).

use crate::systems::{AttractorConfig, AttractorKind};

#[derive(Debug, Clone)]
pub struct TakensEmbedder {
    ring: Vec<f64>,
    head: usize,
    count: usize,
    pub dt: f64,
    pub x_center: f64,
    pub x_scale: f64,
}

impl TakensEmbedder {
    pub fn new(cfg: &AttractorConfig, capacity: usize) -> Self {
        let (x_center, x_scale) = match cfg.kind {
            AttractorKind::Lorenz => (0.0, 22.0),
            AttractorKind::Rossler => (0.0, 12.0),
            AttractorKind::Henon => (0.0, 1.45),
        };
        Self {
            ring: vec![0.0; capacity.max(64)],
            head: 0,
            count: 0,
            dt: cfg.default_dt(),
            x_center,
            x_scale,
        }
    }

    pub fn clear(&mut self) {
        self.head = 0;
        self.count = 0;
    }

    #[inline]
    pub fn push(&mut self, x: f64) {
        self.ring[self.head] = x;
        self.head = (self.head + 1) % self.ring.len();
        if self.count < self.ring.len() {
            self.count += 1;
        }
    }

    /// Read scalar x at fractional sample lag `lag_samples >= 0` behind newest sample.
    #[inline]
    pub fn sample_at_lag(&self, lag_samples: f64) -> Option<f64> {
        if self.count == 0 || lag_samples < 0.0 {
            return None;
        }
        let idx0 = lag_samples.floor() as usize;
        let idx1 = idx0 + 1;
        if idx1 >= self.count {
            return None;
        }
        let frac = lag_samples - (idx0 as f64);
        let cap = self.ring.len();
        let newest = (self.head + cap - 1) % cap;
        let p0 = (newest + cap - (idx0 % cap)) % cap;
        let p1 = (newest + cap - (idx1 % cap)) % cap;
        Some(self.ring[p0] * (1.0 - frac) + self.ring[p1] * frac)
    }

    /// Reconstruct normalized 3D Takens delay vector [x(t), x(t - tau), x(t - 2*tau)].
    #[inline]
    pub fn reconstruct(&self, tau: f64) -> Option<[f32; 3]> {
        let lag = (tau / self.dt).max(1.0);
        let x0 = self.sample_at_lag(0.0)?;
        let x1 = self.sample_at_lag(lag)?;
        let x2 = self.sample_at_lag(2.0 * lag)?;
        let inv = 1.0 / self.x_scale;
        Some([
            ((x0 - self.x_center) * inv) as f32,
            ((x1 - self.x_center) * inv) as f32,
            ((x2 - self.x_center) * inv) as f32,
        ])
    }

    /// Rebuild all valid 3D Takens delay vectors from the current ring buffer
    /// (used when `tau` changes so the 3D manifold updates immediately even while paused).
    pub fn rebuild_all(&self, tau: f64, out: &mut Vec<f32>) {
        out.clear();
        let lag = (tau / self.dt).max(1.0);
        let min_samples = (2.0 * lag).ceil() as usize + 1;
        if self.count <= min_samples {
            return;
        }
        let cap = self.ring.len();
        let newest = (self.head + cap - 1) % cap;
        let inv = 1.0 / self.x_scale;
        let n_valid = self.count - min_samples;
        // Emit oldest to newest
        for offset in (0..n_valid).rev() {
            let l0 = offset as f64;
            let l1 = l0 + lag;
            let l2 = l0 + 2.0 * lag;
            let sample_at = |ls: f64| -> f64 {
                let i0 = ls.floor() as usize;
                let i1 = i0 + 1;
                let frac = ls - (i0 as f64);
                let p0 = (newest + cap - (i0 % cap)) % cap;
                let p1 = (newest + cap - (i1 % cap)) % cap;
                self.ring[p0] * (1.0 - frac) + self.ring[p1] * frac
            };
            let x0 = sample_at(l0);
            let x1 = sample_at(l1);
            let x2 = sample_at(l2);
            let metric = (0.5 + 0.5 * ((x0 - self.x_center) * inv).tanh()) as f32;
            out.extend_from_slice(&[
                ((x0 - self.x_center) * inv) as f32,
                ((x1 - self.x_center) * inv) as f32,
                ((x2 - self.x_center) * inv) as f32,
                metric,
            ]);
        }
    }

    /// Copy the most recent `n` normalized x(t) values (oldest to newest) into `out`.
    pub fn recent_series(&self, n: usize, out: &mut Vec<f32>) {
        out.clear();
        let take = n.min(self.count);
        if take == 0 {
            return;
        }
        let cap = self.ring.len();
        let start = (self.head + cap - take) % cap;
        let inv = 1.0 / self.x_scale;
        for i in 0..take {
            let v = self.ring[(start + i) % cap];
            out.push(((v - self.x_center) * inv) as f32);
        }
    }

    /// Compute a physically grounded 3D unfolding quality score in [0, 1] for
    /// the delay reconstruction `(x(t), x(t - tau), x(t - 2*tau))`:
    /// - Tiny `tau` collapses the cloud onto the 1D diagonal (rank-1 covariance -> score ~ 0).
    /// - Good `tau` decorrelates consecutive coordinates and opens 2nd & 3rd singular axes
    ///   without over-folding into uncorrelated noise.
    pub fn unfolding_score(&self, tau: f64) -> f32 {
        let lag = (tau / self.dt).max(1.0);
        let min_samples = (2.0 * lag).ceil() as usize + 1;
        if self.count <= min_samples + 32 {
            return 0.0;
        }
        let available = self.count - min_samples;
        let stride = (available / 512).max(1);
        let cap = self.ring.len();
        let newest = (self.head + cap - 1) % cap;

        let sample_at = |ls: f64| -> f64 {
            let i0 = ls.floor() as usize;
            let i1 = i0 + 1;
            let frac = ls - (i0 as f64);
            let p0 = (newest + cap - (i0 % cap)) % cap;
            let p1 = (newest + cap - (i1 % cap)) % cap;
            self.ring[p0] * (1.0 - frac) + self.ring[p1] * frac
        };

        let mut pts: Vec<[f64; 3]> = Vec::with_capacity(512);
        let mut mean = [0.0; 3];
        let mut idx = 0usize;
        while idx < available {
            let l0 = idx as f64;
            let v = [sample_at(l0), sample_at(l0 + lag), sample_at(l0 + 2.0 * lag)];
            mean[0] += v[0];
            mean[1] += v[1];
            mean[2] += v[2];
            pts.push(v);
            idx += stride;
        }
        let n = pts.len() as f64;
        if n < 16.0 {
            return 0.0;
        }
        mean[0] /= n;
        mean[1] /= n;
        mean[2] /= n;

        // 3x3 symmetric covariance matrix
        let mut c = [[0.0_f64; 3]; 3];
        for p in &pts {
            let d = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]];
            for i in 0..3 {
                for j in 0..3 {
                    c[i][j] += d[i] * d[j];
                }
            }
        }
        for i in 0..3 {
            for j in 0..3 {
                c[i][j] /= n;
            }
        }

        let eig = symmetric_3x3_eigenvalues(c);
        let l1 = eig[0].max(1e-12);
        let l2 = eig[1].max(0.0);
        let l3 = eig[2].max(0.0);

        // Perpendicular RMS thickness off the collapsed 1D diagonal (x=y=z),
        // smoothly saturated so 2D-like strange attractors (Lorenz D_KY=2.06) score
        // strongly (~0.7-0.9) at their optimal lag while collapsed lags score near 0.
        let perp_ratio = ((l2 + l3) / l1).sqrt();
        let unfolded = 1.0 - (-2.4 * perp_ratio).exp();
        // Penalize extreme lag where trajectories decorrelate and over-fold into noise
        let max_good_lag = if self.dt >= 0.5 { 2.5 } else { 85.0 };
        let overfold = if lag > max_good_lag {
            (-((lag - max_good_lag) / max_good_lag)).exp()
        } else {
            1.0
        };
        let _ = c[0][0]; // keep covariance matrix usage clear
        (unfolded * overfold).clamp(0.0, 1.0) as f32
    }

    /// Canonical default delay lag `tau` (in time units or discrete steps).
    pub fn default_tau(kind: AttractorKind) -> f64 {
        match kind {
            AttractorKind::Lorenz => 0.14,  // ~28 RK4 steps (first mutual-info minimum)
            AttractorKind::Rossler => 1.40, // ~70 RK4 steps (~quarter period)
            AttractorKind::Henon => 1.0,    // 1 iteration
        }
    }
}

/// Exact eigenvalues (descending) of a 3x3 real symmetric matrix via analytical trigonometric method.
fn symmetric_3x3_eigenvalues(a: [[f64; 3]; 3]) -> [f64; 3] {
    let p1 = a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2];
    if p1 < 1e-24 {
        let mut d = [a[0][0], a[1][1], a[2][2]];
        d.sort_by(|x, y| y.total_cmp(x));
        return d;
    }
    let q = (a[0][0] + a[1][1] + a[2][2]) / 3.0;
    let p2 = (a[0][0] - q).powi(2) + (a[1][1] - q).powi(2) + (a[2][2] - q).powi(2) + 2.0 * p1;
    let p = (p2 / 6.0).sqrt();
    let inv_p = 1.0 / p;
    let mut b = [[0.0; 3]; 3];
    for i in 0..3 {
        for j in 0..3 {
            b[i][j] = (a[i][j] - if i == j { q } else { 0.0 }) * inv_p;
        }
    }
    let det_b = b[0][0] * (b[1][1] * b[2][2] - b[1][2] * b[2][1])
        - b[0][1] * (b[1][0] * b[2][2] - b[1][2] * b[2][0])
        + b[0][2] * (b[1][0] * b[2][1] - b[1][1] * b[2][0]);
    let r = (det_b * 0.5).clamp(-1.0, 1.0);
    let phi = r.acos() / 3.0;
    let eig1 = q + 2.0 * p * phi.cos();
    let eig3 = q + 2.0 * p * (phi + 2.0 * std::f64::consts::PI / 3.0).cos();
    let eig2 = 3.0 * q - eig1 - eig3;
    let mut out = [eig1, eig2, eig3];
    out.sort_by(|x, y| y.total_cmp(x));
    out
}
