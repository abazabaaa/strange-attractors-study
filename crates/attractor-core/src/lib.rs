pub mod bifurcation;
pub mod integrator;
pub mod lyapunov;
pub mod poincare;
pub mod systems;
pub mod takens;

#[cfg(test)]
mod tests {
    use crate::bifurcation::{compute_bifurcation, compute_bifurcation_column, sweep_range};
    use crate::integrator::{is_escaped, step_state};
    use crate::lyapunov::{
        compute_lyapunov_spectrum, kaplan_yorke_dimension, LyapunovEstimator, TwinTracker,
    };
    use crate::poincare::detect_crossing;
    use crate::systems::{AttractorConfig, AttractorKind};
    use crate::takens::TakensEmbedder;

    /// Count distinct clustered return values within `tol` (used to verify period 1, 2, 4, chaos).
    fn distinct_clusters(vals: &[f32], tol: f32) -> usize {
        let mut sorted = vals.to_vec();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let mut clusters: Vec<f32> = Vec::new();
        for v in sorted {
            if let Some(&last) = clusters.last() {
                if (v - last).abs() > tol {
                    clusters.push(v);
                }
            } else {
                clusters.push(v);
            }
        }
        clusters.len()
    }

    #[test]
    fn lorenz_lyapunov_spectrum_liouville_and_kaplan_yorke() {
        let cfg = AttractorConfig::lorenz_classic();
        let spec = compute_lyapunov_spectrum(cfg, 80_000);
        assert!(!spec.escaped);
        let [l1, l2, l3] = spec.exponents;
        assert!(
            (0.86..=0.95).contains(&l1),
            "Lorenz lambda_1 out of textbook range: {l1}"
        );
        assert!(l2.abs() < 0.03, "Lorenz lambda_2 should be ~0: {l2}");
        let expected_sum = -(cfg.p1 + 1.0 + cfg.p3);
        let actual_sum = l1 + l2 + l3;
        assert!(
            (actual_sum - expected_sum).abs() < 0.05,
            "Liouville identity failed: got {actual_sum}, expected {expected_sum}"
        );
        assert!(
            (2.04..=2.09).contains(&spec.kaplan_yorke_dim),
            "Lorenz Kaplan-Yorke dimension out of range: {}",
            spec.kaplan_yorke_dim
        );
    }

    #[test]
    fn spectrum_snapshots_include_unfinished_qr_interval() {
        let cfg = AttractorConfig::lorenz_classic();
        let expected_sum = -(cfg.p1 + 1.0 + cfg.p3);
        for &steps in &[9usize, 11usize] {
            let mut est = LyapunovEstimator::new(cfg);
            est.advance(steps);
            let spec = est.spectrum();
            let sum = spec.exponents[0] + spec.exponents[1] + spec.exponents[2];
            assert!(
                (sum - expected_sum).abs() < 0.15,
                "Snapshot at {steps} steps missed unfinished QR interval: sum={sum}, expected={expected_sum}"
            );
        }
    }

    #[test]
    fn kaplan_yorke_exact_zero_and_periodic_rossler() {
        // Exact limit cycle [0, -1, -2] must have dimension 1.0, not 0.0
        assert!((kaplan_yorke_dimension(&[0.0, -1.0, -2.0]) - 1.0).abs() < 1e-12);
        // Stable fixed point [-0.5, -1.0, -2.0] has dimension 0.0
        assert!((kaplan_yorke_dimension(&[-0.5, -1.0, -2.0]) - 0.0).abs() < 1e-12);

        // Live periodic Rössler at c = 4.0 (period-4 limit cycle) should report D_KY = 1.0
        let mut cfg = AttractorConfig::rossler_classic();
        cfg.p3 = 4.0;
        let spec = compute_lyapunov_spectrum(cfg, 40_000);
        assert!(
            (spec.kaplan_yorke_dim - 1.0).abs() < 0.05,
            "Periodic Rossler c=4.0 should have D_KY ~ 1.0, got {} (exps={:?})",
            spec.kaplan_yorke_dim,
            spec.exponents
        );
    }

