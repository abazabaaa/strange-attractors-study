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
  it("choreographs Level I (single path -> cloud), Level IV (1->2->4->chaos), Level V (tau unfold), and yields on cancel", () => {
    const ch = new StoryChoreographer();

    // Level I starts at densityGain = 0 (pure single comet), then ramps to 1
    ch.start("shape", 0);
    const f0 = advance(ch, 0.5);
    expect(f0.active).toBe(true);
    expect(f0.densityGain).toBe(0);
    const fMid = advance(ch, 3.5);
    expect(fMid.densityGain).toBeGreaterThan(0.5);

    // Cancel immediately hands control back to the user
    ch.cancel();
    expect(ch.isActive()).toBe(false);
    expect(ch.tick(0.05).active).toBe(false);

    // Level IV sweeps Rossler across Period 1 -> Period 2 -> Period 4 -> Chaos (5.7)
    ch.start("cascade", 1, [1.5, 6.2]);
    const c1 = advance(ch, 0.8).sweptParam!;
    const c2 = advance(ch, 2.4).sweptParam!; // t = 3.2 -> Period 2 (~3.5)
    const c4 = advance(ch, 2.4).sweptParam!; // t = 5.6 -> Period 4 (~4.02)
    const cChaos = advance(ch, 3.6).sweptParam!; // t = 9.2 -> Chaos (~5.7)
    expect(c1).toBeCloseTo(2.4, 1);
    expect(c2).toBeCloseTo(3.5, 1);
    expect(c4).toBeCloseTo(4.02, 1);
    expect(cChaos).toBeGreaterThan(5.4);

    // Level V unfolds tau monotonically from collapsed (~0.01) to optimal (~0.14)
    ch.start("shadow", 0);
    const tauStart = advance(ch, 0.5).takensTau!;
    const tauEnd = advance(ch, 6.0).takensTau!;
    expect(tauStart).toBeLessThan(0.02);
    expect(tauEnd).toBeGreaterThan(0.12);

    // Henon dive locks onto exact saddle H+ and zooms exponentially past 250x
    ch.start("henon_dive", 2);
    const hEnd = advance(ch, 5.8);
    expect(hEnd.center2d![0]).toBeCloseTo(HENON_CANTOR_TARGET[0], 6);
    expect(hEnd.center2d![1]).toBeCloseTo(HENON_CANTOR_TARGET[1], 6);
    expect(hEnd.zoom2d!).toBeGreaterThan(250);
  });

  it("unlocks Level II (Split & Tame), Level IV (Period-2, Period-4 & Period-3 Window inside Chaos), and Level V stars using real WASM", async () => {
    const bytes = readFileSync(WASM_PATH);
    const bridge = await StudyWasmBridge.fromBytes(bytes, 0);
    const game = new MasteryGameState();
    expect(game.maxStars()).toBe(15);

    // Level II: Shrink eps0 to 1e-9 on Lorenz -> pushes t_pred >= 20 -> unlocks split-precision
    bridge.resetTwin(1e-9);
    bridge.stepBatch(4000, 4);
    let tel = bridge.getTelemetry();
    const uPrec = game.evaluate({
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
      userOrbitRadians: 0,
      userZoomedHenon: false,
      userAdjustedTau: false,
      visitedKinds: new Set([0]),
    });
    expect(uPrec).toContain("split-precision");

    // Level II Master: Lower Lorenz rho to 18 -> lambda1 <= 0 -> unlocks split-tame
    bridge.setConfig(0, 10, 18, 8 / 3);
    for (let i = 0; i < 12; i++) bridge.stepBatch(4000, 4);
    tel = bridge.getTelemetry();
    const uTame = game.evaluate({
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
      userOrbitRadians: 0,
      userZoomedHenon: false,
      userAdjustedTau: false,
      visitedKinds: new Set([0]),
    });
    expect(uTame).toContain("split-tame");

    // Level IV: Rossler Period-2 (c=3.5), Period-4 (c=4.0), and Master Period-3 Window inside Chaos (c=5.29)!
    const rosslerGoals: [number, string][] = [
      [3.5, "cascade-p2"],
      [4.0, "cascade-p4"],
      [5.29, "cascade-window"],
    ];
    for (const [c, goalId] of rosslerGoals) {
      bridge.setConfig(1, 0.2, 0.2, c);
      for (let i = 0; i < 6; i++) bridge.stepBatch(32000, 4);
      tel = bridge.getTelemetry();
      const u = game.evaluate({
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
        userOrbitRadians: 0,
        userZoomedHenon: false,
        userAdjustedTau: false,
        visitedKinds: new Set([0, 1]),
      });
      expect(u).toContain(goalId);
    }

    // Level V: Unfold Lorenz Takens from tau=0.01 -> 0.14 -> unlocks shadow-unfold
    bridge.setConfig(0, 10, 28, 8 / 3);
    bridge.setTakensTau(0.14);
    bridge.stepBatch(12000, 4);
    tel = bridge.getTelemetry();
    const uTakens = game.evaluate({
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
      userOrbitRadians: 0,
      userZoomedHenon: false,
      userAdjustedTau: true,
      visitedKinds: new Set([0, 1]),
    });
    expect(uTakens).toContain("shadow-unfold");

    // Verify every level has a well-defined defaultKind matching its concept (Level IV = Rossler!)
    const cascade = LEVELS.find((l) => l.id === "cascade")!;
    expect(cascade.defaultKind).toBe(1);
    bridge.dispose();
  });
});
