// Pure study metadata, parameter specifications, Study Lens presets,
// and coordinate-mapping helpers shared across UI panels and unit tests.

import { AttractorKind } from "./wasmBridge";

export type StudyLensId =
  | "invariant"
  | "divergence"
  | "poincare"
  | "bifurcation"
  | "takens";

export interface ParamSpec {
  key: "p1" | "p2" | "p3";
  symbol: string;
  label: string;
  min: number;
  max: number;
  step: number;
  defaultValue: number;
  swept?: boolean;
}

export interface AttractorMeta {
  kind: AttractorKind;
  name: string;
  year: number;
  equations: string[];
  params: ParamSpec[];
  sweptIndex: 0 | 1 | 2;
  sweptSymbol: string;
  poincareTitle: string;
  poincareAxes: [string, string];
  tauRange: [number, number, number]; // [min, max, step]
  defaultTau: number;
  feigenbaumMarkers?: { param: number; label: string }[];
}

export interface StudyLens {
  id: StudyLensId;
  label: string;
  headline: string;
  body: string;
  showTwins: boolean;
  showFixedPoints: boolean;
  showPoincarePlane: boolean;
  takensMode: boolean;
}

export const CHAOS_LAMBDA_THRESHOLD = 0.015;

export const ATTRACTORS: Record<AttractorKind, AttractorMeta> = {
  0: {
    kind: 0,
    name: "Lorenz",
    year: 1963,
    equations: ["dx/dt = σ(y − x)", "dy/dt = x(ρ − z) − y", "dz/dt = xy − βz"],
    params: [
      { key: "p1", symbol: "σ", label: "Prandtl σ", min: 1, max: 25, step: 0.1, defaultValue: 10 },
      { key: "p2", symbol: "ρ", label: "Rayleigh ρ", min: 0.5, max: 45, step: 0.1, defaultValue: 28, swept: true },
      { key: "p3", symbol: "β", label: "Geometry β", min: 0.2, max: 6, step: 0.05, defaultValue: 8 / 3 },
    ],
    sweptIndex: 1,
    sweptSymbol: "ρ",
    poincareTitle: "Poincaré Σ: z = ρ − 1 (dz/dt > 0)",
    poincareAxes: ["x", "y"],
    tauRange: [0.02, 0.35, 0.005],
    defaultTau: 0.14,
  },
  1: {
    kind: 1,
    name: "Rössler",
    year: 1976,
    equations: ["dx/dt = −y − z", "dy/dt = x + ay", "dz/dt = b + z(x − c)"],
    params: [
      { key: "p1", symbol: "a", label: "Spiral a", min: 0.05, max: 0.35, step: 0.005, defaultValue: 0.2 },
      { key: "p2", symbol: "b", label: "Lift b", min: 0.05, max: 0.6, step: 0.005, defaultValue: 0.2 },
      { key: "p3", symbol: "c", label: "Fold c", min: 1.5, max: 6.2, step: 0.02, defaultValue: 5.7, swept: true },
    ],
    sweptIndex: 2,
    sweptSymbol: "c",
    poincareTitle: "Poincaré Σ: x = 0, y < 0 (dx/dt > 0)",
    poincareAxes: ["−y", "z"],
    tauRange: [0.2, 3.0, 0.05],
    defaultTau: 1.1,
    feigenbaumMarkers: [
      { param: 2.83, label: "P2" },
      { param: 3.84, label: "P4" },
      { param: 4.12, label: "P8" },
      { param: 4.23, label: "Chaos" },
    ],
  },
  2: {
    kind: 2,
    name: "Hénon",
    year: 1976,
    equations: ["xₙ₊₁ = 1 − a·xₙ² + yₙ", "yₙ₊₁ = b·xₙ"],
    params: [
      { key: "p1", symbol: "a", label: "Fold a", min: 0.2, max: 1.42, step: 0.005, defaultValue: 1.4, swept: true },
      { key: "p2", symbol: "b", label: "Dissipation b", min: 0.0, max: 0.45, step: 0.005, defaultValue: 0.3 },
    ],
    sweptIndex: 0,
    sweptSymbol: "a",
    poincareTitle: "Discrete 2D Return Map (xₙ, yₙ)",
    poincareAxes: ["xₙ", "yₙ"],
    tauRange: [1, 6, 1],
    defaultTau: 1,
  },
};

