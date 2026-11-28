//! Zero-dependency wasm32+simd128 bindings for the Strange Attractors study app.
//! Exposes flat f32 GPU-ready buffers directly inside linear WASM memory.

use attractor_core::bifurcation::{compute_bifurcation, BifurcationSweep};
use attractor_core::integrator::{is_escaped, step_state};
use attractor_core::lyapunov::{LyapunovEstimator, TwinTracker};
use attractor_core::poincare::{detect_crossing, section_bounds};
use attractor_core::systems::{AttractorConfig, AttractorKind};
use attractor_core::takens::TakensEmbedder;

const TELEMETRY_LEN: usize = 12;

pub struct WasmStudyHandle {
    cfg: AttractorConfig,
    dt: f64,
    /// Multi-walker invariant-measure states (8 independent trajectories for ultra-fast density buildup)
    walkers: Vec<[f64; 3]>,
    escaped: bool,
    /// Packed [x, y, z, metric] f32 points generated per batch for WebGPU HDR density splatting
    point_batch: Vec<f32>,
    /// Packed [u, v, metric] f32 Poincaré section crossings
    poincare_points: Vec<f32>,
    max_poincare: usize,
    /// Takens delay embedding state + packed [x0, x1, x2, metric] reconstructed 3D trail
    takens: TakensEmbedder,
    takens_tau: f64,
    takens_points: Vec<f32>,
    max_takens_points: usize,
    /// Recent 1D x(t) scalar time series (normalized)
    series_x: Vec<f32>,
    /// Live Benettin QR Lyapunov estimator
    lyap: LyapunovEstimator,
    /// Live twin-trajectory divergence tracker
    twin: TwinTracker,
    /// Cached fixed points (normalized [x, y, z, kind_flag])
    fixed_points: Vec<f32>,
    /// Cached bifurcation sweep
    bifurcation: Option<BifurcationSweep>,
    /// Total invariant-measure points accumulated since last reset
    total_points: u64,
    /// Telemetry snapshot:
    /// [0] lambda_1, [1] lambda_2, [2] lambda_3, [3] kaplan_yorke_dim,
    /// [4] twin_separation, [5] twin_elapsed_t, [6] t_pred_horizon,
    /// [7] total_points, [8] escaped (0/1), [9] phase_dim (2/3),
    /// [10] section_u_min.. -> bounds exposed via separate getter, [10] lyap_time, [11] eps0
    telemetry: [f32; TELEMETRY_LEN],
    poincare_bounds: [f32; 4],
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
            max_takens_points: 16_384,
            series_x: Vec::with_capacity(512),
            lyap: LyapunovEstimator::new(cfg),
            twin: TwinTracker::new(cfg, 1e-6, 1024, 1024),
            fixed_points: Vec::new(),
            bifurcation: None,
            total_points: 0,
            telemetry: [0.0; TELEMETRY_LEN],
            poincare_bounds: [0.0; 4],
        };
        h.rebuild_state();
        h
    }

    pub fn set_config(&mut self, kind_u32: u32, p1: f64, p2: f64, p3: f64) {
        let kind = AttractorKind::from_u32(kind_u32);
        let kind_changed = kind != self.cfg.kind;
        self.cfg = AttractorConfig { kind, p1, p2, p3 };
        self.dt = self.cfg.default_dt();
        if kind_changed {
            self.takens_tau = TakensEmbedder::default_tau(kind);
            self.bifurcation = None;
        }
        self.rebuild_state();
    }

    pub fn set_takens_tau(&mut self, tau: f64) {
        self.takens_tau = tau.max(self.dt);
        self.takens_points.clear();
    }

    pub fn reset_twin(&mut self, eps0: f64) {
        self.twin.eps0 = eps0.clamp(1e-12, 1e-1);
        self.twin.reset_from_warmup();
        self.refresh_telemetry();
    }

    fn rebuild_state(&mut self) {
        self.escaped = false;
        self.total_points = 0;
        self.point_batch.clear();
        self.poincare_points.clear();
        self.takens = TakensEmbedder::new(&self.cfg, 4096);
        self.takens_points.clear();
        self.series_x.clear();

        // Spawn 8 slightly jittered walkers warmed up onto the attractor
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

        // Prime Takens buffer with walker 0
        if !self.escaped {
            let mut s0 = self.walkers[0];
            for _ in 0..600 {
                self.takens.push(s0[0]);
                s0 = step_state(&self.cfg, s0, self.dt);
                if is_escaped(&self.cfg, s0) {
                    self.escaped = true;
                    break;
                }
            }
            self.walkers[0] = s0;
        }

        // Fixed points
        self.fixed_points.clear();
        for fp in self.cfg.fixed_points() {
            let n = self.cfg.normalize(fp);
            self.fixed_points.extend_from_slice(&[n[0], n[1], n[2], 1.0]);
        }

        // Poincaré bounds
        let b = section_bounds(&self.cfg);
        self.poincare_bounds = [b[0] as f32, b[1] as f32, b[2] as f32, b[3] as f32];

        // Fresh Lyapunov + Twin tracker (pre-advance Lyapunov slightly so initial readout is immediate)
        self.lyap = LyapunovEstimator::new(self.cfg);
        self.lyap.advance(if self.cfg.kind.is_discrete() { 2000 } else { 4000 });
        self.twin = TwinTracker::new(self.cfg, self.twin.eps0, 1024, 1024);

        self.refresh_telemetry();
    }

    /// Generate `count` new invariant-measure points + advance live twin, Poincaré, Takens, and Lyapunov.
    pub fn step_batch(&mut self, count: usize, twin_substeps: usize) -> usize {
        self.point_batch.clear();
        if self.escaped || count == 0 {
            self.refresh_telemetry();
            return 0;
        }
        let n_walkers = self.walkers.len();
        let per_walker = (count / n_walkers).max(1);
        let mut generated = 0usize;

        for w in 0..n_walkers {
            let mut s = self.walkers[w];
            for _ in 0..per_walker {
                let prev = s;
                s = step_state(&self.cfg, s, self.dt);
                if is_escaped(&self.cfg, s) {
                    self.escaped = true;
                    break;
                }
                let norm = self.cfg.normalize(s);
                let metric = self.cfg.point_metric(s);
                self.point_batch
                    .extend_from_slice(&[norm[0], norm[1], norm[2], metric]);
                generated += 1;

                // Record Poincaré crossings from walker 0 & 1 for fast crisp section buildup
                if w < 2 {
                    if let Some(cross) = detect_crossing(&self.cfg, prev, s) {
                        if self.poincare_points.len() >= self.max_poincare * 3 {
                            self.poincare_points.drain(0..3);
                        }
                        self.poincare_points.extend_from_slice(&[
                            cross.u as f32,
                            cross.v as f32,
                            cross.metric,
                        ]);
                    }
                }

                // Feed Takens embedder strictly from walker 0 (single scalar observable x(t))
                if w == 0 {
                    self.takens.push(s[0]);
                    if let Some(rec) = self.takens.reconstruct(self.takens_tau) {
                        if self.takens_points.len() >= self.max_takens_points * 4 {
                            self.takens_points.drain(0..4);
                        }
                        self.takens_points
                            .extend_from_slice(&[rec[0], rec[1], rec[2], metric]);
                    }
                }
            }
            self.walkers[w] = s;
            if self.escaped {
                break;
            }
        }

        self.total_points += generated as u64;
        self.takens.recent_series(320, &mut self.series_x);

        // Keep refining Lyapunov spectrum up to generous convergence horizon
        if self.lyap.step_count < 250_000 {
            self.lyap.advance(if self.cfg.kind.is_discrete() { 250 } else { 400 });
        }

        // Advance twin divergence smoothly
        if twin_substeps > 0 {
            self.twin.step(twin_substeps);
        }

        self.refresh_telemetry();
        generated
    }

    pub fn compute_bifurcation_sweep(&mut self, cols: usize, samples_per_col: usize) {
        self.bifurcation = Some(compute_bifurcation(self.cfg, cols, samples_per_col));
    }

    fn refresh_telemetry(&mut self) {
        let spec = self.lyap.spectrum();
        let l1 = spec.exponents[0];
        // Prediction horizon t_pred ≈ ln(1.0 / eps0) / lambda_1 when chaotic
        let t_pred = if l1 > 1e-4 {
            (1.0 / self.twin.eps0).ln() / l1
        } else {
            f64::INFINITY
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
pub unsafe extern "C" fn study_compute_bifurcation(
    ptr: *mut WasmStudyHandle,
    cols: u32,
    samples_per_col: u32,
) {
    if let Some(h) = ptr.as_mut() {
        h.compute_bifurcation_sweep(cols as usize, samples_per_col as usize);
    }
}

// Zero-copy buffer pointer & length getters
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
pub unsafe extern "C" fn study_telemetry_ptr(ptr: *const WasmStudyHandle) -> *const f32 {
    ptr.as_ref().map(|h| h.telemetry.as_ptr()).unwrap_or(core::ptr::null())
}
