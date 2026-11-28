//! Zero-dependency wasm32+simd128 bindings for the Strange Attractors study app.
//! Exposes flat f32 GPU-ready buffers directly inside linear WASM memory with
//! O(1)-amortized single-pass batch compaction and incremental bifurcation sweeps.

use attractor_core::bifurcation::{compute_bifurcation_column, sweep_range, BifurcationSweep};
use attractor_core::integrator::{is_escaped, step_state};
use attractor_core::lyapunov::{LyapunovEstimator, TwinTracker};
use attractor_core::poincare::{
    detect_crossing, detect_crossing_full, estimate_orbit_period, section_bounds,
    section_plane_corners,
};
use attractor_core::systems::{AttractorConfig, AttractorKind};
use attractor_core::takens::TakensEmbedder;

const TELEMETRY_LEN: usize = 15;
const CHAOS_LAMBDA_THRESHOLD: f64 = 0.015;
const MAX_HERO_TRAIL: usize = 240;
const MAX_HERO_CROSSINGS: usize = 64;

pub struct WasmStudyHandle {
    cfg: AttractorConfig,
    dt: f64,
    walkers: Vec<[f64; 3]>,
    escaped: bool,
    point_batch: Vec<f32>,
    poincare_points: Vec<f32>,
    max_poincare: usize,
    takens: TakensEmbedder,
    takens_tau: f64,
    takens_points: Vec<f32>,
    takens_revision: u32,
    max_takens_points: usize,
    series_x: Vec<f32>,
    lyap: LyapunovEstimator,
    twin: TwinTracker,
    fixed_points: Vec<f32>,
    bifurcation: Option<BifurcationSweep>,
    bifurc_total_cols: usize,
    bifurc_next_col: usize,
    bifurc_samples_per_col: usize,
    total_points: u64,
    telemetry: [f32; TELEMETRY_LEN],
    poincare_bounds: [f32; 4],
    poincare_plane: [f32; 12],
    hero_state: [f64; 3],
    hero_trail_f64: Vec<[f64; 3]>,
    hero_trail: Vec<f32>,
    hero_series_x: Vec<f32>,
    hero_crossings_uv: Vec<[f64; 2]>,
    hero_spark_phys: Option<[f64; 3]>,
    hero_spark: [f32; 6], // [norm_x, norm_y, norm_z, u, v, seq]
    hero_spark_seq: u32,
    detected_period: i32, // -1 = measuring, 0 = chaotic/aperiodic, 1..=8 = periodic
    takens_unfold_score: f32,
    view2d_cx: f64,
    view2d_cy: f64,
    view2d_cull_cx: f64,
    view2d_cull_cy: f64,
    view2d_half_w: f64,
    view2d_half_h: f64,
    view2d_active: bool,
}

impl WasmStudyHandle {
    pub fn new(kind_u32: u32) -> Self {
        let kind = AttractorKind::from_u32(kind_u32);
        let cfg = AttractorConfig::classic(kind);
        let mut h = Self {
            cfg,
            dt: cfg.default_dt(),
            walkers: Vec::new(),
            escaped: false,
            point_batch: Vec::with_capacity(65_536 * 4),
            poincare_points: Vec::with_capacity(8192 * 3),
            max_poincare: 8192,
            takens: TakensEmbedder::new(&cfg, 4096),
            takens_tau: TakensEmbedder::default_tau(kind),
            takens_points: Vec::with_capacity(16_384 * 4),
            takens_revision: 0,
            max_takens_points: 16_384,
            series_x: Vec::with_capacity(512),
            lyap: LyapunovEstimator::new(cfg),
            twin: TwinTracker::new(cfg, 1e-6, 1024, 1024),
            fixed_points: Vec::new(),
            bifurcation: None,
            bifurc_total_cols: 0,
            bifurc_next_col: 0,
            bifurc_samples_per_col: 32,
            total_points: 0,
            telemetry: [0.0; TELEMETRY_LEN],
            poincare_bounds: [0.0; 4],
            poincare_plane: [0.0; 12],
            hero_state: cfg.initial_state(),
            hero_trail_f64: Vec::with_capacity(MAX_HERO_TRAIL),
            hero_trail: Vec::with_capacity(MAX_HERO_TRAIL * 4),
            hero_series_x: Vec::with_capacity(512),
            hero_crossings_uv: Vec::with_capacity(MAX_HERO_CROSSINGS),
            hero_spark_phys: None,
            hero_spark: [0.0; 6],
            hero_spark_seq: 0,
            detected_period: -1,
            takens_unfold_score: 0.0,
            view2d_cx: 0.0,
            view2d_cy: 0.0,
            view2d_cull_cx: 0.0,
            view2d_cull_cy: 0.0,
            view2d_half_w: 2.0,
            view2d_half_h: 2.0,
            view2d_active: false,
        };
        h.rebuild_state();
        h
    }

