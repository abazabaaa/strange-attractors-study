// High-DPI 2D vector overlay aligned to the exact WebGPU MVP matrix:
// - Sensitive dependence twin trajectories A (cyan) & B (coral) with glowing heads
// - Unstable fixed points (O, C+, C- for Lorenz; F-, F+ for Rossler; H+, H- for Henon)
// - 3D Poincare section plane wireframe (z = rho - 1 for Lorenz; x = 0, y < 0 for Rossler)
// - Orientation axis triad (switches labels between x/y/z and x(t)/x(t-tau)/x(t-2tau))

import { StudyCamera } from "./camera";
import { AttractorKind } from "./wasmBridge";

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
  params: [number, number, number];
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

    if (state.showPoincarePlane && !state.takensMode && kind !== 2) {
      this.drawPoincarePlane(kind, state.params, mvp, camera);
    }

    if (state.showFixedPoints && !state.takensMode && state.fixedPoints.length >= 4) {
      this.drawFixedPoints(kind, state.fixedPoints, mvp, camera);
    }

    if (state.showTwins && !state.takensMode && state.twinCount > 1) {
      this.drawTwinTrail(state.twinA, state.twinCount, "#38e8ff", "#d4fbff", mvp, camera);
      this.drawTwinTrail(state.twinB, state.twinCount, "#ff5c7c", "#ffd6de", mvp, camera);
    }

    this.drawAxisTriad(camera, state.takensMode, kind === 2 && !state.takensMode);
  }

  private drawPoincarePlane(
    kind: AttractorKind,
    params: [number, number, number],
    mvp: Float32Array,
    camera: StudyCamera
  ): void {
    const ctx = this.ctx;
    let corners: [number, number, number][];
    let label: string;
    if (kind === 0) {
      // Lorenz: z = rho - 1 normalized via (z - 25) / 22
      const zNorm = (params[1] - 1.0 - 25.0) / 22.0;
      const r = 1.1;
      corners = [
        [-r, -r, zNorm],
        [r, -r, zNorm],
        [r, r, zNorm],
        [-r, r, zNorm],
      ];
      label = `Poincaré Σ: z = ρ − 1 (${(params[1] - 1).toFixed(1)})`;
    } else {
      // Rossler: x = 0, y < 0 (normalized x = 0, y in [-1.15, 0], z in [-0.35, 1.05])
      corners = [
        [0, 0, -0.35],
        [0, -1.15, -0.35],
        [0, -1.15, 1.05],
        [0, 0, 1.05],
      ];
      label = "Poincaré Σ: x = 0, y < 0, dx/dt > 0";
    }

    const pts = corners.map((c) => camera.projectToScreen(c, mvp, this.cssW, this.cssH));
    if (pts.some((p) => p === null)) return;
    const valid = pts as [number, number][];

    ctx.save();
    ctx.beginPath();
    ctx.moveTo(valid[0][0], valid[0][1]);
    for (let i = 1; i < valid.length; i++) {
      ctx.lineTo(valid[i][0], valid[i][1]);
    }
    ctx.closePath();
    ctx.fillStyle = "rgba(88, 196, 255, 0.08)";
    ctx.fill();
    ctx.strokeStyle = "rgba(125, 211, 252, 0.55)";
    ctx.lineWidth = 1.25;
    ctx.setLineDash([5, 4]);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = "500 11px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(186, 230, 253, 0.88)";
    ctx.fillText(label, valid[2][0] + 6, valid[2][1] - 6);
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
      ctx.beginPath();
      ctx.arc(sx, sy, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(255, 224, 130, 0.25)";
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "#ffd56b";
      ctx.stroke();

      // Crosshair tick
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
    // Draw trail in 4 fading segments for smooth comet-like readability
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

    // Glowing head marker at latest point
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

    // Project unit basis vectors through current rotation only
    const mvp = camera.buildMatrix(1.0);
    const origin = camera.projectToScreen([0, 0, 0], mvp, 200, 200);
    if (!origin) {
      ctx.restore();
      return;
    }
    const basis: [number, number, number][] = [
      [0.35, 0, 0],
      [0, 0.35, 0],
      [0, 0, 0.35],
    ];
    for (let i = 0; i < 3; i++) {
      const tip = camera.projectToScreen(basis[i], mvp, 200, 200);
      if (!tip) continue;
      let dx = tip[0] - origin[0];
      let dy = tip[1] - origin[1];
      const d = Math.hypot(dx, dy) || 1;
      dx = (dx / d) * len;
      dy = (dy / d) * len;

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
