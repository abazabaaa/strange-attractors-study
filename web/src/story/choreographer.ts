// Pure, deterministic 60 FPS cinematic choreographer for all 5 Story Levels +
// Hénon Cantor fractal dive. Yields control immediately on any user interaction.

import { HENON_CANTOR_TARGET, LevelId } from "./levels";
import { AttractorKind } from "../wasmBridge";

export type DemoKind = LevelId | "henon_dive" | "bifurc_sweep";

export interface ChoreoFrame {
  active: boolean;
  demo: DemoKind | null;
  progress: number; // 0..1
  caption: string;
  /** Optional smooth 3D camera overrides */
  yaw?: number;
  pitch?: number;
  distance?: number;
  /** Optional smooth 2D deep-fractal camera overrides */
  center2d?: [number, number];
  zoom2d?: number;
  /** Optional swept parameter value (e.g. Rossler c) */
  sweptParam?: number;
  /** Optional Takens delay tau */
  takensTau?: number;
  /** Density generation multiplier in [0, 1] (0 = pure hero comet, 1 = full HDR cloud) */
  densityGain: number;
  /** Twin stepping speed multiplier during split demo */
  twinSpeed: number;
  /** Suggested visual affordance highlight */
  highlightAffordance?: "orbit" | "split_btn" | "cantor_reticle" | "bifurc_handle" | "tau_slider";
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

function easeInOutCubic(t: number): number {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * clamp01(t);
}

const DEMO_DURATIONS: Record<DemoKind, number> = {
  shape: 7.5,
  split: 7.5,
  slice: 5.5,
  cascade: 9.8,
  shadow: 7.5,
  lab: 0,
  henon_dive: 6.2,
  bifurc_sweep: 8.5,
};

export class StoryChoreographer {
  private demo: DemoKind | null = null;
  private elapsed = 0;
  private kind: AttractorKind = 0;
  private sweepRange: [number, number] = [1.5, 6.2];

  start(demo: DemoKind, kind: AttractorKind, sweepRange: [number, number] = [1.5, 6.2]): void {
    if (DEMO_DURATIONS[demo] <= 0) {
      this.demo = null;
      this.elapsed = 0;
      return;
    }
    this.demo = demo;
    this.elapsed = 0;
    this.kind = kind;
    this.sweepRange = sweepRange;
  }

  cancel(): void {
    this.demo = null;
  }

  isActive(): boolean {
    return this.demo !== null;
  }

  currentDemo(): DemoKind | null {
    return this.demo;
  }

  tick(dtSeconds: number): ChoreoFrame {
    const safeDt = Math.max(0, Math.min(0.1, dtSeconds));
    if (!this.demo) {
      return {
        active: false,
        demo: null,
        progress: 1,
        caption: "",
        densityGain: 1,
        twinSpeed: 1,
      };
    }

    const demo = this.demo;
    const duration = DEMO_DURATIONS[demo];
    this.elapsed += safeDt;
    const t = this.elapsed;
    const progress = clamp01(t / duration);

    let frame: ChoreoFrame;
    switch (demo) {
      case "shape":
        frame = this.evalShape(t, progress);
        break;
      case "split":
        frame = this.evalSplit(t, progress);
        break;
      case "slice":
        frame = this.evalSlice(t, progress);
        break;
      case "cascade":
        frame = this.evalCascade(t, progress);
        break;
      case "shadow":
        frame = this.evalShadow(t, progress);
        break;
      case "henon_dive":
        frame = this.evalHenonDive(t, progress);
        break;
      case "bifurc_sweep":
        frame = this.evalBifurcSweep(t, progress);
        break;
      default:
        frame = { active: false, demo: null, progress: 1, caption: "", densityGain: 1, twinSpeed: 1 };
    }

    if (t >= duration) {
      this.demo = null;
      frame.active = false;
      frame.progress = 1;
    }
    return frame;
  }

