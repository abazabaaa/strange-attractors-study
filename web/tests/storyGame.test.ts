import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { StoryChoreographer } from "../src/story/choreographer";
import { MasteryGameState } from "../src/story/gameState";
import { HENON_CANTOR_TARGET, LEVELS } from "../src/story/levels";
import { StudyWasmBridge } from "../src/wasmBridge";

const WASM_PATH = resolve(__dirname, "../public/wasm/attractor_wasm.wasm");

function advance(ch: StoryChoreographer, seconds: number) {
  let last = ch.tick(0);
  const steps = Math.max(1, Math.ceil(seconds / 0.05));
  const dt = seconds / steps;
  for (let i = 0; i < steps; i++) {
    last = ch.tick(dt);
  }
  return last;
}

describe("StoryChoreographer & MasteryGameState (real WASM telemetry)", () => {
  it("choreographs Level I, Level IV, Level V, Henon dive, and reaches t_pred identically at 30 Hz and 60 Hz", async () => {
    const ch = new StoryChoreographer();

    // Level I starts at densityGain = 0 (pure single comet), then ramps to 1
    ch.start("shape", 0);
    const f0 = advance(ch, 0.5);
    expect(f0.active).toBe(true);
    expect(f0.densityGain).toBe(0);
    const fMid = advance(ch, 3.5);
    expect(fMid.densityGain).toBeGreaterThan(0.5);

    ch.cancel();
    expect(ch.isActive()).toBe(false);

    // Level II Split MUST cross t_pred inside the 7.5s demo at BOTH 30 Hz AND 60 Hz via wall-clock accumulation
    const bytes = readFileSync(WASM_PATH);
    for (const fps of [30, 60]) {
      const bridge = await StudyWasmBridge.fromBytes(bytes, 0);
      bridge.resetTwin(1e-6);
      ch.start("split", 0);
      let accum = 0;
      const dt = 1 / fps;
      for (let f = 0; f < Math.ceil(7.5 * fps); f++) {
        const cf = ch.tick(dt);
        accum += dt * 240 * cf.twinSpeed;
        const steps = Math.min(64, Math.floor(accum));
        accum -= steps;
        bridge.stepBatch(0, steps);
      }
      const tel = bridge.getTelemetry();
      expect(tel.twinElapsedT).toBeGreaterThan(tel.tPredHorizon);
      expect(tel.twinSeparation).toBeGreaterThan(1.5);
      bridge.dispose();
    }

    // Level IV sweeps Rossler across Period 1 -> Period 2 -> Period 4 -> Chaos (5.7)
    ch.start("cascade", 1, [1.5, 6.2]);
    expect(advance(ch, 0.8).sweptParam!).toBeCloseTo(2.4, 1);
    expect(advance(ch, 2.4).sweptParam!).toBeCloseTo(3.5, 1);
    expect(advance(ch, 2.4).sweptParam!).toBeCloseTo(4.02, 1);
    expect(advance(ch, 3.6).sweptParam!).toBeGreaterThan(5.4);

    // Level V unfolds tau monotonically from collapsed (~0.01) to optimal (~0.14)
    ch.start("shadow", 0);
    expect(advance(ch, 0.5).takensTau!).toBeLessThan(0.02);
    expect(advance(ch, 6.0).takensTau!).toBeGreaterThan(0.12);

    // Henon dive locks onto exact saddle H+ and zooms past 250x
    ch.start("henon_dive", 2);
    const hEnd = advance(ch, 5.8);
    expect(hEnd.center2d![0]).toBeCloseTo(HENON_CANTOR_TARGET[0], 6);
    expect(hEnd.center2d![1]).toBeCloseTo(HENON_CANTOR_TARGET[1], 6);
    expect(hEnd.zoom2d!).toBeGreaterThan(250);
  });

  it("prevents false credit during hands-off demos, stale tau switches, and uncalibrated Henon b=0 doubling — while unlocking all authentic mastery goals", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0);
    const game = new MasteryGameState();
    expect(game.maxStars()).toBe(15);

    // NEGATIVE CHECK 1: Hands-off Level I demo edge-on tilt must NOT award shape-sheet
    bridge.stepBatch(12000, 4);
    let tel = bridge.getTelemetry();
    expect(
      game.evaluate({
        levelId: "shape",
        kind: 0,
        params: [10, 28, 8 / 3],
        takensMode: false,
        takensTau: 0.14,
        zoom2d: 1,
        pitch: 0.12,
        visiblePoints: 200000,
        telemetry: tel,
        sparkCount: 0,
        demoActive: true,
        userOrbitRadians: 0,
        userZoomedHenon: false,
        userScrubbedParam: false,
        userAdjustedTauKind: null,
        visitedKinds: new Set([0]),
      })
    ).not.toContain("shape-sheet");

    // NEGATIVE CHECK 2: Uncalibrated Henon b=0, a=1.30 (ordinary Period-4 doubling) must NOT award cascade-window!
    bridge.setConfig(2, 1.30, 0.0, 0);
    for (let i = 0; i < 6; i++) bridge.stepBatch(8000, 1);
    tel = bridge.getTelemetry();
    expect(
      game.evaluate({
        levelId: "cascade",
        kind: 2,
        params: [1.30, 0.0, 0],
        takensMode: false,
        takensTau: 1.0,
        zoom2d: 1,
        pitch: 0.3,
        visiblePoints: 50000,
        telemetry: tel,
        sparkCount: 0,
        demoActive: false,
        userOrbitRadians: 0,
        userZoomedHenon: false,
        userScrubbedParam: true,
        userAdjustedTauKind: null,
        visitedKinds: new Set([0, 2]),
      })
    ).not.toContain("cascade-window");

    // NEGATIVE CHECK 3: Tuning Lorenz tau (kind=0) and switching to Rossler without touching tau must NOT award shadow-blind!
    bridge.setConfig(1, 0.2, 0.2, 5.7);
    bridge.setTakensTau(1.4);
    bridge.stepBatch(12000, 4);
    tel = bridge.getTelemetry();
    expect(
      game.evaluate({
        levelId: "shadow",
        kind: 1,
        params: [0.2, 0.2, 5.7],
        takensMode: true,
        takensTau: 1.4,
        zoom2d: 1,
        pitch: 0.3,
        visiblePoints: 16000,
        telemetry: tel,
        sparkCount: 0,
        demoActive: false,
        userOrbitRadians: 0,
        userZoomedHenon: false,
        userScrubbedParam: false,
        userAdjustedTauKind: 0, // stale Lorenz adjustment!
        visitedKinds: new Set([0, 1]),
      })
    ).not.toContain("shadow-blind");

    // NEGATIVE CHECK 4: Immediately after reset, 1D oscilloscope series advances smoothly (NOT jumping 7,500 samples!)
    bridge.setConfig(0, 10, 28, 8 / 3);
    const sBefore = new Float32Array(bridge.getSeriesX());
    bridge.stepBatch(20000, 4); // bulk batch + 4 smooth hero steps
    const sAfter = bridge.getSeriesX();
    expect(sBefore.length).toBe(320);
    expect(sAfter.length).toBe(320);
    // Element [315] of sAfter MUST match element [319] of sBefore (shifted by exactly 4 hero steps!)
    expect(Math.abs(sAfter[315] - sBefore[319])).toBeLessThan(1e-5);

    // POSITIVE CHECKS: Level II (Buy Time + Tame Butterfly), Level IV (Period-2, Period-4, Period-3 Island), Level V
    bridge.resetTwin(1e-9);
    bridge.stepBatch(4000, 4);
    tel = bridge.getTelemetry();
    expect(
      game.evaluate({
        levelId: "split",
        kind: 0,
        params: [10, 28, 8 / 3],
        takensMode: false,
        takensTau: 0.14,
        zoom2d: 1,
        pitch: 0.3,
        visiblePoints: 50000,
        telemetry: tel,
        sparkCount: 0,
        demoActive: false,
        userOrbitRadians: 0,
        userZoomedHenon: false,
        userScrubbedParam: false,
        userAdjustedTauKind: null,
        visitedKinds: new Set([0]),
      })
    ).toContain("split-precision");

    bridge.setConfig(0, 10, 18, 8 / 3);
    for (let i = 0; i < 12; i++) bridge.stepBatch(4000, 4);
    tel = bridge.getTelemetry();
    expect(
      game.evaluate({
        levelId: "split",
        kind: 0,
        params: [10, 18, 8 / 3],
        takensMode: false,
        takensTau: 0.14,
        zoom2d: 1,
        pitch: 0.3,
        visiblePoints: 50000,
        telemetry: tel,
        sparkCount: 0,
        demoActive: false,
        userOrbitRadians: 0,
        userZoomedHenon: false,
        userScrubbedParam: true,
        userAdjustedTauKind: null,
        visitedKinds: new Set([0]),
      })
    ).toContain("split-tame");

    for (const [c, goalId] of [
      [3.5, "cascade-p2"],
      [4.0, "cascade-p4"],
      [5.29, "cascade-window"],
    ] as [number, string][]) {
      bridge.setConfig(1, 0.2, 0.2, c);
      for (let i = 0; i < 6; i++) bridge.stepBatch(32000, 4);
      tel = bridge.getTelemetry();
      expect(
        game.evaluate({
          levelId: "cascade",
          kind: 1,
          params: [0.2, 0.2, c],
          takensMode: false,
          takensTau: 1.1,
          zoom2d: 1,
          pitch: 0.3,
          visiblePoints: 100000,
          telemetry: tel,
          sparkCount: 20,
          demoActive: false,
          userOrbitRadians: 0,
          userZoomedHenon: false,
          userScrubbedParam: true,
          userAdjustedTauKind: null,
          visitedKinds: new Set([0, 1]),
        })
      ).toContain(goalId);
    }

    bridge.setConfig(0, 10, 28, 8 / 3);
    bridge.setTakensTau(0.14);
    bridge.stepBatch(12000, 4);
    tel = bridge.getTelemetry();
    expect(
      game.evaluate({
        levelId: "shadow",
        kind: 0,
        params: [10, 28, 8 / 3],
        takensMode: true,
        takensTau: 0.14,
        zoom2d: 1,
        pitch: 0.3,
        visiblePoints: 16000,
        telemetry: tel,
        sparkCount: 20,
        demoActive: false,
        userOrbitRadians: 0,
        userZoomedHenon: false,
        userScrubbedParam: false,
        userAdjustedTauKind: 0,
        visitedKinds: new Set([0, 1]),
      })
    ).toContain("shadow-unfold");

    expect(LEVELS.find((l) => l.id === "cascade")!.defaultKind).toBe(1);
    bridge.dispose();
  });
});