export const STUDY_LENSES: StudyLens[] = [
  {
    id: "invariant",
    label: "1. Invariant Measure",
    headline: "Order in the Aggregate",
    body: "Individual chaotic paths are unpredictable, but millions of iterations trace a stable empirical occupancy density (invariant measure on a chaotic attractor) with fractal Kaplan–Yorke dimension D_KY.",
    showTwins: false,
    showFixedPoints: true,
    showPoincarePlane: false,
    takensMode: false,
  },
  {
    id: "divergence",
    label: "2. Sensitive Dependence",
    headline: "The Butterfly Effect (λ₁ > 0)",
    body: "Cyan and coral twins start ε₀ = 10⁻⁶ apart. Their separation grows like e^(λ₁·t) until reaching the prediction horizon t_pred = ln(1/ε₀)/λ₁, after which they wander independently.",
    showTwins: true,
    showFixedPoints: true,
    showPoincarePlane: false,
    takensMode: false,
  },
  {
    id: "poincare",
    label: "3. Stretching & Folding",
    headline: "Poincaré Cross-Section & Cantor Layers",
    body: "Slicing a 3D flow with an oriented plane Σ reduces continuous motion to a lower-dimensional return map, exposing the baker's-dough stretching and fractal folding sheets. Scroll deeply on Hénon to resolve Cantor layers.",
    showTwins: false,
    showFixedPoints: true,
    showPoincarePlane: true,
    takensMode: false,
  },
  {
    id: "bifurcation",
    label: "4. Route to Chaos",
    headline: "Period-Doubling & Feigenbaum Universality (δ ≈ 4.669)",
    body: "Drag along the bottom bifurcation diagram to sweep the control parameter live. Watch Rössler cascade 1 → 2 → 4 → 8 → chaos as λ₁ rises from neutral (≈ 0 on periodic flow orbits) into positive chaos (λ₁ > 0).",
    showTwins: false,
    showFixedPoints: true,
    showPoincarePlane: true,
    takensMode: false,
  },
  {
    id: "takens",
    label: "5. Takens Reconstruction",
    headline: "3-Coordinate Delay Reconstruction from x(t)",
    body: "Plotting delayed copies (x(t), x(t−τ), x(t−2τ)) from one scalar observable produces a 3D delay reconstruction whose geometric fidelity depends on the observable and lag τ (Takens' theorem guarantees a generic embedding in dimension ≥ 2m + 1).",
    showTwins: false,
    showFixedPoints: false,
    showPoincarePlane: false,
    takensMode: true,
  },
];

export function defaultParamsFor(kind: AttractorKind): [number, number, number] {
  const m = ATTRACTORS[kind];
  return [
    m.params[0]?.defaultValue ?? 0,
    m.params[1]?.defaultValue ?? 0,
    m.params[2]?.defaultValue ?? 0,
  ];
}

export function clampParam(spec: ParamSpec, value: number): number {
  return Math.max(spec.min, Math.min(spec.max, value));
}

export function classifyRegime(
  lambda1: number,
  escaped: boolean,
  isStationary = false
): {
  label: string;
  tone: "chaos" | "periodic" | "fixed" | "escaped";
} {
  if (escaped) return { label: "Escaped", tone: "escaped" };
  if (isStationary) {
    if (Number.isFinite(lambda1) && lambda1 > CHAOS_LAMBDA_THRESHOLD) {
      return { label: "Settling / Transient", tone: "fixed" };
    }
    return { label: "Fixed Point", tone: "fixed" };
  }
  if (!Number.isFinite(lambda1)) return { label: "Superstable Cycle", tone: "periodic" };
  if (lambda1 > CHAOS_LAMBDA_THRESHOLD) return { label: "Strange Attractor", tone: "chaos" };
  return { label: "Periodic Cycle", tone: "periodic" };
}

/** Map a swept parameter value to canvas X coordinate inside [padLeft, width - padRight]. */
export function paramToCanvasX(
  param: number,
  paramMin: number,
  paramMax: number,
  width: number,
  padLeft: number,
  padRight: number
): number {
  const span = Math.max(paramMax - paramMin, 1e-9);
  const usable = Math.max(width - padLeft - padRight, 1);
  return padLeft + ((param - paramMin) / span) * usable;
}

/** Inverse mapping from canvas X coordinate back to swept parameter value (clamped). */
export function canvasXToParam(
  x: number,
  paramMin: number,
  paramMax: number,
  width: number,
  padLeft: number,
  padRight: number
): number {
  const usable = Math.max(width - padLeft - padRight, 1);
  const t = Math.max(0, Math.min(1, (x - padLeft) / usable));
  return paramMin + t * (paramMax - paramMin);
}