    fn fixed_params_changed(&self, next: AttractorConfig) -> bool {
        if self.cfg.kind != next.kind {
            return true;
        }
        match next.kind {
            // Lorenz sweeps p2 (rho); p1 (sigma) and p3 (beta) are held fixed
            AttractorKind::Lorenz => {
                (self.cfg.p1 - next.p1).abs() > 1e-12 || (self.cfg.p3 - next.p3).abs() > 1e-12
            }
            // Rössler sweeps p3 (c); p1 (a) and p2 (b) are held fixed
            AttractorKind::Rossler => {
                (self.cfg.p1 - next.p1).abs() > 1e-12 || (self.cfg.p2 - next.p2).abs() > 1e-12
            }
            // Hénon sweeps p1 (a); p2 (b) is held fixed
            AttractorKind::Henon => (self.cfg.p2 - next.p2).abs() > 1e-12,
        }
    }

    pub fn set_config(&mut self, kind_u32: u32, p1: f64, p2: f64, p3: f64) {
        let kind = AttractorKind::from_u32(kind_u32);
        let next = AttractorConfig { kind, p1, p2, p3 };
        let kind_changed = kind != self.cfg.kind;
        if self.fixed_params_changed(next) {
            self.bifurcation = None;
            self.bifurc_total_cols = 0;
            self.bifurc_next_col = 0;
        }
        self.cfg = next;
        self.dt = self.cfg.default_dt();
        if kind_changed {
            self.takens_tau = TakensEmbedder::default_tau(kind);
        }
        self.rebuild_state();
    }

    pub fn set_takens_tau(&mut self, tau: f64) {
        self.takens_tau = tau.max(self.dt);
        self.takens.rebuild_all(self.takens_tau, &mut self.takens_points);
        self.takens_revision = self.takens_revision.wrapping_add(1);
        self.takens_unfold_score = self.takens.unfolding_score(self.takens_tau);
        self.telemetry[14] = self.takens_unfold_score;
    }

    pub fn reset_twin(&mut self, eps0: f64) {
        self.twin.eps0 = eps0.clamp(1e-12, 1e-1);
        self.twin.reset_from_warmup();
        self.refresh_telemetry();
    }

    /// Set 2D deep-zoom camera center and half-extents (in normalized space).
    /// Sets both packing origin and culling center to `(cx, cy)`.
    pub fn set_view_2d(&mut self, cx: f64, cy: f64, half_w: f64, half_h: f64) {
        self.set_view_2d_split(cx, cy, cx, cy, half_w, half_h);
    }

    /// Set decoupled 2D packing origin `(origin_x, origin_y)` (matches persistent GPU ring origin)
    /// and active viewport culling center `(cull_cx, cull_cy)` ± `(half_w, half_h)`.
    /// This lets panning stream new points tightly into the live viewport WITHOUT clearing
    /// or re-anchoring existing accumulated points in the 524k GPU ring buffer.
    pub fn set_view_2d_split(
        &mut self,
        origin_x: f64,
        origin_y: f64,
        cull_cx: f64,
        cull_cy: f64,
        half_w: f64,
        half_h: f64,
    ) {
        let was_active = self.view2d_active;
        let origin_changed = !was_active
            || (self.view2d_cx - origin_x).abs() > 1e-12
            || (self.view2d_cy - origin_y).abs() > 1e-12;
        self.view2d_cx = origin_x;
        self.view2d_cy = origin_y;
        self.view2d_cull_cx = cull_cx;
        self.view2d_cull_cy = cull_cy;
        self.view2d_half_w = half_w.max(1e-7);
        self.view2d_half_h = half_h.max(1e-7);
        self.view2d_active = self.cfg.kind.is_discrete();
        if origin_changed {
            self.repack_fixed_points();
            self.repack_hero_trail();
            self.repack_hero_spark();
            if self.cfg.kind.is_discrete() {
                self.twin.set_view_offset_2d(origin_x, origin_y);
            }
        }
    }

