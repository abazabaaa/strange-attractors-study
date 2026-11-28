import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ATTRACTORS,
  STUDY_LENSES,
  canvasXToParam,
  clampParam,
  classifyRegime,
  defaultParamsFor,
  paramToCanvasX,
} from "../src/studyConfig";
import { StudyWasmBridge } from "../src/wasmBridge";

const WASM_PATH = resolve(__dirname, "../public/wasm/attractor_wasm.wasm");

describe("studyConfig & interactive workbench invariants", () => {
  it("inverts bifurcation paramToCanvasX / canvasXToParam accurately across full range", () => {
    const pMin = 1.5;
    const pMax = 6.2;
    const width = 640;
    const padL = 42;
    const padR = 14;

    for (const p of [1.5, 2.83, 4.0, 5.7, 6.2]) {
      const x = paramToCanvasX(p, pMin, pMax, width, padL, padR);
      const roundTrip = canvasXToParam(x, pMin, pMax, width, padL, padR);
      expect(Math.abs(roundTrip - p)).toBeLessThan(1e-9);
    }

    expect(canvasXToParam(-50, pMin, pMax, width, padL, padR)).toBe(pMin);
    expect(canvasXToParam(width + 50, pMin, pMax, width, padL, padR)).toBe(pMax);
  });

  it("classifies dynamical regimes accurately including periodic discrete cycles vs fixed points", () => {
    expect(classifyRegime(0.905, false, false).tone).toBe("chaos");
    expect(classifyRegime(0.002, false, false).tone).toBe("periodic");
    // Henon a=0.6, b=0.3 is a 2-cycle (lambda1 = -0.602, not stationary) -> Periodic Cycle!
    expect(classifyRegime(-0.602, false, false).label).toBe("Periodic Cycle");
    expect(classifyRegime(-0.4, false, true).label).toBe("Fixed Point");
    // Settled equilibrium while finite-time lambda1 is still positive -> Settling / Transient
    expect(classifyRegime(0.28, false, true).label).toBe("Settling / Transient");
    expect(classifyRegime(-Infinity, false, false).label).toContain("Superstable");
    expect(classifyRegime(0.0, true, false).tone).toBe("escaped");
  });

  it("defines all 5 Study Lenses and matches swept slider bounds to Rust bifurcation sweeps", async () => {
    expect(STUDY_LENSES.length).toBe(5);
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0);

    for (const kind of [0, 1, 2] as const) {
      const meta = ATTRACTORS[kind];
      const defaults = defaultParamsFor(kind);
      bridge.setConfig(kind, defaults[0], defaults[1], defaults[2]);
      bridge.beginBifurcation(16, 8);
      const bif = bridge.getBifurcation();
      const sweptSpec = meta.params[meta.sweptIndex];
      expect(sweptSpec.min).toBeCloseTo(bif.paramMin, 4);
      expect(sweptSpec.max).toBeCloseTo(bif.paramMax, 4);
      meta.params.forEach((spec, i) => {
        expect(clampParam(spec, defaults[i])).toBeCloseTo(defaults[i], 8);
      });
    }
    bridge.dispose();
  });

  it("verifies non-zero Takens reconstruction, infinite t_pred on periodic Rossler, and Henon 2-cycle regime", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 1); // Rossler

    // Periodic Rossler c = 2.5 -> infinite prediction horizon (tPredHorizon < 0) and periodic regime
    bridge.setConfig(1, 0.2, 0.2, 2.5);
    bridge.stepBatch(4000, 2);
    const periodicTel = bridge.getTelemetry();
    expect(periodicTel.tPredHorizon).toBeLessThan(0);
    expect(classifyRegime(periodicTel.lambda1, periodicTel.escaped, periodicTel.isStationary).tone).toBe("periodic");

    // Chaotic Rossler c = 5.7 -> non-zero Takens coordinates that rebuild immediately on tau change
    bridge.setConfig(1, 0.2, 0.2, 5.7);
    bridge.setTakensTau(1.1);
    bridge.stepBatch(8000, 4);
    const chaoticTel = bridge.getTelemetry();
    expect(classifyRegime(chaoticTel.lambda1, chaoticTel.escaped, chaoticTel.isStationary).tone).toBe("chaos");

    // Rebuilding Takens with new tau without stepping still yields non-zero coordinates (for paused tau scrub)
    bridge.setTakensTau(0.8);
    const takensPts = bridge.getTakensPoints();
    expect(takensPts.length).toBeGreaterThan(400);
    let maxAbs = 0;
    for (let i = 0; i < takensPts.length; i += 4) {
      maxAbs = Math.max(maxAbs, Math.abs(takensPts[i]), Math.abs(takensPts[i + 1]), Math.abs(takensPts[i + 2]));
    }
    expect(maxAbs).toBeGreaterThan(0.15);

    // Henon a = 0.6, b = 0.3 -> Period-2 cycle (NOT stationary, NOT Fixed Point)
    bridge.setConfig(2, 0.6, 0.3, 0);
    bridge.stepBatch(2000, 0);
    const hTel = bridge.getTelemetry();
    expect(hTel.isStationary).toBe(false);
    expect(classifyRegime(hTel.lambda1, hTel.escaped, hTel.isStationary).label).toBe("Periodic Cycle");
    bridge.dispose();
  });
});