    #[test]
    fn rossler_lyapunov_spectrum_and_period_doubling_cascade() {
        let cfg = AttractorConfig::rossler_classic();
        let spec = compute_lyapunov_spectrum(cfg, 60_000);
        assert!(!spec.escaped);
        let [l1, l2, l3] = spec.exponents;
        assert!((0.055..=0.09).contains(&l1), "Rossler lambda_1: {l1}");
        assert!(l2.abs() < 0.02, "Rossler lambda_2: {l2}");
        assert!((-5.65..=-5.15).contains(&l3), "Rossler lambda_3: {l3}");
        assert!(
            (2.005..=2.025).contains(&spec.kaplan_yorke_dim),
            "Rossler D_KY: {}",
            spec.kaplan_yorke_dim
        );

        // Verify actual return-map period across Period-1, Period-2, Period-4, and Chaos!
        let (p_min, p_max, _, _) = sweep_range(AttractorKind::Rossler);
        let regimes = [
            (2.5_f64, 1usize, 1usize),  // Period-1
            (3.5_f64, 2usize, 2usize),  // Period-2
            (4.0_f64, 4usize, 4usize),  // Period-4
            (5.7_f64, 12usize, 64usize), // Chaos
        ];
        let total_cols = 4701usize; // 0.001 resolution in [1.5, 6.2]
        for (c_target, min_p, max_p) in regimes {
            let col = (((c_target - p_min) / (p_max - p_min)) * ((total_cols - 1) as f64)).round() as usize;
            let mut pts = Vec::new();
            let mut lyap = Vec::new();
            compute_bifurcation_column(cfg, col, total_cols, 32, &mut pts, &mut lyap);
            let vals: Vec<f32> = pts.chunks_exact(2).map(|p| p[1]).collect();
            let n_branches = distinct_clusters(&vals, 0.05);
            assert!(
                (min_p..=max_p).contains(&n_branches),
                "Rossler c={c_target}: expected {min_p}..={max_p} return branches, got {n_branches} (vals={vals:?})"
            );
        }
    }

    #[test]
    fn lorenz_sweep_settles_preturbulence_at_rho_20() {
        let cfg = AttractorConfig::lorenz_classic();
        let (p_min, p_max, _, _) = sweep_range(AttractorKind::Lorenz);
        let total_cols = 446usize; // 0.1 resolution in [0.5, 45.0]
        let col = (((20.0 - p_min) / (p_max - p_min)) * ((total_cols - 1) as f64)).round() as usize;
        let mut pts = Vec::new();
        let mut lyap = Vec::new();
        compute_bifurcation_column(cfg, col, total_cols, 48, &mut pts, &mut lyap);
        let lam1 = lyap[1];
        assert!(
            lam1 < 0.0,
            "Lorenz rho=20 must settle to fixed point with negative lambda_1, got {lam1}"
        );
        let vals: Vec<f32> = pts.chunks_exact(2).map(|p| p[1]).collect();
        assert!(!vals.is_empty());
        for &z in &vals {
            assert!(
                (z - 19.0).abs() < 0.3,
                "Lorenz rho=20 should settle to z ≈ 19, got {z}"
            );
        }
    }

    #[test]
    fn henon_lyapunov_spectrum_exact_jacobian_det_and_superstable_cycle() {
        let cfg = AttractorConfig::henon_classic();
        let spec = compute_lyapunov_spectrum(cfg, 50_000);
        assert!(!spec.escaped);
        let [l1, l2, _] = spec.exponents;
        assert!((0.39..=0.44).contains(&l1), "Henon lambda_1: {l1}");
        let expected_sum = cfg.p2.abs().ln();
        assert!(((l1 + l2) - expected_sum).abs() < 1e-4);
        assert!((1.23..=1.29).contains(&spec.kaplan_yorke_dim));

        // Superstable cycle at a = 1.0, b = 0.0 (0 -> 1 -> 0, multiplier = 0 -> lambda_1 = -inf)
        let superstable = AttractorConfig {
            kind: AttractorKind::Henon,
            p1: 1.0,
            p2: 0.0,
            p3: 0.0,
        };
        let ss_spec = compute_lyapunov_spectrum(superstable, 2000);
        assert!(!ss_spec.escaped);
        assert!(
            ss_spec.exponents[0].is_infinite() && ss_spec.exponents[0].is_sign_negative(),
            "Superstable Henon (a=1, b=0) must preserve tangent collapse (-inf), got {:?}",
            ss_spec.exponents
        );
        assert_eq!(ss_spec.kaplan_yorke_dim, 0.0);
    }

    #[test]
    fn fixed_points_are_exact_equilibria() {
        for kind in [AttractorKind::Lorenz, AttractorKind::Rossler, AttractorKind::Henon] {
            let cfg = AttractorConfig::classic(kind);
            let fps = cfg.fixed_points();
            assert!(!fps.is_empty());
            for fp in fps {
                if kind.is_discrete() {
                    let next = cfg.map_step(fp);
                    assert!((next[0] - fp[0]).abs() < 1e-12);
                    assert!((next[1] - fp[1]).abs() < 1e-12);
                } else {
                    let f = cfg.rhs(fp);
                    assert!(f[0].abs() < 1e-11 && f[1].abs() < 1e-11 && f[2].abs() < 1e-11);
                }
            }
        }
    }

    #[test]
    fn twin_trajectories_exhibit_exponential_divergence_on_lorenz() {
        let cfg = AttractorConfig::lorenz_classic();
        let eps0 = 1e-6;
        let mut twin = TwinTracker::new(cfg, eps0, 512, 2048);
        assert!((twin.separation() - eps0).abs() < 1e-12);
        twin.step(3600);
        assert!(!twin.escaped);
        assert!(twin.separation() > 1.0);
    }

