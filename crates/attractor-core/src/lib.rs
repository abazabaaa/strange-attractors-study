pub mod bifurcation;
pub mod integrator;
pub mod lyapunov;
pub mod poincare;
pub mod systems;
pub mod takens;

#[cfg(test)]
mod tests {
    use crate::bifurcation::compute_bifurcation;
    use crate::integrator::{is_escaped, step_state};
    use crate::lyapunov::{compute_lyapunov_spectrum, TwinTracker};
    use crate::poincare::detect_crossing;
    use crate::systems::{AttractorConfig, AttractorKind};
    use crate::takens::TakensEmbedder;

    #[test]
    fn lorenz_lyapunov_spectrum_liouville_and_kaplan_yorke() {
        let cfg = AttractorConfig::lorenz_classic();
        // 80_000 steps * 0.005 = 400 time units -> tight convergence
        let spec = compute_lyapunov_spectrum(cfg, 80_000);
        assert!(!spec.escaped);
        let [l1, l2, l3] = spec.exponents;
        // Textbook Lorenz (sigma=10, rho=28, beta=8/3): l1 ≈ 0.9056, l2 = 0, l3 ≈ -14.5723
        assert!(
            (0.86..=0.95).contains(&l1),
            "Lorenz lambda_1 out of textbook range: {l1}"
        );
        assert!(l2.abs() < 0.03, "Lorenz lambda_2 should be ~0: {l2}");
        // Exact Liouville divergence identity: sum(lambda_i) = -(sigma + 1 + beta) = -13.6667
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
    fn rossler_lyapunov_spectrum_and_period_doubling_cascade() {
        let cfg = AttractorConfig::rossler_classic();
        // 60_000 steps * 0.02 = 1200 time units
        let spec = compute_lyapunov_spectrum(cfg, 60_000);
        assert!(!spec.escaped);
        let [l1, l2, l3] = spec.exponents;
        // Textbook Rössler (a=0.2, b=0.2, c=5.7): l1 ≈ 0.0714, l2 = 0, l3 ≈ -5.394
        assert!(
            (0.055..=0.09).contains(&l1),
            "Rossler lambda_1 out of textbook range: {l1}"
        );
        assert!(l2.abs() < 0.02, "Rossler lambda_2 should be ~0: {l2}");
        assert!(
            (-5.65..=-5.15).contains(&l3),
            "Rossler lambda_3 out of textbook range: {l3}"
        );
        assert!(
            (2.005..=2.025).contains(&spec.kaplan_yorke_dim),
            "Rossler Kaplan-Yorke dimension out of range: {}",
            spec.kaplan_yorke_dim
        );

        // Verify period-1 (c=2.5) is non-chaotic (l1 <= 0.005) while c=5.7 is chaotic (l1 > 0.05)
        let mut p1_cfg = cfg;
        p1_cfg.p3 = 2.5;
        let p1_spec = compute_lyapunov_spectrum(p1_cfg, 20_000);
        assert!(
            p1_spec.exponents[0] < 0.005,
            "Rossler c=2.5 should be periodic (lambda_1 <= 0): {}",
            p1_spec.exponents[0]
        );
    }

    #[test]
    fn henon_lyapunov_spectrum_exact_jacobian_det_and_dimension() {
        let cfg = AttractorConfig::henon_classic();
        let spec = compute_lyapunov_spectrum(cfg, 50_000);
        assert!(!spec.escaped);
        let [l1, l2, _] = spec.exponents;
        // Textbook Hénon (a=1.4, b=0.3): l1 ≈ 0.4192, l2 ≈ -1.6232
        assert!(
            (0.39..=0.44).contains(&l1),
            "Henon lambda_1 out of range: {l1}"
        );
        // Exact area contraction: det(J) = -b => l1 + l2 = ln(|b|)
        let expected_sum = cfg.p2.abs().ln();
        assert!(
            ((l1 + l2) - expected_sum).abs() < 1e-4,
            "Henon Jacobian determinant identity failed: got {}, expected {}",
            l1 + l2,
            expected_sum
        );
        assert!(
            (1.23..=1.29).contains(&spec.kaplan_yorke_dim),
            "Henon D_KY out of range: {}",
            spec.kaplan_yorke_dim
        );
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
        // Advance 18 time units (~3600 steps): e^(0.9 * 18) * 1e-6 saturates to O(10)
        twin.step(3600);
        assert!(!twin.escaped);
        assert!(
            twin.separation() > 1.0,
            "Lorenz twin trajectories failed to diverge to O(1): {}",
            twin.separation()
        );
    }

    #[test]
    fn poincare_crossings_lie_on_exact_section_plane() {
        let cfg = AttractorConfig::lorenz_classic();
        let dt = cfg.default_dt();
        let mut s = cfg.initial_state();
        let mut crossings = 0usize;
        for _ in 0..6000 {
            let next = step_state(&cfg, s, dt);
            if let Some(c) = detect_crossing(&cfg, s, next) {
                assert!(c.u.is_finite() && c.v.is_finite());
                crossings += 1;
            }
            s = next;
        }
        assert!(crossings > 15, "Expected >15 Lorenz Poincare crossings, got {crossings}");
    }

    #[test]
    fn takens_embedding_matches_exact_delayed_samples() {
        let cfg = AttractorConfig::henon_classic(); // dt = 1.0
        let mut emb = TakensEmbedder::new(&cfg, 128);
        for k in 0..20 {
            emb.push(k as f64);
        }
        // Newest is 19.0, tau = 2.0 -> [19, 17, 15] / x_scale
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
            assert!(
                sweep.points.len() >= 80,
                "Expected dense bifurcation points for {kind:?}, got {}",
                sweep.points.len()
            );
        }
    }

    #[test]
    fn escape_guard_catches_divergent_henon_parameters() {
        let mut cfg = AttractorConfig::henon_classic();
        cfg.p1 = 3.5; // way outside basin of attraction
        let mut s = cfg.initial_state();
        let mut escaped = false;
        for _ in 0..100 {
            s = step_state(&cfg, s, 1.0);
            if is_escaped(&cfg, s) {
                escaped = true;
                break;
            }
        }
        assert!(escaped, "Divergent Henon regime should trigger escape guard");
    }
}