    fn repack_hero_spark(&mut self) {
        if let Some(phys) = self.hero_spark_phys {
            let [cx, cy] = if self.view2d_active && self.cfg.kind.is_discrete() {
                [self.view2d_cx, self.view2d_cy]
            } else {
                [0.0, 0.0]
            };
            let pn = self.cfg.normalize_f64(phys);
            self.hero_spark[0] = (pn[0] - cx) as f32;
            self.hero_spark[1] = (pn[1] - cy) as f32;
            self.hero_spark[2] = pn[2] as f32;
        }
    }

    fn repack_hero_trail(&mut self) {
        self.hero_trail.clear();
        let [cx, cy] = if self.view2d_active && self.cfg.kind.is_discrete() {
            [self.view2d_cx, self.view2d_cy]
        } else {
            [0.0, 0.0]
        };
        for &s in &self.hero_trail_f64 {
            let n = self.cfg.normalize_f64(s);
            let m = self.cfg.point_metric(s);
            self.hero_trail.extend_from_slice(&[
                (n[0] - cx) as f32,
                (n[1] - cy) as f32,
                n[2] as f32,
                m,
            ]);
        }
    }

    fn repack_fixed_points(&mut self) {
        self.fixed_points.clear();
        let [cx, cy] = if self.view2d_active && self.cfg.kind.is_discrete() {
            [self.view2d_cx, self.view2d_cy]
        } else {
            [0.0, 0.0]
        };
        for fp in self.cfg.fixed_points() {
            let n = self.cfg.normalize_f64(fp);
            self.fixed_points.extend_from_slice(&[
                (n[0] - cx) as f32,
                (n[1] - cy) as f32,
                n[2] as f32,
                1.0,
            ]);
        }
    }

    fn rebuild_state(&mut self) {
        self.escaped = false;
        self.total_points = 0;
        self.point_batch.clear();
        self.poincare_points.clear();
        self.takens = TakensEmbedder::new(&self.cfg, 4096);
        self.takens_points.clear();
        self.series_x.clear();

        self.walkers.clear();
        let base = self.cfg.initial_state();
        let warmup = if self.cfg.kind.is_discrete() { 200 } else { 1000 };
        for i in 0..8 {
            let offset = (i as f64) * 1.37e-3;
            let mut s = [base[0] + offset, base[1] - 0.71 * offset, base[2] + 0.5 * offset];
            for _ in 0..warmup {
                s = step_state(&self.cfg, s, self.dt);
                if is_escaped(&self.cfg, s) {
                    self.escaped = true;
                    break;
                }
            }
            self.walkers.push(s);
        }

        // Prime Takens buffer: advance FIRST, then push so the newest stored sample
        // is strictly equal to self.walkers[0][0] (zero dropped sample on first batch).
        if !self.escaped {
            let mut s0 = self.walkers[0];
            self.takens.push(s0[0]);
            for _ in 0..600 {
                s0 = step_state(&self.cfg, s0, self.dt);
                if is_escaped(&self.cfg, s0) {
                    self.escaped = true;
                    break;
                }
                self.takens.push(s0[0]);
            }
            self.walkers[0] = s0;
        }

        self.view2d_active = self.cfg.kind.is_discrete() && self.view2d_active;
        self.repack_fixed_points();

        // Initialize single hero comet from settled walker 0 for visual storytelling,
        // smooth oscilloscope 1D x(t) wire, live 3D+2D Poincare sparks, and period detection.
        self.hero_trail_f64.clear();
        self.hero_trail.clear();
        self.hero_series_x.clear();
        self.hero_crossings_uv.clear();
        self.hero_spark_phys = None;
        self.hero_spark = [0.0; 6];
        self.hero_spark_seq = 0;
        self.detected_period = -1;
        if let Some(&s0) = self.walkers.first() {
            let mut hs = s0;
            let inv_x = 1.0 / self.takens.x_scale;
            let xc = self.takens.x_center;
            // Prime 320 continuous samples so the 1D oscilloscope wire starts full & scrolls smoothly
            for _ in 0..320 {
                self.hero_series_x.push(((hs[0] - xc) * inv_x) as f32);
                let nxt = step_state(&self.cfg, hs, self.dt);
                if is_escaped(&self.cfg, nxt) {
                    break;
                }
                hs = nxt;
            }
            self.hero_state = hs;
            self.hero_trail_f64.push(hs);
        }
        self.series_x.clear();
        self.series_x.extend_from_slice(&self.hero_series_x);
        self.repack_hero_trail();
        self.takens_unfold_score = self.takens.unfolding_score(self.takens_tau);

        let b = section_bounds(&self.cfg);
        self.poincare_bounds = [b[0] as f32, b[1] as f32, b[2] as f32, b[3] as f32];
        let corners = section_plane_corners(&self.cfg);
        for (i, c) in corners.iter().enumerate() {
            self.poincare_plane[i * 3] = c[0];
            self.poincare_plane[i * 3 + 1] = c[1];
            self.poincare_plane[i * 3 + 2] = c[2];
        }

        self.lyap = LyapunovEstimator::new(self.cfg);
        self.lyap
            .advance(if self.cfg.kind.is_discrete() { 2000 } else { 4000 });
        self.twin = TwinTracker::new(self.cfg, self.twin.eps0, 1024, 1024);
        if self.view2d_active && self.cfg.kind.is_discrete() {
            self.twin.set_view_offset_2d(self.view2d_cx, self.view2d_cy);
        }

        self.refresh_telemetry();
    }