    #[test]
    fn poincare_crossings_exact_plane_and_orientation() {
        // Test Lorenz at rho = 1.5 -> exact plane z0 = 0.5 (not clamped to 1.0!)
        let mut cfg = AttractorConfig::lorenz_classic();
        cfg.p2 = 1.5;
        let p0 = [2.0, 4.0, 0.25];
        let p1 = [6.0, 8.0, 0.75];
        // Midpoint alpha = 0.5 -> (u, v) = (4.0, 6.0)
        let cross = detect_crossing(&cfg, p0, p1).expect("upward crossing of z=0.5");
        assert!((cross.u - 4.0).abs() < 1e-12);
        assert!((cross.v - 6.0).abs() < 1e-12);
        // Reverse downward segment must be rejected
        assert!(detect_crossing(&cfg, p1, p0).is_none());
        // Segment crossing z=1.0 only (not z=0.5) must be rejected
        assert!(detect_crossing(&cfg, [0.0, 0.0, 0.8], [0.0, 0.0, 1.2]).is_none());
    }

    #[test]
    fn takens_embedding_matches_exact_delayed_samples() {
        let cfg = AttractorConfig::henon_classic();
        let mut emb = TakensEmbedder::new(&cfg, 128);
        for k in 0..20 {
            emb.push(k as f64);
        }
        let v = emb.reconstruct(2.0).expect("enough samples for tau=2");
        let inv = (1.0 / emb.x_scale) as f32;
        assert!((v[0] - 19.0 * inv).abs() < 1e-5);
        assert!((v[1] - 17.0 * inv).abs() < 1e-5);
        assert!((v[2] - 15.0 * inv).abs() < 1e-5);
    }

    #[test]
    fn bifurcation_sweeps_produce_points_and_lyapunov_curves() {
        for kind in [AttractorKind::Lorenz, AttractorKind::Rossler, AttractorKind::Henon] {
            let cfg = AttractorConfig::classic(kind);
            let sweep = compute_bifurcation(cfg, 40, 24);
            assert_eq!(sweep.lyapunov.len(), 80);
            assert!(sweep.points.len() >= 80);
        }
    }

    #[test]
    fn escape_guard_catches_divergent_henon_parameters() {
        let mut cfg = AttractorConfig::henon_classic();
        cfg.p1 = 3.5;
        let mut s = cfg.initial_state();
        let mut escaped = false;
        for _ in 0..100 {
            s = step_state(&cfg, s, 1.0);
            if is_escaped(&cfg, s) {
                escaped = true;
                break;
            }
        }
        assert!(escaped);
    }

    #[test]
    fn twin_decimation_preserves_initial_t0_and_period_detector_finds_rossler_period3_window() {
        // 1. TwinTracker 2x decimation preserves t=0 even past max_history AND handles capacity 0/1 safely
        let cfg = AttractorConfig::lorenz_classic();
        let mut twin0 = TwinTracker::new(cfg, 1e-6, 16, 0);
        twin0.step(50);
        assert_eq!(twin0.divergence_history.len(), 0);

        let mut twin1 = TwinTracker::new(cfg, 1e-6, 16, 1);
        twin1.step(50);
        assert_eq!(twin1.divergence_history.len(), 2);

        let mut twin = TwinTracker::new(cfg, 1e-6, 128, 128);
        twin.step(2000);
        assert!(twin.divergence_history.len() <= 256);
        assert!((twin.divergence_history[0] - 0.0).abs() < 1e-6);
        assert!(twin.divergence_history[1] < -5.5);
        // Verify timestamps remain strictly monotonic after repeated decimations
        for pair in twin.divergence_history.chunks_exact(2).collect::<Vec<_>>().windows(2) {
            assert!(pair[1][0] > pair[0][0], "Timestamps must be strictly increasing");
        }

        // 2. Period detector finds the Period-3 island inside Rössler chaos (c ~ 5.29)
        let mut rcfg = AttractorConfig::rossler_classic();
        rcfg.p3 = 5.29;
        let mut s = rcfg.initial_state();
        for _ in 0..25_000 {
            s = step_state(&rcfg, s, rcfg.default_dt());
        }
        let mut crossings = Vec::new();
        for _ in 0..25_000 {
            let prev = s;
            s = step_state(&rcfg, s, rcfg.default_dt());
            if let Some(c) = detect_crossing(&rcfg, prev, s) {
                crossings.push([c.u, c.v]);
            }
        }
        let p = crate::poincare::estimate_orbit_period(&crossings, 0.25);
        assert_eq!(p, 3, "Expected Period-3 island at Rossler c=5.29, got {p}");
    }
}
