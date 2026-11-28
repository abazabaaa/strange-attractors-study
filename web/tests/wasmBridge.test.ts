import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { StudyCamera } from "../src/camera";
import { StudyWasmBridge } from "../src/wasmBridge";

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
    // C+ is index 1 (offset 4), C- is index 2 (offset 8); both have z = rho - 1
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

    // Rossler view_bounds = ([0,0,8], 14), crossing has (u=-y, v=z)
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

  it("preserves sub-pixel f64 precision and culls offscreen points in Henon 50,000x deep zoom", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 2); // Henon
    bridge.stepBatch(2000, 1);
    const initial = bridge.getPointBatch();
    expect(initial.length).toBeGreaterThan(100);

    // Pick a real off-origin Henon point near x ~ 0.6..0.8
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

    const cam = new StudyCamera();
    cam.reset("2d");
    cam.center2d = [cx, cy];
    cam.zoom2d = 50000;
    const aspect = 16 / 9;
    const halfW = aspect / cam.zoom2d;
    const halfH = 1.0 / cam.zoom2d;

    bridge.setView2d(cx, cy, halfW, halfH);
    bridge.stepBatch(60000, 1);
    const zoomed = bridge.getPointBatch();

    // Every emitted point MUST be inside the padded 2D viewport (offscreen points culled)
    for (let i = 0; i < zoomed.length; i += 4) {
      expect(Math.abs(zoomed[i])).toBeLessThanOrEqual(halfW * 1.09);
      expect(Math.abs(zoomed[i + 1])).toBeLessThanOrEqual(halfH * 1.09);
    }
    // Verify we don't emit all 60,000 offscreen points into the GPU buffer
    expect(zoomed.length / 4).toBeLessThan(10000);
    bridge.dispose();
  });

  it("computes accurate Lorenz Lyapunov telemetry and incremental bifurcation without view detachment", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0);
    bridge.stepBatch(8000, 4);
    const tel = bridge.getTelemetry();
    expect(tel.lambda1).toBeGreaterThan(0.5);
    expect(tel.kaplanYorkeDim).toBeGreaterThan(2.0);
    expect(tel.kaplanYorkeDim).toBeLessThan(2.15);

    bridge.beginBifurcation(24, 12);
    let rem = 24;
    while (rem > 0) {
      rem = bridge.stepBifurcation(8);
    }
    const bif = bridge.getBifurcation();
    expect(bif.lyapunov.length).toBe(48);
    expect(bif.points.length).toBeGreaterThan(24);
    bridge.dispose();
  });
});