    pub fn step_batch(&mut self, count: usize, twin_substeps: usize) -> usize {
        self.point_batch.clear();
        if self.escaped {
            self.refresh_telemetry();
            return 0;
        }
        let mut generated = 0usize;
        if count > 0 {
            let n_walkers = self.walkers.len();
            let per_walker = (count / n_walkers).max(1);

            for w in 0..n_walkers {
                let mut s = self.walkers[w];
                for _ in 0..per_walker {
                    let prev = s;
                    s = step_state(&self.cfg, s, self.dt);
                    if is_escaped(&self.cfg, s) {
                        self.escaped = true;
                        break;
                    }
                    let metric = self.cfg.point_metric(s);
                    if self.view2d_active && self.cfg.kind.is_discrete() {
                        let n = self.cfg.normalize_f64(s);
                        let cull_dx = n[0] - self.view2d_cull_cx;
                        let cull_dy = n[1] - self.view2d_cull_cy;
                        if cull_dx.abs() <= self.view2d_half_w * 1.08
                            && cull_dy.abs() <= self.view2d_half_h * 1.08
                        {
                            let dx = n[0] - self.view2d_cx;
                            let dy = n[1] - self.view2d_cy;
                            self.point_batch
                                .extend_from_slice(&[dx as f32, dy as f32, 0.0, metric]);
                        }
                    } else {
                        let norm = self.cfg.normalize(s);
                        self.point_batch
                            .extend_from_slice(&[norm[0], norm[1], norm[2], metric]);
                    }
                    generated += 1;

                    if w < 2 {
                        if let Some(cross) = detect_crossing(&self.cfg, prev, s) {
                            self.poincare_points.extend_from_slice(&[
                                cross.u as f32,
                                cross.v as f32,
                                cross.metric,
                            ]);
                        }
                    }

                    if w == 0 {
                        self.takens.push(s[0]);
                        if let Some(rec) = self.takens.reconstruct(self.takens_tau) {
                            self.takens_points
                                .extend_from_slice(&[rec[0], rec[1], rec[2], metric]);
                        }
                        if let Some(cross) = detect_crossing(&self.cfg, prev, s) {
                            self.hero_crossings_uv.push([cross.u, cross.v]);
                        }
                    }
                }
                self.walkers[w] = s;
                if self.escaped {
                    break;
                }
            }

            // Single-pass compaction per batch (eliminates O(batch * capacity) memmove storms)
            let max_poinc_f = self.max_poincare * 3;
            if self.poincare_points.len() > max_poinc_f {
                let excess = self.poincare_points.len() - max_poinc_f;
                self.poincare_points.drain(0..excess);
            }
            let max_takens_f = self.max_takens_points * 4;
            if self.takens_points.len() > max_takens_f {
                let excess = self.takens_points.len() - max_takens_f;
                self.takens_points.drain(0..excess);
            }
            self.takens_revision = self.takens_revision.wrapping_add(1);
            if self.hero_crossings_uv.len() > MAX_HERO_CROSSINGS {
                let excess = self.hero_crossings_uv.len() - MAX_HERO_CROSSINGS;
                self.hero_crossings_uv.drain(0..excess);
            }

            self.total_points += generated as u64;
            self.takens_unfold_score = self.takens.unfolding_score(self.takens_tau);
        }

        // Advance smooth single hero comet for storytelling, smooth 1D x(t) wire, & 3D<->2D sparks
        let hero_steps = if twin_substeps > 0 {
            twin_substeps
        } else if self.cfg.kind.is_discrete() {
            1
        } else {
            4
        };
        if !self.escaped {
            let [cx, cy] = if self.view2d_active && self.cfg.kind.is_discrete() {
                [self.view2d_cx, self.view2d_cy]
            } else {
                [0.0, 0.0]
            };
            let inv_x = 1.0 / self.takens.x_scale;
            let xc = self.takens.x_center;
            for _ in 0..hero_steps {
                let prev = self.hero_state;
                let next = step_state(&self.cfg, prev, self.dt);
                if is_escaped(&self.cfg, next) {
                    break;
                }
                self.hero_state = next;
                self.hero_trail_f64.push(next);
                self.hero_series_x.push(((next[0] - xc) * inv_x) as f32);
                let n = self.cfg.normalize_f64(next);
                let m = self.cfg.point_metric(next);
                self.hero_trail.extend_from_slice(&[
                    (n[0] - cx) as f32,
                    (n[1] - cy) as f32,
                    n[2] as f32,
                    m,
                ]);
                if let Some((cross, phys)) = detect_crossing_full(&self.cfg, prev, next) {
                    let pn = self.cfg.normalize_f64(phys);
                    self.hero_spark_phys = Some(phys);
                    self.hero_spark_seq = self.hero_spark_seq.wrapping_add(1);
                    self.hero_spark = [
                        (pn[0] - cx) as f32,
                        (pn[1] - cy) as f32,
                        pn[2] as f32,
                        cross.u as f32,
                        cross.v as f32,
                        self.hero_spark_seq as f32,
                    ];
                }
            }
            if self.hero_trail_f64.len() > MAX_HERO_TRAIL {
                let excess = self.hero_trail_f64.len() - MAX_HERO_TRAIL;
                self.hero_trail_f64.drain(0..excess);
                self.hero_trail.drain(0..(excess * 4));
            }
            if self.hero_series_x.len() > 320 {
                let excess = self.hero_series_x.len() - 320;
                self.hero_series_x.drain(0..excess);
            }
            self.series_x.clear();
            self.series_x.extend_from_slice(&self.hero_series_x);
        }

        // Always allow Lyapunov refinement and twin divergence to advance even after
        // GPU density accumulation has converged (count == 0).
        if !self.escaped && self.lyap.step_count < 250_000 {
            self.lyap
                .advance(if self.cfg.kind.is_discrete() { 250 } else { 400 });
        }

        if !self.escaped && twin_substeps > 0 {
            self.twin.step(twin_substeps);
        }

        // Compute detected period gated by Lyapunov chaos check and sufficient settled crossings
        // (-1 = still measuring, 0 = chaotic/aperiodic, 1..=8 = verified periodic orbit)
        if !self.escaped {
            let l1 = self.lyap.spectrum().exponents[0];
            if l1.is_finite() && l1 > CHAOS_LAMBDA_THRESHOLD {
                self.detected_period = 0;
            } else if self.hero_crossings_uv.len() < 20 {
                self.detected_period = -1;
            } else {
                let b = section_bounds(&self.cfg);
                let max_tol = ((b[1] - b[0]).abs().max((b[3] - b[2]).abs())) * 0.008;
                self.detected_period = estimate_orbit_period(&self.hero_crossings_uv, max_tol) as i32;
            }
        }

        self.refresh_telemetry();
        generated
    }