  private evalShape(t: number, progress: number): ChoreoFrame {
    // Beat 1 (0..2.4s): single glowing comet tracing Lorenz in the dark
    // Beat 2 (2.4..5.6s): millions of points crystallize into the HDR butterfly
    // Beat 3 (5.6..7.5s): tilt edge-on revealing 2.06D thin wings + orbit cue
    const yaw = lerp(0.18, 1.38, easeInOutCubic(progress));
    const pitch =
      t < 5.0
        ? lerp(0.42, 0.32, easeInOutCubic(t / 5.0))
        : lerp(0.32, 0.14, easeInOutCubic((t - 5.0) / 2.5));
    const distance = lerp(3.05, 2.65, easeInOutCubic(progress));

    let densityGain = 0;
    let caption = "One deterministic path — never repeating";
    let highlightAffordance: ChoreoFrame["highlightAffordance"];
    if (t >= 2.2 && t < 5.2) {
      densityGain = easeInOutCubic((t - 2.2) / 1.8);
      caption = "Millions of iterations reveal one invariant shape";
    } else if (t >= 5.2) {
      densityGain = 1;
      caption = "Drag to orbit · fractal wings (D_KY = 2.06)";
      highlightAffordance = "orbit";
    }
    return {
      active: true,
      demo: "shape",
      progress,
      caption,
      yaw,
      pitch,
      distance,
      densityGain,
      twinSpeed: 1,
      highlightAffordance,
    };
  }

  private evalSplit(t: number, progress: number): ChoreoFrame {
    const yaw = lerp(0.55, 0.92, easeInOutCubic(progress));
    const pitch = lerp(0.36, 0.28, easeInOutCubic(progress));
    const distance = lerp(2.75, 2.55, easeInOutCubic(progress));
    const caption =
      t < 3.4
        ? "Cyan & Coral start 0.000001 apart — indistinguishable..."
        : t < 5.8
          ? "Exponential growth e^(λ₁·t) nears the horizon t_pred..."
          : "Past t_pred — chaos tears them onto opposite wings";
    return {
      active: true,
      demo: "split",
      progress,
      caption,
      yaw,
      pitch,
      distance,
      densityGain: 1,
      twinSpeed: 2.2, // fast enough to cross t_pred = 15.2 inside the 7.5s demo!
      highlightAffordance: t > 5.8 ? "split_btn" : undefined,
    };
  }

  private evalSlice(t: number, progress: number): ChoreoFrame {
    const yaw = lerp(0.52, 1.18, easeInOutCubic(progress));
    const pitch = lerp(0.52, 0.24, easeInOutCubic(progress));
    const distance = lerp(2.85, 2.45, easeInOutCubic(progress));
    const caption =
      t < 2.8
        ? "Watch each piercing spark stamp the 2D Poincaré slice"
        : "Switch to Hénon & click the ◎ reticle to dive into Cantor sheets";
    return {
      active: true,
      demo: "slice",
      progress,
      caption,
      yaw,
      pitch,
      distance,
      densityGain: 1,
      twinSpeed: 1.5,
      highlightAffordance: t > 2.8 ? "cantor_reticle" : undefined,
    };
  }

