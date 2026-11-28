// High-DPI 2D vector overlay aligned to the exact WebGPU MVP matrix:
// - Sensitive dependence twin trajectories A (cyan) & B (coral) — connected curves
//   for continuous flows (Lorenz/Rossler), discrete fading markers for Henon map
// - Unstable fixed points (O, C+, C- for Lorenz; F-, F+ for Rossler; H+, H- for Henon)
// - 3D Poincare section plane clipped in homogeneous coordinates using Rust-exported corners
// - Orientation axis triad derived purely from camera rotation (never clips at close zoom)

import { StudyCamera } from "./camera";
import { AttractorKind, HeroSpark } from "./wasmBridge";

export interface OverlayState {
  kind: AttractorKind;
  mvp: Float32Array;
  camera: StudyCamera;
  showTwins: boolean;
  showFixedPoints: boolean;
  showPoincarePlane: boolean;
  takensMode: boolean;
  twinA: Float32Array;
  twinB: Float32Array;
  twinCount: number;
  fixedPoints: Float32Array;
  poincarePlane: Float32Array;
  params: [number, number, number];
  heroTrail?: Float32Array;
  heroCount?: number;
  showHero?: boolean;
  heroSpark?: HeroSpark;
}

const FIXED_POINT_LABELS: Record<AttractorKind, string[]> = {
  0: ["O (saddle)", "C+ (unstable)", "C− (unstable)"],
  1: ["F− (inner)", "F+ (outer)"],
  2: ["H+ (saddle)", "H− (saddle)"],
};