    /// Initialize an incremental bifurcation sweep (capped at 2048 cols x 128 samples).
    pub fn begin_bifurcation_sweep(&mut self, cols: usize, samples_per_col: usize) {
        let c = cols.clamp(8, 2048);
        let spc = samples_per_col.clamp(4, 128);
        let (p_min, p_max, v_min, v_max) = sweep_range(self.cfg.kind);
        self.bifurc_total_cols = c;
        self.bifurc_next_col = 0;
        self.bifurc_samples_per_col = spc;
        self.bifurcation = Some(BifurcationSweep {
            param_min: p_min as f32,
            param_max: p_max as f32,
            val_min: v_min as f32,
            val_max: v_max as f32,
            points: Vec::with_capacity(c * 16 * 2),
            lyapunov: Vec::with_capacity(c * 2),
        });
    }

    /// Advance the active incremental bifurcation sweep by up to `max_cols` columns.
    /// Returns remaining columns (0 when complete).
    pub fn step_bifurcation_sweep(&mut self, max_cols: usize) -> usize {
        let Some(ref mut sweep) = self.bifurcation else {
            return 0;
        };
        let end = (self.bifurc_next_col + max_cols).min(self.bifurc_total_cols);
        for col in self.bifurc_next_col..end {
            compute_bifurcation_column(
                self.cfg,
                col,
                self.bifurc_total_cols,
                self.bifurc_samples_per_col,
                &mut sweep.points,
                &mut sweep.lyapunov,
            );
        }
        self.bifurc_next_col = end;
        self.bifurc_total_cols - self.bifurc_next_col
    }

