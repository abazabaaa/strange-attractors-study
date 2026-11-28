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

    /// Canonical default delay lag `tau` (in time units or discrete steps).
    pub fn default_tau(kind: AttractorKind) -> f64 {
        match kind {
            AttractorKind::Lorenz => 0.14,  // ~28 RK4 steps (first mutual-info minimum)
            AttractorKind::Rossler => 1.40, // ~70 RK4 steps (~quarter period)
            AttractorKind::Henon => 1.0,    // 1 iteration
        }
    }
}
