//! Exact mathematical definitions for the Lorenz (1963), Rössler (1976),
//! and Hénon (1976) strange attractors, including analytic Jacobians,
//! unstable fixed points, and canonical viewport normalization.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum AttractorKind {
    Lorenz = 0,
    Rossler = 1,
    Henon = 2,
}

impl AttractorKind {
    pub fn from_u32(v: u32) -> Self {
        match v {
            0 => Self::Lorenz,
            1 => Self::Rossler,
            _ => Self::Henon,
        }
    }

    pub fn is_discrete(self) -> bool {
        matches!(self, Self::Henon)
    }

    pub fn phase_dim(self) -> usize {
        if self.is_discrete() { 2 } else { 3 }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct AttractorConfig {
    pub kind: AttractorKind,
    /// Lorenz: sigma (10.0) | Rössler: a (0.2) | Hénon: a (1.4)
    pub p1: f64,
    /// Lorenz: rho (28.0)   | Rössler: b (0.2) | Hénon: b (0.3)
    pub p2: f64,
    /// Lorenz: beta (8/3)   | Rössler: c (5.7) | Hénon: unused (0.0)
    pub p3: f64,
}

impl AttractorConfig {
    pub fn lorenz_classic() -> Self {
        Self {
            kind: AttractorKind::Lorenz,
            p1: 10.0,
            p2: 28.0,
            p3: 8.0 / 3.0,
        }
    }

    pub fn rossler_classic() -> Self {
        Self {
            kind: AttractorKind::Rossler,
            p1: 0.2,
            p2: 0.2,
            p3: 5.7,
        }
    }

    pub fn henon_classic() -> Self {
        Self {
            kind: AttractorKind::Henon,
            p1: 1.4,
            p2: 0.3,
            p3: 0.0,
        }
    }

    pub fn classic(kind: AttractorKind) -> Self {
        match kind {
            AttractorKind::Lorenz => Self::lorenz_classic(),
            AttractorKind::Rossler => Self::rossler_classic(),
            AttractorKind::Henon => Self::henon_classic(),
        }
    }

    /// Canonical integration timestep (continuous flows) or 1.0 (discrete map).
    pub fn default_dt(&self) -> f64 {
        match self.kind {
            AttractorKind::Lorenz => 0.005,
            AttractorKind::Rossler => 0.02,
            AttractorKind::Henon => 1.0,
        }
    }

    /// Deterministic initial condition strictly on/near the basin of attraction.
    pub fn initial_state(&self) -> [f64; 3] {
        match self.kind {
            AttractorKind::Lorenz => [1.0, 1.0, 20.0],
            AttractorKind::Rossler => [0.1, 0.0, 0.0],
            AttractorKind::Henon => [0.1, 0.0, 0.0],
        }
    }

    /// Escape radius guard to prevent NaN/Inf on unstable parameter regimes.
    pub fn max_radius(&self) -> f64 {
        match self.kind {
            AttractorKind::Lorenz => 500.0,
            AttractorKind::Rossler => 500.0,
            AttractorKind::Henon => 20.0,
        }
    }

    /// Canonical 3D/2D view center and half-extent for normalized GPU rendering.
    pub fn view_bounds(&self) -> ([f64; 3], f64) {
        match self.kind {
            AttractorKind::Lorenz => ([0.0, 0.0, (self.p2 - 1.0).max(12.0)], 26.0),
            AttractorKind::Rossler => ([0.0, 0.0, 8.0], 14.0),
            AttractorKind::Henon => ([0.0, 0.0, 0.0], 1.55),
        }
    }

    /// Continuous-time vector field f(x) for Lorenz and Rössler.
    #[inline]
    pub fn rhs(&self, s: [f64; 3]) -> [f64; 3] {
        let [x, y, z] = s;
        match self.kind {
            AttractorKind::Lorenz => {
                let (sigma, rho, beta) = (self.p1, self.p2, self.p3);
                [
                    sigma * (y - x),
                    x * (rho - z) - y,
                    x * y - beta * z,
                ]
            }
            AttractorKind::Rossler => {
                let (a, b, c) = (self.p1, self.p2, self.p3);
                [
                    -y - z,
                    x + a * y,
                    b + z * (x - c),
                ]
            }
            AttractorKind::Henon => [0.0, 0.0, 0.0],
        }
    }

    /// Discrete-time map iteration for Hénon:
    /// x_{n+1} = 1 - a * x_n^2 + y_n
    /// y_{n+1} = b * x_n
    #[inline]
    pub fn map_step(&self, s: [f64; 3]) -> [f64; 3] {
        let [x, y, _] = s;
        match self.kind {
            AttractorKind::Henon => {
                let (a, b) = (self.p1, self.p2);
                [1.0 - a * x * x + y, b * x, 0.0]
            }
            _ => s,
        }
    }

    /// Exact analytic Jacobian J(s) = df/ds (continuous) or dM/ds (discrete).
    #[inline]
    pub fn jacobian(&self, s: [f64; 3]) -> [[f64; 3]; 3] {
        let [x, y, z] = s;
        match self.kind {
            AttractorKind::Lorenz => {
                let (sigma, rho, beta) = (self.p1, self.p2, self.p3);
                [
                    [-sigma, sigma, 0.0],
                    [rho - z, -1.0, -x],
                    [y, x, -beta],
                ]
            }
            AttractorKind::Rossler => {
                let (a, _b, c) = (self.p1, self.p2, self.p3);
                [
                    [0.0, -1.0, -1.0],
                    [1.0, a, 0.0],
                    [z, 0.0, x - c],
                ]
            }
            AttractorKind::Henon => {
                let (a, b) = (self.p1, self.p2);
                [
                    [-2.0 * a * x, 1.0, 0.0],
                    [b, 0.0, 0.0],
                    [0.0, 0.0, 1.0],
                ]
            }
        }
    }

    /// Analytic equilibrium / fixed points for overlay visualization.
    pub fn fixed_points(&self) -> Vec<[f64; 3]> {
        match self.kind {
            AttractorKind::Lorenz => {
                let mut pts = vec![[0.0, 0.0, 0.0]];
                if self.p2 > 1.0 && self.p3 > 0.0 {
                    let r = (self.p3 * (self.p2 - 1.0)).sqrt();
                    pts.push([r, r, self.p2 - 1.0]);
                    pts.push([-r, -r, self.p2 - 1.0]);
                }
                pts
            }
            AttractorKind::Rossler => {
                let (a, b, c) = (self.p1, self.p2, self.p3);
                let disc = c * c - 4.0 * a * b;
                if disc < 0.0 || a.abs() < 1e-12 {
                    return Vec::new();
                }
                let sd = disc.sqrt();
                let z1 = (c - sd) / (2.0 * a);
                let z2 = (c + sd) / (2.0 * a);
                vec![[a * z1, -z1, z1], [a * z2, -z2, z2]]
            }
            AttractorKind::Henon => {
                let (a, b) = (self.p1, self.p2);
                if a.abs() < 1e-12 {
                    return Vec::new();
                }
                let disc = (1.0 - b) * (1.0 - b) + 4.0 * a;
                if disc < 0.0 {
                    return Vec::new();
                }
                let sd = disc.sqrt();
                let x1 = (-(1.0 - b) + sd) / (2.0 * a);
                let x2 = (-(1.0 - b) - sd) / (2.0 * a);
                vec![[x1, b * x1, 0.0], [x2, b * x2, 0.0]]
            }
        }
    }

    /// Normalized scalar metric in [0, 1] used to color points meaningfully:
    /// - Lorenz: lobe polarity + speed blend (highlights lobe switching & wing velocity)
    /// - Rössler: z-elevation folding excursion (highlights the nonlinear folding lift!)
    /// - Hénon: local stretching factor |2 a x| (highlights folding bend vs stretched arms)
    #[inline]
    pub fn point_metric(&self, s: [f64; 3]) -> f32 {
        match self.kind {
            AttractorKind::Lorenz => {
                // Smoothly encodes left/right lobe + altitude
                let lobe = 0.5 + 0.5 * (s[0] / 14.0).tanh();
                let alt = ((s[2] - 8.0) / 36.0).clamp(0.0, 1.0);
                (0.68 * lobe + 0.32 * alt) as f32
            }
            AttractorKind::Rossler => {
                // Highlights the nonlinear z-spike where stretching & folding happen
                let fold = (s[2] / (self.p3 * 3.2).max(4.0)).clamp(0.0, 1.0).powf(0.45);
                fold as f32
            }
            AttractorKind::Henon => {
                // Highlights curvature / folding apex near x = 0 vs stretched tips
                let stretch = (1.0 - (s[0].abs() / 1.35).clamp(0.0, 1.0)).powf(0.7);
                stretch as f32
            }
        }
    }

    /// Normalize a state vector into canonical [-1, 1] space in full f64 precision.
    #[inline]
    pub fn normalize_f64(&self, s: [f64; 3]) -> [f64; 3] {
        let (c, scale) = self.view_bounds();
        let inv = 1.0 / scale;
        [(s[0] - c[0]) * inv, (s[1] - c[1]) * inv, (s[2] - c[2]) * inv]
    }

    /// Normalize a state vector into canonical [-1, 1] GPU space.
    #[inline]
    pub fn normalize(&self, s: [f64; 3]) -> [f32; 3] {
        let n = self.normalize_f64(s);
        [n[0] as f32, n[1] as f32, n[2] as f32]
    }
}