export class OverlayRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private lastSparkSeq = 0;
  private sparkAge = 1;
  private sparkPos: [number, number, number] = [0, 0, 0];

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to acquire 2D overlay context");
    this.ctx = ctx;
  }

  resize(cssW: number, cssH: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cssW));
    const h = Math.max(1, Math.round(cssH));
    if (w === this.cssW && h === this.cssH && dpr === this.dpr) return;
    this.cssW = w;
    this.cssH = h;
    this.dpr = dpr;
    this.canvas.width = Math.round(w * dpr);
    this.canvas.height = Math.round(h * dpr);
  }

  render(state: OverlayState): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    const { mvp, camera, kind } = state;

    if (
      state.showPoincarePlane &&
      !state.takensMode &&
      kind !== 2 &&
      state.poincarePlane.length >= 12
    ) {
      this.drawPoincarePlane(kind, state.params, state.poincarePlane, mvp, camera);
    }

    if (state.showFixedPoints && !state.takensMode && state.fixedPoints.length >= 4) {
      this.drawFixedPoints(kind, state.fixedPoints, mvp, camera);
    }

    // Track synchronized 3D Poincare piercing spark ripple
    if (state.heroSpark && state.heroSpark.seq > 0) {
      if (state.heroSpark.seq !== this.lastSparkSeq) {
        this.lastSparkSeq = state.heroSpark.seq;
        this.sparkAge = 0;
      }
      this.sparkPos = [state.heroSpark.normX, state.heroSpark.normY, state.heroSpark.normZ];
      if (this.sparkAge < 1) {
        this.sparkAge = Math.min(1, this.sparkAge + 0.045);
        if (state.showPoincarePlane && !state.takensMode) {
          this.drawPoincareSpark(this.sparkPos, this.sparkAge, mvp, camera);
        }
      }
    }

    if (
      state.showHero &&
      !state.takensMode &&
      state.heroTrail &&
      state.heroCount &&
      state.heroCount > 1
    ) {
      if (kind === 2) {
        this.drawDiscreteTwinMarkers(state.heroTrail, state.heroCount, "#ffd56b", "#ffffff", mvp, camera);
      } else {
        this.drawTwinTrail(state.heroTrail, state.heroCount, "#7df4ff", "#ffffff", mvp, camera);
      }
    }

    if (state.showTwins && !state.takensMode && state.twinCount > 1) {
      if (kind === 2) {
        // Discrete map: draw fading iterate markers (never misleading chords across empty space)
        this.drawDiscreteTwinMarkers(state.twinA, state.twinCount, "#38e8ff", "#d4fbff", mvp, camera);
        this.drawDiscreteTwinMarkers(state.twinB, state.twinCount, "#ff5c7c", "#ffd6de", mvp, camera);
      } else {
        this.drawTwinTrail(state.twinA, state.twinCount, "#38e8ff", "#d4fbff", mvp, camera);
        this.drawTwinTrail(state.twinB, state.twinCount, "#ff5c7c", "#ffd6de", mvp, camera);
      }
    }

    this.drawAxisTriad(camera, state.takensMode, kind === 2 && !state.takensMode);
  }

  private drawPoincareSpark(
    pos: [number, number, number],
    age: number,
    mvp: Float32Array,
    camera: StudyCamera
  ): void {
    const screen = camera.projectToScreen(pos, mvp, this.cssW, this.cssH);
    if (!screen) return;
    const [sx, sy] = screen;
    const ctx = this.ctx;
    const alpha = Math.max(0, 1 - age);
    ctx.save();
    ctx.beginPath();
    ctx.arc(sx, sy, 4 + age * 22, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(255, 224, 102, ${(alpha * 0.95).toFixed(3)})`;
    ctx.lineWidth = 2.0 * alpha + 0.6;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(sx, sy, 3.2 * alpha + 1.2, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255, 250, 220, ${alpha.toFixed(3)})`;
    ctx.fill();
    ctx.restore();
  }

  private drawPoincarePlane(
    kind: AttractorKind,
    params: [number, number, number],
    plane: Float32Array,
    mvp: Float32Array,
    camera: StudyCamera
  ): void {
    const ctx = this.ctx;
    const corners: [number, number, number][] = [
      [plane[0], plane[1], plane[2]],
      [plane[3], plane[4], plane[5]],
      [plane[6], plane[7], plane[8]],
      [plane[9], plane[10], plane[11]],
    ];
    const clipped = camera.clipPolygonToScreen(corners, mvp, this.cssW, this.cssH);
    if (clipped.length < 3) return;

    const label =
      kind === 0
        ? `Poincaré Σ: z = ρ − 1 (${(params[1] - 1).toFixed(1)})`
        : "Poincaré Σ: x = 0, y < 0, dx/dt > 0";

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(clipped[0][0], clipped[0][1]);
    for (let i = 1; i < clipped.length; i++) {
      ctx.lineTo(clipped[i][0], clipped[i][1]);
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(88, 196, 255, 0.08)";
    ctx.fill();
    ctx.strokeStyle = "rgba(125, 211, 252, 0.58)";
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    // Anchor label to a visible corner inside viewport
    const anchor = clipped.reduce(
      (best, p) => (p[0] > best[0] ? p : best),
      clipped[0]
    );
    const lx = Math.max(12, Math.min(this.cssW - 220, anchor[0] + 6));
    const ly = Math.max(20, Math.min(this.cssH - 16, anchor[1] - 6));
    ctx.font = "500 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(186, 230, 253, 0.9)";
    ctx.fillText(label, lx, ly);
    ctx.restore();
  }

  private drawFixedPoints(
    kind: AttractorKind,
    fixedPoints: Float32Array,
    mvp: Float32Array,
    camera: StudyCamera
  ): void {
    const ctx = this.ctx;
    const count = Math.floor(fixedPoints.length / 4);
    const labels = FIXED_POINT_LABELS[kind];
    ctx.save();
    ctx.font = "500 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (let i = 0; i < count; i++) {
      const p: [number, number, number] = [
        fixedPoints[i * 4],
        fixedPoints[i * 4 + 1],
        fixedPoints[i * 4 + 2],
      ];
      const screen = camera.projectToScreen(p, mvp, this.cssW, this.cssH);
      if (!screen) continue;
      const [sx, sy] = screen;
      if (sx < -20 || sx > this.cssW + 20 || sy < -20 || sy > this.cssH + 20) continue;

      ctx.beginPath();
      ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 224, 130, 0.25)";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#ffd56b";
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(sx - 7, sy);
      ctx.lineTo(sx + 7, sy);
      ctx.moveTo(sx, sy - 7);
      ctx.lineTo(sx, sy + 7);
      ctx.strokeStyle = "rgba(255, 213, 107, 0.65)";
      ctx.lineWidth = 1;
      ctx.stroke();

      const lbl = labels[i] ?? `FP${i}`;
      ctx.fillStyle = "rgba(255, 232, 168, 0.92)";
      ctx.fillText(lbl, sx + 8, sy - 6);
    }
    ctx.restore();
  }

  private drawDiscreteTwinMarkers(
    trail: Float32Array,
    count: number,
    strokeColor: string,
    headColor: string,
    mvp: Float32Array,
    camera: StudyCamera
  ): void {
    const ctx = this.ctx;
    ctx.save();
    const tailLen = Math.min(count, 40);
    const start = count - tailLen;
    for (let i = start; i < count; i++) {
      const pt = camera.projectToScreen(
        [trail[i * 4], trail[i * 4 + 1], trail[i * 4 + 2]],
        mvp,
        this.cssW,
        this.cssH
      );
      if (!pt) continue;
      const t = (i - start + 1) / tailLen;
      ctx.globalAlpha = 0.14 + 0.72 * t * t;
      ctx.beginPath();
      ctx.arc(pt[0], pt[1], 1.6 + 2.0 * t, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();
    }

    const last = count - 1;
    const head = camera.projectToScreen(
      [trail[last * 4], trail[last * 4 + 1], trail[last * 4 + 2]],
      mvp,
      this.cssW,
      this.cssH
    );
    if (head) {
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(head[0], head[1], 9, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();

      ctx.globalAlpha = 1.0;
      ctx.beginPath();
      ctx.arc(head[0], head[1], 3.8, 0, Math.PI * 2);
      ctx.fillStyle = headColor;
      ctx.fill();
    }
    ctx.restore();
  }

  private drawTwinTrail(
    trail: Float32Array,
    count: number,
    strokeColor: string,
    headColor: string,
    mvp: Float32Array,
    camera: StudyCamera
  ): void {
    const ctx = this.ctx;
    ctx.save();
    const segments = 4;
    const segLen = Math.max(1, Math.floor(count / segments));
    for (let s = 0; s < segments; s++) {
      const start = s * segLen;
      const end = s === segments - 1 ? count - 1 : Math.min(count - 1, (s + 1) * segLen);
      const alpha = 0.18 + ((s + 1) / segments) * 0.78;
      ctx.beginPath();
      let started = false;
      for (let i = start; i <= end; i++) {
        const pt = camera.projectToScreen(
          [trail[i * 4], trail[i * 4 + 1], trail[i * 4 + 2]],
          mvp,
          this.cssW,
          this.cssH
        );
        if (!pt) {
          started = false;
          continue;
        }
        if (!started) {
          ctx.moveTo(pt[0], pt[1]);
          started = true;
        } else {
          ctx.lineTo(pt[0], pt[1]);
        }
      }
      ctx.strokeStyle = strokeColor;
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 1.3 + (s / segments) * 1.1;
      ctx.stroke();
    }

    const last = count - 1;
    const head = camera.projectToScreen(
      [trail[last * 4], trail[last * 4 + 1], trail[last * 4 + 2]],
      mvp,
      this.cssW,
      this.cssH
    );
    if (head) {
      ctx.globalAlpha = 0.35;
      ctx.beginPath();
      ctx.arc(head[0], head[1], 8, 0, Math.PI * 2);
      ctx.fillStyle = strokeColor;
      ctx.fill();

      ctx.globalAlpha = 1.0;
      ctx.beginPath();
      ctx.arc(head[0], head[1], 3.4, 0, Math.PI * 2);
      ctx.fillStyle = headColor;
      ctx.fill();
    }
    ctx.restore();
  }

  private drawAxisTriad(camera: StudyCamera, takensMode: boolean, is2d: boolean): void {
    const ctx = this.ctx;
    const ox = 54;
    const oy = this.cssH - 52;
    const len = 30;
    const labels = takensMode ? ["x(t)", "x(t−τ)", "x(t−2τ)"] : ["x", "y", "z"];
    const colors = ["#ff6b81", "#4be3ac", "#5ab8ff"];

    ctx.save();
    ctx.font = "600 11px ui-monospace, SFMono-Regular, Menlo, monospace";

    if (is2d) {
      const axes: [number, number, string, string][] = [
        [len, 0, "xₙ", colors[0]],
        [0, -len, "yₙ", colors[1]],
      ];
      for (const [dx, dy, lbl, col] of axes) {
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox + dx, oy + dy);
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.8;
        ctx.stroke();
        ctx.fillStyle = col;
        ctx.fillText(lbl, ox + dx + 5, oy + dy + 3);
      }
      ctx.restore();
      return;
    }

    // Pure camera rotation basis — never clips or drops axes at any zoom distance
    const { right, up } = camera.rotationBasis();
    const worldAxes: [number, number, number][] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
    for (let i = 0; i < 3; i++) {
      const a = worldAxes[i];
      const sx = a[0] * right[0] + a[1] * right[1] + a[2] * right[2];
      const sy = -(a[0] * up[0] + a[1] * up[1] + a[2] * up[2]);
      const dx = sx * len;
      const dy = sy * len;

      ctx.beginPath();
      ctx.moveTo(ox, oy);
      ctx.lineTo(ox + dx, oy + dy);
      ctx.strokeStyle = colors[i];
      ctx.lineWidth = 1.8;
      ctx.stroke();

      ctx.fillStyle = colors[i];
      ctx.fillText(labels[i], ox + dx + (dx >= 0 ? 4 : -22), oy + dy + (dy >= 0 ? 11 : -4));
    }
    ctx.restore();
  }
}
