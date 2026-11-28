# Strange Attractors Study

An interactive, high-resolution scientific workbench for understanding the **Lorenz (1963)**, **Rössler (1976)**, and **Hénon (1976)** strange attractors — and going **one level lower** into the multidimensional geometry of deterministic chaos.

## What It Demonstrates

1. **Invariant Measure vs. Single Trajectory** — Accumulates millions of `f64` RK4 / discrete-map iterations into a WebGPU exact-integer atomic histogram buffer (`u32` hit counts + fixed-point linear RGB), rendered with logarithmic density exposure and AgX-style Display P3 tone mapping.
2. **Sensitive Dependence & Lyapunov Spectrum ($\lambda_1, \lambda_2, \lambda_3, D_{\text{KY}}$)** — Live Benettin QR Gram-Schmidt Lyapunov spectrum, Kaplan–Yorke fractal dimension, and twin trajectories starting $\varepsilon_0 = 10^{-6}$ apart with a live $\log_{10}|\Delta x(t)|$ divergence curve, theoretical $\lambda_1 t$ slope, and prediction horizon $t_{\text{pred}}$.
3. **Stretching, Folding & Poincaré Cross-Sections** — Oriented 3D Poincaré section plane ($\Sigma: z = \rho - 1$ for Lorenz, $x = 0, y < 0$ for Rössler) synchronized with a zoomable 2D return map, plus `f64`-centered deep fractal zoom down to $50{,}000\times$ on Hénon to resolve Cantor-set layers.
4. **Route to Chaos & Feigenbaum Universality ($\delta \approx 4.669$)** — Non-blocking incremental bifurcation diagram + $\lambda_1(\text{param})$ curve with interactive click/drag parameter scrubbing through Fixed Point → Period-1 → Period-2 → Period-4 → Chaos.
5. **Takens' Delay Embedding Reconstruction** — Builds a 3-coordinate delay reconstruction $(x(t), x(t-\tau), x(t-2\tau))$ directly from the 1D scalar observable $x(t)$ with an interactive $\tau$ lag slider (illustrating how observable choice and lag $\tau$ unfold the hidden geometry; Takens' generic embedding theorem guarantees an embedding in dimension $\ge 2m + 1$ for an $m$-dimensional manifold).

## Architecture

- **`crates/attractor-core`**: Pure Rust `f64` mathematical engine (RK4 + tangent-space variational integrator, Benettin QR Lyapunov spectrum, exact oriented Poincaré crossings & section geometry, Takens delay embedder, incremental bifurcation sweep).
- **`crates/attractor-wasm`**: Zero-dependency `wasm32-unknown-unknown` (`+simd128`) FFI exposing flat GPU-ready `f32` buffers and `f64`-centered 2D viewport culling.
- **`web/`**: TypeScript + Vite + WebGPU compute-histogram HDR renderer (with automatic fresh-canvas Canvas2D fallback) + high-DPI vector overlays and synchronized study panels.

## Quickstart

```bash
# Run Rust mathematical verification tests
cargo test --workspace

# Build WASM + run Vitest suite + production Vite bundle
cd web
pnpm install
pnpm test
pnpm run build

# Launch local interactive workbench
pnpm run preview
```
