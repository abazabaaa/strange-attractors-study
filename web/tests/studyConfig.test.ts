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
    const pMax = 7.5;
    const width = 640;
    const padL = 42;
    const padR = 14;

    for (const p of [1.5, 2.83, 4.0, 5.7, 7.5]) {
      const x = paramToCanvasX(p, pMin, pMax, width, padL, padR);
      const roundTrip = canvasXToParam(x, pMin, pMax, width, padL, padR);
      expect(Math.abs(roundTrip - p)).toBeLessThan(1e-9);
    }

    // Out-of-bounds clicks clamp strictly to [pMin, pMax]
    expect(canvasXToParam(-50, pMin, pMax, width, padL, padR)).toBe(pMin);
    expect(canvasXToParam(width + 50, pMin, pMax, width, padL, padR)).toBe(pMax);
  });

  it("classifies dynamical regimes cleanly across chaotic, periodic, fixed, superstable, and escaped states", () => {
    expect(classifyRegime(0.905, false).tone).toBe("chaos");
    expect(classifyRegime(0.002, false).tone).toBe("periodic");
    expect(classifyRegime(-0.4, false).tone).toBe("fixed");
    expect(classifyRegime(-Infinity, false).label).toContain("Superstable");
    expect(classifyRegime(0.0, true).tone).toBe("escaped");
  });

  it("defines all 5 Study Lenses and valid default parameters within slider bounds", () => {
    expect(STUDY_LENSES.length).toBe(5);
    expect(STUDY_LENSES.some((l) => l.takensMode)).toBe(true);
    expect(STUDY_LENSES.some((l) => l.showTwins)).toBe(true);
    expect(STUDY_LENSES.some((l) => l.showPoincarePlane)).toBe(true);

    for (const kind of [0, 1, 2] as const) {
      const meta = ATTRACTORS[kind];
      const defaults = defaultParamsFor(kind);
      meta.params.forEach((spec, i) => {
        expect(clampParam(spec, defaults[i])).toBeCloseTo(defaults[i], 8);
      });
    }
  });

  it("supports live parameter scrubbing and Takens delay embedding reconstruction end-to-end on real WASM", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 1); // Rossler

    // Scrub c = 2.5 (Period-1 limit cycle: lambda_1 ~ 0)
    bridge.setConfig(1, 0.2, 0.2, 2.5);
    bridge.stepBatch(4000, 2);
    const periodicTel = bridge.getTelemetry();
    expect(classifyRegime(periodicTel.lambda1, periodicTel.escaped).tone).toBe("periodic");

    // Scrub c = 5.7 (Chaotic strange attractor: lambda_1 > 0.05)
    bridge.setConfig(1, 0.2, 0.2, 5.7);
    bridge.setTakensTau(1.1);
    bridge.stepBatch(8000, 4);
    const chaoticTel = bridge.getTelemetry();
    expect(classifyRegime(chaoticTel.lambda1, chaoticTel.escaped).tone).toBe("chaos");

    // Takens reconstructed manifold + 1D observable x(t) are populated
    const takensPts = bridge.getTakensPoints();
    const seriesX = bridge.getSeriesX();
    expect(takensPts.length).toBeGreaterThan(200);
    expect(seriesX.length).toBeGreaterThan(100);
    bridge.dispose();
  });
});