  private evalCascade(t: number, progress: number): ChoreoFrame {
    // Rössler period-doubling cascade choreography:
    // 0..2.0s: c = 2.4 (Period 1)
    // 2.0..4.3s: smooth glide to c = 3.5 (Period 2)
    // 4.3..6.6s: smooth glide to c = 4.02 (Period 4)
    // 6.6..9.8s: smooth glide through 4.23 -> 5.70 (Chaos!)
    let c = 2.4;
    let caption = "Period 1 · One repeating loop";
    if (t < 1.6) {
      c = 2.4;
      caption = "Period 1 · One repeating loop";
    } else if (t < 2.6) {
      c = lerp(2.4, 3.5, easeInOutCubic((t - 1.6) / 1.0));
      caption = "Turning up c — the orbit splits in two...";
    } else if (t < 4.1) {
      c = 3.5;
      caption = "Period 2 · Double braided loop";
    } else if (t < 5.0) {
      c = lerp(3.5, 4.02, easeInOutCubic((t - 4.1) / 0.9));
      caption = "Doubling faster (Feigenbaum ratio δ ≈ 4.67)...";
    } else if (t < 6.4) {
      c = 4.02;
      caption = "Period 4 · Four strands";
    } else if (t < 8.4) {
      c = lerp(4.02, 5.7, easeInOutCubic((t - 6.4) / 2.0));
      caption = "λ₁ crosses zero → deterministic chaos";
    } else {
      c = 5.7;
      caption = "Drag ◆ on the track to hunt hidden periodic islands!";
    }

    return {
      active: true,
      demo: "cascade",
      progress,
      caption,
      yaw: lerp(0.58, 0.98, easeInOutCubic(progress)),
      pitch: 0.42,
      distance: 2.65,
      sweptParam: c,
      densityGain: 1,
      twinSpeed: 1,
      highlightAffordance: t > 7.5 ? "bifurc_handle" : undefined,
    };
  }

  private evalShadow(t: number, progress: number): ChoreoFrame {
    // Smoothly unfold Takens reconstruction from 1D collapsed line (tau=0.01) -> 3D butterfly (tau=0.14)
    const minTau = this.kind === 1 ? 0.06 : this.kind === 2 ? 1.0 : 0.01;
    const optTau = this.kind === 1 ? 1.35 : this.kind === 2 ? 1.0 : 0.14;
    let tau = minTau;
    let caption = "Only one scalar x(t) — collapsed onto a 1D line";
    if (t >= 1.6 && t < 5.6) {
      tau = lerp(minTau, optTau, easeInOutCubic((t - 1.6) / 4.0));
      caption = "Delaying by τ unfolds the hidden 3D geometry...";
    } else if (t >= 5.6) {
      tau = optTau;
      caption = "Drag τ to tune clarity — try Rössler or Hénon too";
    }
    return {
      active: true,
      demo: "shadow",
      progress,
      caption,
      yaw: lerp(0.35, 1.35, easeInOutCubic(progress)),
      pitch: lerp(0.28, 0.44, easeInOutCubic(progress)),
      distance: 2.75,
      takensTau: tau,
      densityGain: 1,
      twinSpeed: 1,
      highlightAffordance: t > 5.4 ? "tau_slider" : undefined,
    };
  }

  private evalHenonDive(t: number, progress: number): ChoreoFrame {
    // Lock onto exact Hénon saddle H+ in f64 (zero-flicker GPU ring!) and zoom exponentially 1.05x -> 500x!
    const zLog = lerp(Math.log(1.05), Math.log(500), easeInOutCubic(progress));
    const zoom2d = Math.exp(zLog);
    const caption =
      t < 2.2
        ? "Diving into Hénon's fold — one curve splits into two..."
        : t < 4.6
          ? `${Math.round(zoom2d)}× zoom — Cantor layers inside layers...`
          : `${Math.round(zoom2d)}× · Scroll deeper to inspect 3rd-generation dust`;
    return {
      active: true,
      demo: "henon_dive",
      progress,
      caption,
      center2d: [HENON_CANTOR_TARGET[0], HENON_CANTOR_TARGET[1]],
      zoom2d,
      densityGain: 1,
      twinSpeed: 1,
    };
  }

  private evalBifurcSweep(t: number, progress: number): ChoreoFrame {
    const [pMin, pMax] = this.sweepRange;
    const p = lerp(pMin, pMax, easeInOutCubic(progress));
    return {
      active: true,
      demo: "bifurc_sweep",
      progress,
      caption: `Sweeping control parameter (${p.toFixed(2)}) — drag ◆ anytime to take over`,
      sweptParam: p,
      densityGain: 1,
      twinSpeed: 1,
      highlightAffordance: t > 7.0 ? "bifurc_handle" : undefined,
    };
  }
}
