import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { StudyWasmBridge } from "../src/wasmBridge";

const WASM_PATH = resolve(
  __dirname,
  "../../target/wasm32-unknown-unknown/release/attractor_wasm.wasm"
);

describe("StudyWasmBridge (real wasm32+simd128 binary)", () => {
  it("computes Lorenz Lyapunov spectrum, D_KY, Poincare crossings, and Takens embedding", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0);
    try {
      const n = bridge.stepBatch(4096, 64);
      expect(n).toBe(4096);
      expect(bridge.getPointBatch().length).toBe(4096 * 4);
      expect(bridge.getPoincarePoints().length).toBeGreaterThan(0);
      expect(bridge.getTakensPoints().length).toBeGreaterThan(0);
      expect(bridge.getSeriesX().length).toBeGreaterThan(100);
      expect(bridge.getFixedPoints().length).toBe(3 * 4); // O, C+, C-

      const tel = bridge.getTelemetry();
      expect(tel.escaped).toBe(false);
      expect(tel.phaseDim).toBe(3);
      expect(tel.lambda1).toBeGreaterThan(0.4);
      expect(tel.kaplanYorkeDim).toBeGreaterThan(2.0);
    } finally {
      bridge.dispose();
    }
  });

  it("handles Henon incremental bifurcation sweeps and fixed-param invalidation", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 2);
    try {
      bridge.beginBifurcation(32, 16);
      let rem = bridge.stepBifurcation(12);
      expect(rem).toBe(20);
      rem = bridge.stepBifurcation(32);
      expect(rem).toBe(0);
      const b = bridge.getBifurcation();
      expect(b.lyapunov.length).toBe(64);
      expect(b.points.length).toBeGreaterThan(64);

      // Change fixed param b=0.3 -> 0.0 -> cache must clear
      bridge.setConfig(2, 1.4, 0.0, 0.0);
      expect(bridge.getBifurcation().points.length).toBe(0);
    } finally {
      bridge.dispose();
    }
  });
});