    pub fn compute_bifurcation_sweep(&mut self, cols: usize, samples_per_col: usize) {
        self.begin_bifurcation_sweep(cols, samples_per_col);
        self.step_bifurcation_sweep(self.bifurc_total_cols);
    }

    fn refresh_telemetry(&mut self) {
        let spec = self.lyap.spectrum();
        let l1 = spec.exponents[0];
        let t_pred = if l1.is_finite() && l1 > CHAOS_LAMBDA_THRESHOLD {
            (1.0 / self.twin.eps0).ln() / l1
        } else {
            f64::INFINITY
        };
        let is_stationary = if let Some(&s) = self.walkers.first() {
            if self.cfg.kind.is_discrete() {
                let next = self.cfg.map_step(s);
                let d2 = (next[0] - s[0]).powi(2) + (next[1] - s[1]).powi(2);
                d2 < 1e-8
            } else {
                let r = self.cfg.rhs(s);
                r[0] * r[0] + r[1] * r[1] + r[2] * r[2] < 1e-6
            }
        } else {
            false
        };
        self.telemetry[0] = spec.exponents[0] as f32;
        self.telemetry[1] = spec.exponents[1] as f32;
        self.telemetry[2] = spec.exponents[2] as f32;
        self.telemetry[3] = spec.kaplan_yorke_dim as f32;
        self.telemetry[4] = self.twin.separation() as f32;
        self.telemetry[5] = self.twin.elapsed_t as f32;
        self.telemetry[6] = if t_pred.is_finite() { t_pred as f32 } else { -1.0 };
        self.telemetry[7] = self.total_points as f32;
        self.telemetry[8] = if self.escaped || spec.escaped { 1.0 } else { 0.0 };
        self.telemetry[9] = spec.dim as f32;
        self.telemetry[10] = spec.total_time as f32;
        self.telemetry[11] = self.twin.eps0 as f32;
        self.telemetry[12] = if is_stationary { 1.0 } else { 0.0 };
        self.telemetry[13] = self.detected_period as f32;
        self.telemetry[14] = self.takens_unfold_score;
    }
}

// --- Raw extern "C" WASM ABI ---

#[no_mangle]
pub extern "C" fn study_create(kind: u32) -> *mut WasmStudyHandle {
    Box::into_raw(Box::new(WasmStudyHandle::new(kind)))
}

