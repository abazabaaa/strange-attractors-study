// Pure, testable Mastery Game state engine (15 stars across 5 levels).
// All goals unlock exclusively from real mathematical telemetry and verified
// user actions — never fake timers or mocked states.

import { CHAOS_LAMBDA_THRESHOLD } from "../studyConfig";
import { AttractorKind, TelemetrySnapshot } from "../wasmBridge";
import { LEVELS, LevelId } from "./levels";

export interface GameObservation {
  levelId: LevelId;
  kind: AttractorKind;
  params: [number, number, number];
  takensMode: boolean;
  takensTau: number;
  zoom2d: number;
  pitch: number;
  visiblePoints: number;
  telemetry: TelemetrySnapshot;
  sparkCount: number;
  userOrbitRadians: number;
  userZoomedHenon: boolean;
  userAdjustedTau: boolean;
  visitedKinds: ReadonlySet<AttractorKind>;
}

export class MasteryGameState {
  private readonly unlocked = new Set<string>();
  public lastUnlockedLabel: string | null = null;

  isUnlocked(goalId: string): boolean {
    return this.unlocked.has(goalId);
  }

  totalStars(): number {
    return this.unlocked.size;
  }

  maxStars(): number {
    return LEVELS.reduce((acc, l) => acc + l.goals.length, 0);
  }

  levelStars(levelId: LevelId): { earned: number; total: number } {
    const def = LEVELS.find((l) => l.id === levelId);
    if (!def) return { earned: 0, total: 0 };
    let earned = 0;
    for (const g of def.goals) {
      if (this.unlocked.has(g.id)) earned++;
    }
    return { earned, total: def.goals.length };
  }

  /** Evaluate all 15 real-telemetry mastery goals; returns IDs newly unlocked this tick. */
  evaluate(obs: GameObservation): string[] {
    const newlyUnlocked: string[] = [];
    const unlock = (id: string, label: string) => {
      if (!this.unlocked.has(id)) {
        this.unlocked.add(id);
        this.lastUnlockedLabel = label;
        newlyUnlocked.push(id);
      }
    };

    const { telemetry: tel, kind, params } = obs;

    // --- Level I · Shape ---
    if (obs.userOrbitRadians >= 0.45) {
      unlock("shape-orbit", "★ Orbit 3D");
    }
    if (obs.visitedKinds.size >= 3) {
      unlock("shape-worlds", "★★ 3 Attractors");
    }
    if (
      kind === 0 &&
      !obs.takensMode &&
      Math.abs(obs.pitch) <= 0.22 &&
      obs.visiblePoints >= 80_000 &&
      tel.kaplanYorkeDim >= 2.0 &&
      tel.kaplanYorkeDim <= 2.12
    ) {
      unlock("shape-sheet", "★★★ Edge-On 2.06D");
    }

    // --- Level II · Split ---
    if (
      tel.tPredHorizon > 0 &&
      tel.twinElapsedT >= tel.tPredHorizon &&
      tel.twinSeparation >= 1.5
    ) {
      unlock("split-horizon", "★ Cross t_pred");
    }
    if (
      kind === 0 &&
      tel.lambda1 > CHAOS_LAMBDA_THRESHOLD &&
      tel.eps0 <= 1.05e-8 &&
      tel.tPredHorizon >= 20.0
    ) {
      unlock("split-precision", "★★ Buy Time (t ≥ 20)");
    }
    if (
      kind === 0 &&
      params[1] < 25.0 &&
      !tel.escaped &&
      Number.isFinite(tel.lambda1) &&
      tel.lambda1 <= CHAOS_LAMBDA_THRESHOLD &&
      tel.lyapTime >= 20.0
    ) {
      unlock("split-tame", "★★★ Tame the Butterfly");
    }

    // --- Level III · Slice ---
    if (obs.sparkCount >= 15) {
      unlock("slice-sparks", "★ 15 Piercings");
    }
    if (kind === 2 && !obs.takensMode && obs.zoom2d >= 15) {
      unlock("slice-dive", "★★ Cantor Dive");
    }
    if (kind === 2 && !obs.takensMode && obs.zoom2d >= 250 && obs.userZoomedHenon) {
      unlock("slice-microscope", "★★★ 250× Microscope");
    }

    // --- Level IV · Cascade ---
    if (kind === 1 && tel.detectedPeriod === 2) {
      unlock("cascade-p2", "★ Lock Period 2");
    }
    if (kind === 1 && tel.detectedPeriod === 4) {
      unlock("cascade-p4", "★★ Lock Period 4");
    }
    // Master goal: discover a real periodic window (Period >= 3) INSIDE the chaotic parameter zone!
    const inRosslerChaosZone = kind === 1 && params[2] > 4.4;
    const inHenonChaosZone = kind === 2 && params[0] > 1.08;
    if (
      (inRosslerChaosZone || inHenonChaosZone) &&
      !tel.escaped &&
      tel.detectedPeriod >= 3 &&
      tel.lambda1 <= CHAOS_LAMBDA_THRESHOLD
    ) {
      unlock("cascade-window", "★★★ Eye of the Storm");
    }

    // --- Level V · Shadow ---
    if (obs.takensMode && kind === 0 && tel.takensUnfoldScore >= 0.65 && obs.userAdjustedTau) {
      unlock("shadow-unfold", "★ Unfold Lorenz");
    }
    if (obs.takensMode && kind === 0 && tel.takensUnfoldScore >= 0.78 && obs.userAdjustedTau) {
      unlock("shadow-peak", "★★ Peak Clarity");
    }
    if (
      obs.takensMode &&
      (kind === 1 || kind === 2) &&
      tel.takensUnfoldScore >= 0.80 &&
      obs.userAdjustedTau
    ) {
      unlock("shadow-blind", "★★★ Blind Master");
    }

    return newlyUnlocked;
  }
}
