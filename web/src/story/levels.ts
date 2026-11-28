// 5-level progressive visual story & mastery game definitions.
// Replaces textbook prose walls with compact whisper captions, focused per-level
// tool disclosure, and real telemetry-driven mastery goals (Easy -> Hard/Master).

import { AttractorKind } from "../wasmBridge";

export type LevelId = "shape" | "split" | "slice" | "cascade" | "shadow" | "lab";

export interface GoalDef {
  id: string;
  tier: 1 | 2 | 3; // 1 = Easy, 2 = Intermediate, 3 = Master
  label: string;
  hint: string; // concise 4-6 word diegetic nudge
}

export interface LevelDef {
  id: LevelId;
  numeral: string;
  shortTitle: string;
  defaultKind: AttractorKind;
  defaultParams?: [number, number, number];
  defaultTau?: number;
  whisper: string;
  showTwins: boolean;
  showHero: boolean;
  showFixedPoints: boolean;
  showPoincarePlane: boolean;
  takensMode: boolean;
  // Progressive panel disclosure (keeps early levels uncluttered & full-bleed)
  showBifurcation: boolean;
  showPoincarePanel: boolean;
  showInspector: boolean;
  inspectorFocus: "none" | "split" | "slice" | "cascade" | "shadow" | "all";
  goals: GoalDef[];
}

// Exact Hénon saddle fixed point H+ = (0.631354477, 0.189406343) normalized by 1.55.
// Lies strictly ON the attractor — zooming here reveals infinite nested Cantor layers!
export const HENON_CANTOR_TARGET: [number, number] = [
  0.6313544770403753 / 1.55,
  0.1894063431121126 / 1.55,
];

export const LEVELS: LevelDef[] = [
  {
    id: "shape",
    numeral: "I",
    shortTitle: "Shape",
    defaultKind: 0, // Lorenz
    whisper: "One path wanders forever — millions trace one shape",
    showTwins: false,
    showHero: true,
    showFixedPoints: true,
    showPoincarePlane: false,
    takensMode: false,
    showBifurcation: false,
    showPoincarePanel: false,
    showInspector: false,
    inspectorFocus: "none",
    goals: [
      { id: "shape-orbit", tier: 1, label: "Orbit 3D", hint: "Drag the viewport" },
      { id: "shape-worlds", tier: 2, label: "3 Attractors", hint: "Visit Lorenz, Rössler & Hénon" },
      { id: "shape-sheet", tier: 3, label: "Edge-On 2.06D", hint: "Tilt Lorenz edge-on to see its thin wings" },
    ],
  },
  {
    id: "split",
    numeral: "II",
    shortTitle: "Split",
    defaultKind: 0, // Lorenz
    whisper: "Start 10⁻⁶ apart — chaos tears them apart at t_pred",
    showTwins: true,
    showHero: false,
    showFixedPoints: true,
    showPoincarePlane: false,
    takensMode: false,
    showBifurcation: false,
    showPoincarePanel: false,
    showInspector: true,
    inspectorFocus: "split",
    goals: [
      { id: "split-horizon", tier: 1, label: "Cross t_pred", hint: "Watch Cyan & Coral separate" },
      { id: "split-precision", tier: 2, label: "Buy Time (t ≥ 20)", hint: "Shrink ε₀ to 10⁻⁸ or smaller" },
      { id: "split-tame", tier: 3, label: "Tame the Butterfly", hint: "Lower Lorenz ρ until λ₁ ≤ 0" },
    ],
  },
  {
    id: "slice",
    numeral: "III",
    shortTitle: "Slice",
    defaultKind: 1, // Rössler (clearest 3D piercing -> 2D return map!)
    whisper: "Every piercing stamps the 2D slice — zoom Hénon for Cantor layers",
    showTwins: false,
    showHero: true,
    showFixedPoints: true,
    showPoincarePlane: true,
    takensMode: false,
    showBifurcation: false,
    showPoincarePanel: true,
    showInspector: true,
    inspectorFocus: "slice",
    goals: [
      { id: "slice-sparks", tier: 1, label: "15 Piercings", hint: "Watch sparks stamp the 2D slice" },
      { id: "slice-dive", tier: 2, label: "Cantor Dive", hint: "Switch to Hénon & dive past 15×" },
      { id: "slice-microscope", tier: 3, label: "250× Microscope", hint: "Zoom manually past 250× on Hénon" },
    ],
  },
  {
    id: "cascade",
    numeral: "IV",
    shortTitle: "Cascade",
    defaultKind: 1, // Rössler — matches the 1 -> 2 -> 4 -> 8 -> chaos cascade!
    defaultParams: [0.2, 0.2, 2.4],
    whisper: "Drag ◆ along the track — watch 1 loop split into 2 → 4 → chaos",
    showTwins: false,
    showHero: true,
    showFixedPoints: true,
    showPoincarePlane: true,
    takensMode: false,
    showBifurcation: true,
    showPoincarePanel: true,
    showInspector: true,
    inspectorFocus: "cascade",
    goals: [
      { id: "cascade-p2", tier: 1, label: "Lock Period 2", hint: "Drag ◆ to Rössler c ≈ 3.5" },
      { id: "cascade-p4", tier: 2, label: "Lock Period 4", hint: "Drag ◆ to Rössler c ≈ 4.0" },
      { id: "cascade-window", tier: 3, label: "Eye of the Storm", hint: "Find a Period-3+ island inside chaos (c > 4.4)" },
    ],
  },
  {
    id: "shadow",
    numeral: "V",
    shortTitle: "Shadow",
    defaultKind: 0, // Lorenz
    defaultTau: 0.01,
    whisper: "One scalar signal x(t) — slide τ to unfold the hidden 3D shape",
    showTwins: false,
    showHero: false,
    showFixedPoints: false,
    showPoincarePlane: false,
    takensMode: true,
    showBifurcation: false,
    showPoincarePanel: false,
    showInspector: true,
    inspectorFocus: "shadow",
    goals: [
      { id: "shadow-unfold", tier: 1, label: "Unfold Lorenz", hint: "Slide τ until score ≥ 65%" },
      { id: "shadow-peak", tier: 2, label: "Peak Clarity", hint: "Tune Lorenz τ for score ≥ 78%" },
      { id: "shadow-blind", tier: 3, label: "Blind Master", hint: "Unfold Rössler or Hénon to ≥ 80%" },
    ],
  },
  {
    id: "lab",
    numeral: "∞",
    shortTitle: "Lab",
    defaultKind: 0,
    whisper: "Full Observatory — all instruments unlocked",
    showTwins: true,
    showHero: false,
    showFixedPoints: true,
    showPoincarePlane: true,
    takensMode: false,
    showBifurcation: true,
    showPoincarePanel: true,
    showInspector: true,
    inspectorFocus: "all",
    goals: [],
  },
];

export function getLevelDef(id: LevelId): LevelDef {
  return LEVELS.find((l) => l.id === id) ?? LEVELS[0];
}
