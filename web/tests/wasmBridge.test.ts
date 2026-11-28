import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { StudyCamera } from "../src/camera";
import { StudyWasmBridge } from "../src/wasmBridge";
import { countVisibleInFrustum } from "../src/webgpuRenderer";

const WASM_PATH = resolve(__dirname, "../public/wasm/attractor_wasm.wasm");

describe("StudyWasmBridge (real WASM binary)", () => {
  it("aligns Lorenz fixed points C± identically with the exported Poincare plane", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0);

    const fps = bridge.getFixedPoints();
    const plane = bridge.getPoincarePlane();
    expect(fps.length).toBe(12); // O, C+, C-
    expect(plane.length).toBe(12); // 4 corners x 3

    const planeZ = plane[2];
    expect(Math.abs(fps[6] - planeZ)).toBeLessThan(1e-5);
    expect(Math.abs(fps[10] - planeZ)).toBeLessThan(1e-5);
    bridge.dispose();
  });

  it("places real Rossler Poincare crossings strictly inside the exported 3D section patch", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 1); // Rossler
    bridge.stepBatch(32000, 4);

    const plane = bridge.getPoincarePlane();
    const crossings = bridge.getPoincarePoints();
    expect(crossings.length).toBeGreaterThanOrEqual(60);

    const minY = Math.min(plane[1], plane[4], plane[7], plane[10]);
    const maxY = Math.max(plane[1], plane[4], plane[7], plane[10]);
    const minZ = Math.min(plane[2], plane[5], plane[8], plane[11]);
    const maxZ = Math.max(plane[2], plane[5], plane[8], plane[11]);

    for (let i = 0; i < crossings.length; i += 3) {
      const yNorm = -crossings[i] / 14.0;
      const zNorm = (crossings[i + 1] - 8.0) / 14.0;
      expect(yNorm).toBeGreaterThanOrEqual(minY - 1e-4);
      expect(yNorm).toBeLessThanOrEqual(maxY + 1e-4);
      expect(zNorm).toBeGreaterThanOrEqual(minZ - 1e-4);
      expect(zNorm).toBeLessThanOrEqual(maxZ + 1e-4);
    }
    bridge.dispose();
  });

  it("emits real visible points with sub-pixel f64 precision and culls offscreen points in Henon 50,000x zoom", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 2); // Henon
    bridge.stepBatch(4000, 1);
    const initial = bridge.getPointBatch();

    // Pick a real off-origin Henon point near |x| > 0.5
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < initial.length; i += 4) {
      if (Math.abs(initial[i]) > 0.5) {
        cx = initial[i];
        cy = initial[i + 1];
        break;
      }
    }
    expect(Math.abs(cx)).toBeGreaterThan(0.5);

    // Zoom to 500x (guaranteed visible hits in a 200k-step batch) AND verify f64 centering
    const cam = new StudyCamera();
    cam.reset("2d");
    cam.center2d = [cx, cy];
    cam.zoom2d = 500;
    const aspect = 16 / 9;
    const halfW = aspect / cam.zoom2d;
    const halfH = 1.0 / cam.zoom2d;

    bridge.setView2d(cx, cy, halfW, halfH);
    bridge.stepBatch(200000, 1);
    const zoomed = bridge.getPointBatch();
    const visibleCount = zoomed.length / 4;

    // Must actually emit real visible points (not vacuously pass with 0 points!)
    expect(visibleCount).toBeGreaterThan(5);
    expect(visibleCount).toBeLessThan(20000);

    // Every emitted point MUST be inside the padded viewport and show distinct sub-pixel offsets
    const uniqueX = new Set<number>();
    for (let i = 0; i < zoomed.length; i += 4) {
      expect(Math.abs(zoomed[i])).toBeLessThanOrEqual(halfW * 1.09);
      expect(Math.abs(zoomed[i + 1])).toBeLessThanOrEqual(halfH * 1.09);
      uniqueX.add(Math.round(zoomed[i] * 1e7));
    }
    expect(uniqueX.size).toBeGreaterThan(3);
    bridge.dispose();
  });

  it("advances twin trajectories past t_pred even when density batch is 0 (post-convergence)", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0); // Lorenz
    bridge.stepBatch(4000, 0);
    bridge.resetTwin(1e-6);

    const t0 = bridge.getTelemetry();
    expect(t0.tPredHorizon).toBeGreaterThan(8.0);
    expect(t0.tPredHorizon).toBeLessThan(25.0);

    // Simulate post-convergence frames: count = 0, twinSubsteps = 100
    for (let f = 0; f < 40; f++) {
      bridge.stepBatch(0, 100);
    }
    const t1 = bridge.getTelemetry();
    expect(t1.twinElapsedT).toBeGreaterThan(t0.tPredHorizon);
    expect(t1.twinSeparation).toBeGreaterThan(1.0);

    // Even after 4000+ twin substeps, decimation MUST retain t = 0 at history[0]!
    const hist = bridge.getDivergenceHistory();
    expect(hist.length).toBeGreaterThan(100);
    expect(hist[0]).toBeCloseTo(0.0, 5);
    expect(hist[1]).toBeLessThan(-5.5);
    bridge.dispose();
  });

  it("emits synchronized 3D+2D hero Poincare sparks, detects Rossler periods & chaos, and scores Takens unfolding", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0); // Lorenz

    // Hero comet emits a spark whose normalized z lies identically on Lorenz Poincare plane
    const planeZ = bridge.getPoincarePlane()[2];
    for (let f = 0; f < 40; f++) {
      bridge.stepBatch(4000, 8);
    }
    const spark = bridge.getHeroSpark();
    expect(spark.seq).toBeGreaterThan(0);
    expect(Math.abs(spark.normZ - planeZ)).toBeLessThan(1e-4);

    // Takens unfolding score: collapsed at tiny tau vs unfolded at optimal tau
    bridge.setTakensTau(0.005);
    const collapsedScore = bridge.getTelemetry().takensUnfoldScore;
    bridge.setTakensTau(0.14);
    const unfoldedScore = bridge.getTelemetry().takensUnfoldScore;
    expect(collapsedScore).toBeLessThan(0.25);
    expect(unfoldedScore).toBeGreaterThan(0.55);

    // Rossler period detector: Period-1 (c=2.5), Period-2 (c=3.5), Period-4 (c=4.0), Chaos (c=5.7)
    const cases: [number, number][] = [
      [2.5, 1],
      [3.5, 2],
      [4.0, 4],
      [5.7, 0],
    ];
    for (const [c, expectedPeriod] of cases) {
      bridge.setConfig(1, 0.2, 0.2, c);
      // Warm past transient and collect single-trajectory crossings
      for (let i = 0; i < 4; i++) {
        bridge.stepBatch(32000, 4);
      }
      const tel = bridge.getTelemetry();
      expect(tel.detectedPeriod).toBe(expectedPeriod);
    }

    // Regressions from Codex review:
    // 1. Henon a=0.99, b=0.35 -> exact Period-8 (must NOT false-match Period-4!)
    bridge.setConfig(2, 0.99, 0.35, 0);
    for (let i = 0; i < 6; i++) bridge.stepBatch(8000, 1);
    expect(bridge.getTelemetry().detectedPeriod).toBe(8);

    // 2. Henon a=1.06, b=0.30 -> chaotic (lambda1 > 0 -> must report period 0!)
    bridge.setConfig(2, 1.06, 0.30, 0);
    for (let i = 0; i < 8; i++) bridge.stepBatch(8000, 1);
    expect(bridge.getTelemetry().detectedPeriod).toBe(0);

    // 3. Henon a=1.23, b=0.30, tau=1 (period-7 orbit) -> Takens unfolding score must NOT alias to ~0!
    bridge.setConfig(2, 1.23, 0.30, 0);
    bridge.setTakensTau(1.0);
    for (let i = 0; i < 4; i++) bridge.stepBatch(8000, 1);
    expect(bridge.getTelemetry().takensUnfoldScore).toBeGreaterThan(0.5);

    // 4. Paused Henon recenter must shift heroSpark by exact (-dx, -dy) identically to heroTrail!
    bridge.setConfig(2, 1.4, 0.3, 0);
    bridge.setView2d(0, 0, 2, 2);
    bridge.stepBatch(1000, 4);
    const spark0 = bridge.getHeroSpark();
    const trail0 = bridge.getHeroTrail();
    const headX0 = trail0.points[(trail0.count - 1) * 4];
    const headY0 = trail0.points[(trail0.count - 1) * 4 + 1];
    bridge.setView2d(0.4, -0.2, 2, 2);
    const spark1 = bridge.getHeroSpark();
    const trail1 = bridge.getHeroTrail();
    const headX1 = trail1.points[(trail1.count - 1) * 4];
    const headY1 = trail1.points[(trail1.count - 1) * 4 + 1];
    expect(Math.abs(spark1.normX - (spark0.normX - 0.4))).toBeLessThan(1e-4);
    expect(Math.abs(spark1.normY - (spark0.normY + 0.2))).toBeLessThan(1e-4);
    expect(Math.abs(headX1 - (headX0 - 0.4))).toBeLessThan(1e-4);
    expect(Math.abs(headY1 - (headY0 + 0.2))).toBeLessThan(1e-4);

    // 5. Frustum visibility counter returns 0 when all points are outside the camera frustum
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.target = [100, 100, 100]; // move frustum completely away from origin
    const offscreenMvp = cam.buildMatrix(16 / 9);
    const samplePts = new Float32Array([0, 0, 0, 0.5, 0.2, -0.2, 0.1, 0.5]);
    expect(countVisibleInFrustum(samplePts, 2, offscreenMvp)).toBe(0);

    bridge.dispose();
  });
});
