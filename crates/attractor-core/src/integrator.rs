//! Deterministic f64 integrators: classic 4th-order Runge-Kutta (RK4) for
//! continuous flows, coupled variational RK4 for exact tangent-space evolution,
//! and exact map iteration for discrete systems (Hénon), with escape guards.

use crate::systems::AttractorConfig;

#[inline]
pub fn is_escaped(cfg: &AttractorConfig, s: [f64; 3]) -> bool {
    let r2 = s[0] * s[0] + s[1] * s[1] + s[2] * s[2];
    let limit = cfg.max_radius();
    !r2.is_finite() || r2 > limit * limit
}

#[inline]
fn add3(a: [f64; 3], b: [f64; 3], scale: f64) -> [f64; 3] {
    [
        a[0] + scale * b[0],
        a[1] + scale * b[1],
        a[2] + scale * b[2],
    ]
}

/// Advance state by one step (RK4 with `dt` for continuous flows; 1 iteration for Hénon).
#[inline]
pub fn step_state(cfg: &AttractorConfig, s: [f64; 3], dt: f64) -> [f64; 3] {
    if cfg.kind.is_discrete() {
        return cfg.map_step(s);
    }
    let k1 = cfg.rhs(s);
    let k2 = cfg.rhs(add3(s, k1, 0.5 * dt));
    let k3 = cfg.rhs(add3(s, k2, 0.5 * dt));
    let k4 = cfg.rhs(add3(s, k3, dt));
    let c = dt / 6.0;
    [
        s[0] + c * (k1[0] + 2.0 * k2[0] + 2.0 * k3[0] + k4[0]),
        s[1] + c * (k1[1] + 2.0 * k2[1] + 2.0 * k3[1] + k4[1]),
        s[2] + c * (k1[2] + 2.0 * k2[2] + 2.0 * k3[2] + k4[2]),
    ]
}

#[inline]
fn mat_mul_vec(j: &[[f64; 3]; 3], v: [f64; 3]) -> [f64; 3] {
    [
        j[0][0] * v[0] + j[0][1] * v[1] + j[0][2] * v[2],
        j[1][0] * v[0] + j[1][1] * v[1] + j[1][2] * v[2],
        j[2][0] * v[0] + j[2][1] * v[1] + j[2][2] * v[2],
    ]
}

/// Advance state AND an orthonormal basis `q` (column vectors q[col]) simultaneously.
/// Continuous flows integrate dQ/dt = J(x(t)) Q via coupled RK4.
/// Discrete maps multiply Q_{n+1} = J(x_n) Q_n.
#[inline]
pub fn step_state_and_tangent(
    cfg: &AttractorConfig,
    s: [f64; 3],
    q: [[f64; 3]; 3],
    dt: f64,
) -> ([f64; 3], [[f64; 3]; 3]) {
    if cfg.kind.is_discrete() {
        let j = cfg.jacobian(s);
        let next_s = cfg.map_step(s);
        let next_q = [
            mat_mul_vec(&j, q[0]),
            mat_mul_vec(&j, q[1]),
            mat_mul_vec(&j, q[2]),
        ];
        return (next_s, next_q);
    }

    let k1 = cfg.rhs(s);
    let j1 = cfg.jacobian(s);
    let dq1 = [
        mat_mul_vec(&j1, q[0]),
        mat_mul_vec(&j1, q[1]),
        mat_mul_vec(&j1, q[2]),
    ];

    let s2 = add3(s, k1, 0.5 * dt);
    let q2 = [
        add3(q[0], dq1[0], 0.5 * dt),
        add3(q[1], dq1[1], 0.5 * dt),
        add3(q[2], dq1[2], 0.5 * dt),
    ];
    let k2 = cfg.rhs(s2);
    let j2 = cfg.jacobian(s2);
    let dq2 = [
        mat_mul_vec(&j2, q2[0]),
        mat_mul_vec(&j2, q2[1]),
        mat_mul_vec(&j2, q2[2]),
    ];

    let s3 = add3(s, k2, 0.5 * dt);
    let q3 = [
        add3(q[0], dq2[0], 0.5 * dt),
        add3(q[1], dq2[1], 0.5 * dt),
        add3(q[2], dq2[2], 0.5 * dt),
    ];
    let k3 = cfg.rhs(s3);
    let j3 = cfg.jacobian(s3);
    let dq3 = [
        mat_mul_vec(&j3, q3[0]),
        mat_mul_vec(&j3, q3[1]),
        mat_mul_vec(&j3, q3[2]),
    ];

    let s4 = add3(s, k3, dt);
    let q4 = [
        add3(q[0], dq3[0], dt),
        add3(q[1], dq3[1], dt),
        add3(q[2], dq3[2], dt),
    ];
    let k4 = cfg.rhs(s4);
    let j4 = cfg.jacobian(s4);
    let dq4 = [
        mat_mul_vec(&j4, q4[0]),
        mat_mul_vec(&j4, q4[1]),
        mat_mul_vec(&j4, q4[2]),
    ];

    let c = dt / 6.0;
    let next_s = [
        s[0] + c * (k1[0] + 2.0 * k2[0] + 2.0 * k3[0] + k4[0]),
        s[1] + c * (k1[1] + 2.0 * k2[1] + 2.0 * k3[1] + k4[1]),
        s[2] + c * (k1[2] + 2.0 * k2[2] + 2.0 * k3[2] + k4[2]),
    ];
    let mut next_q = [[0.0; 3]; 3];
    for col in 0..3 {
        for row in 0..3 {
            next_q[col][row] = q[col][row]
                + c * (dq1[col][row]
                    + 2.0 * dq2[col][row]
                    + 2.0 * dq3[col][row]
                    + dq4[col][row]);
        }
    }
    (next_s, next_q)
}