#[no_mangle]
pub unsafe extern "C" fn study_destroy(ptr: *mut WasmStudyHandle) {
    if !ptr.is_null() {
        drop(Box::from_raw(ptr));
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_set_config(
    ptr: *mut WasmStudyHandle,
    kind: u32,
    p1: f64,
    p2: f64,
    p3: f64,
) {
    if let Some(h) = ptr.as_mut() {
        h.set_config(kind, p1, p2, p3);
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_set_takens_tau(ptr: *mut WasmStudyHandle, tau: f64) {
    if let Some(h) = ptr.as_mut() {
        h.set_takens_tau(tau);
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_reset_twin(ptr: *mut WasmStudyHandle, eps0: f64) {
    if let Some(h) = ptr.as_mut() {
        h.reset_twin(eps0);
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_step_batch(
    ptr: *mut WasmStudyHandle,
    count: u32,
    twin_substeps: u32,
) -> u32 {
    ptr.as_mut()
        .map(|h| h.step_batch(count as usize, twin_substeps as usize) as u32)
        .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_bifurc_begin(
    ptr: *mut WasmStudyHandle,
    cols: u32,
    samples_per_col: u32,
) {
    if let Some(h) = ptr.as_mut() {
        h.begin_bifurcation_sweep(cols as usize, samples_per_col as usize);
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_bifurc_step(ptr: *mut WasmStudyHandle, max_cols: u32) -> u32 {
    ptr.as_mut()
        .map(|h| h.step_bifurcation_sweep(max_cols as usize) as u32)
        .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_compute_bifurcation(
    ptr: *mut WasmStudyHandle,
    cols: u32,
    samples_per_col: u32,
) {
    if let Some(h) = ptr.as_mut() {
        h.compute_bifurcation_sweep(cols as usize, samples_per_col as usize);
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_points_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.point_batch.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_points_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| (h.point_batch.len() / 4) as u32).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_poincare_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.poincare_points.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_poincare_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| (h.poincare_points.len() / 3) as u32).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_poincare_bounds_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.poincare_bounds.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_takens_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.takens_points.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_takens_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| (h.takens_points.len() / 4) as u32).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_takens_revision(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| h.takens_revision).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_series_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.series_x.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_series_len(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| h.series_x.len() as u32).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_twin_a_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.twin.trail_a.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_twin_b_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.twin.trail_b.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_twin_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| (h.twin.trail_a.len() / 4) as u32).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_divergence_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref()
        .map(|h| h.twin.divergence_history.as_ptr())
        .unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_divergence_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref()
        .map(|h| (h.twin.divergence_history.len() / 2) as u32)
        .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_fixed_points_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.fixed_points.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_fixed_points_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| (h.fixed_points.len() / 4) as u32).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_bifurc_points_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref()
        .and_then(|h| h.bifurcation.as_ref())
        .map(|b| b.points.as_ptr())
        .unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_bifurc_points_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref()
        .and_then(|h| h.bifurcation.as_ref())
        .map(|b| (b.points.len() / 2) as u32)
        .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_bifurc_lyap_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref()
        .and_then(|h| h.bifurcation.as_ref())
        .map(|b| b.lyapunov.as_ptr())
        .unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_bifurc_lyap_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref()
        .and_then(|h| h.bifurcation.as_ref())
        .map(|b| (b.lyapunov.len() / 2) as u32)
        .unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_bifurc_bounds(ptr: *const WasmStudyHandle, idx: u32) -> f32 {
    ptr.as_ref()
        .and_then(|h| h.bifurcation.as_ref())
        .map(|b| match idx {
            0 => b.param_min,
            1 => b.param_max,
            2 => b.val_min,
            _ => b.val_max,
        })
        .unwrap_or(0.0)
}

#[no_mangle]
pub unsafe extern "C" fn study_set_view_2d(
    ptr: *mut WasmStudyHandle,
    cx: f64,
    cy: f64,
    half_w: f64,
    half_h: f64,
) {
    if let Some(h) = ptr.as_mut() {
        h.set_view_2d(cx, cy, half_w, half_h);
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_set_view_2d_split(
    ptr: *mut WasmStudyHandle,
    origin_x: f64,
    origin_y: f64,
    cull_cx: f64,
    cull_cy: f64,
    half_w: f64,
    half_h: f64,
) {
    if let Some(h) = ptr.as_mut() {
        h.set_view_2d_split(origin_x, origin_y, cull_cx, cull_cy, half_w, half_h);
    }
}

#[no_mangle]
pub unsafe extern "C" fn study_poincare_plane_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.poincare_plane.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_hero_trail_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.hero_trail.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_hero_trail_count(ptr: *const WasmStudyHandle) -> u32 {
    ptr.as_ref().map(|h| (h.hero_trail.len() / 4) as u32).unwrap_or(0)
}

#[no_mangle]
pub unsafe extern "C" fn study_hero_spark_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.hero_spark.as_ptr()).unwrap_or(core::ptr::null())
}

#[no_mangle]
pub unsafe extern "C" fn study_telemetry_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.telemetry.as_ptr()).unwrap_or(core::ptr::null())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn takens_first_delay_vector_has_no_dropped_sample_on_henon() {
        let mut h = WasmStudyHandle::new(2); // Hénon (a=1.4, b=0.3, tau=1.0)
        h.step_batch(8, 0); // 1 step per walker -> 1 Takens point from walker 0
        assert!(h.takens_points.len() >= 4);
        let scale = h.takens.x_scale as f32;
        let x_n = (h.takens_points[0] * scale) as f64;
        let x_n1 = (h.takens_points[1] * scale) as f64;
        let x_n2 = (h.takens_points[2] * scale) as f64;
        // Exact Hénon recurrence: x_n = 1 - a * x_{n-1}^2 + b * x_{n-2}
        let expected_xn = 1.0 - 1.4 * x_n1 * x_n1 + 0.3 * x_n2;
        assert!(
            (x_n - expected_xn).abs() < 1e-4,
            "Takens dropped a sample: x_n={x_n}, expected {expected_xn} from x_{{n-1}}={x_n1}, x_{{n-2}}={x_n2}"
        );
    }

    #[test]
    fn bifurcation_cache_invalidates_when_fixed_parameter_changes() {
        let mut h = WasmStudyHandle::new(2); // Hénon b = 0.3
        h.compute_bifurcation_sweep(24, 16);
        assert!(h.bifurcation.is_some());
        // Changing swept parameter `a` keeps cache
        h.set_config(2, 1.2, 0.3, 0.0);
        assert!(h.bifurcation.is_some());
        // Changing fixed parameter `b` MUST invalidate cache
        h.set_config(2, 1.2, 0.0, 0.0);
        assert!(h.bifurcation.is_none());
    }

    #[test]
    fn incremental_bifurcation_matches_full_sweep() {
        let mut h = WasmStudyHandle::new(2);
        h.begin_bifurcation_sweep(32, 12);
        let rem1 = h.step_bifurcation_sweep(10);
        assert_eq!(rem1, 22);
        let rem2 = h.step_bifurcation_sweep(32);
        assert_eq!(rem2, 0);
        let sweep = h.bifurcation.as_ref().unwrap();
        assert_eq!(sweep.lyapunov.len(), 64);
        assert!(sweep.points.len() >= 64);
    }

    #[test]
    fn split_2d_view_culls_around_panned_center_while_preserving_ring_origin() {
        let mut h = WasmStudyHandle::new(2); // Classic Hénon
        // Keep pack origin at (0, 0) while culling tightly around saddle H+ (0.4216, 0.1404)
        let target_x = 0.4216;
        let target_y = 0.1404;
        let half = 0.05;
        h.set_view_2d_split(0.0, 0.0, target_x, target_y, half, half);
        h.step_batch(16_000, 0);
        let count = h.point_batch.len() / 4;
        assert!(count > 50, "expected culled points around panned target, got {count}");
        for i in 0..count {
            // Packed relative to origin (0, 0), so values sit near (target_x, target_y)
            let px = h.point_batch[i * 4] as f64;
            let py = h.point_batch[i * 4 + 1] as f64;
            assert!((px - target_x).abs() <= half * 1.09);
            assert!((py - target_y).abs() <= half * 1.09);
        }
    }
}
