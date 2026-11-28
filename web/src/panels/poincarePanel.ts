// High-DPI zoomable 2D Poincare Cross-Section / Return Map panel with:
// - Locked world-space view center & span during manual inspection (incoming crossings
//   NEVER jump coordinates out from under the user's hand!)
// - Shared SurfaceGestureController (pointer ID ownership, cancel/blur/buttons===0 safety,
//   multi-touch pinch/pan, normalized wheel deltas)
// - Synchronized 3D->2D golden piercing sparks & explicit Fit recovery.

import { SurfaceGestureController } from "../gestureController";
import { ATTRACTORS } from "../studyConfig";
import { AttractorKind, HeroSpark } from "../wasmBridge";

const PAD_L = 34;
const PAD_R = 12;
const PAD_T = 22;
const PAD_B = 20;

export class PoincarePanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  // Stable world-space viewport (locked once initialized so incoming points never shift the view!)
  private viewCenterU = 0;
  private viewCenterV = 0;
  private viewSpanU = 2;
  private viewSpanV = 2;
  private baseSpanU = 2;
  private viewInitialized = false;
  private userManipulated = false;

  private hovering = false;
  private lastSparkSeq = 0;
  private sparkAge = 1;
  private onViewChange?: () => void;

  constructor(canvas: HTMLCanvasElement, onViewChange?: () => void) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to acquire 2D context for PoincarePanel");
    this.ctx = ctx;
    this.onViewChange = onViewChange;
    this.bindEvents();
  }

  /** Reset view and allow the next render to fit cleanly to nominal + current data bounds. */
  resetView(): void {
    this.viewInitialized = false;
    this.userManipulated = false;
    this.onViewChange?.();
  }

  /** Explicitly refit the view to current data + nominal bounds (Fit button / double-click). */
  fitView(): void {
    this.resetView();
  }

  private getZoomFactor(): number {
    return Math.max(0.5, this.baseSpanU / Math.max(this.viewSpanU, 1e-9));
  }

  private zoomAnchored(factor: number, clientX: number, clientY: number): void {
    if (!this.viewInitialized) return;
    const rect = this.canvas.getBoundingClientRect();
    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
    const fx = Math.max(0, Math.min(1, (clientX - rect.left - PAD_L) / plotW)) - 0.5;
    const fy = 0.5 - Math.max(0, Math.min(1, (clientY - rect.top - PAD_T) / plotH));

    const uCursor = this.viewCenterU + fx * this.viewSpanU;
    const vCursor = this.viewCenterV + fy * this.viewSpanV;

    const minSpanU = this.baseSpanU / 200;
    const maxSpanU = this.baseSpanU * 2.5;
    const nextSpanU = Math.max(minSpanU, Math.min(maxSpanU, this.viewSpanU * factor));
    const appliedFactor = nextSpanU / Math.max(this.viewSpanU, 1e-9);
    this.viewSpanU = nextSpanU;
    this.viewSpanV = this.viewSpanV * appliedFactor;

    this.viewCenterU = uCursor - fx * this.viewSpanU;
    this.viewCenterV = vCursor - fy * this.viewSpanV;
    this.userManipulated = true;
    this.onViewChange?.();
  }

  private panByPixels(dx: number, dy: number): void {
    if (!this.viewInitialized || (dx === 0 && dy === 0)) return;
    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
    this.viewCenterU -= (dx / plotW) * this.viewSpanU;
    this.viewCenterV += (dy / plotH) * this.viewSpanV;
    this.userManipulated = true;
    this.onViewChange?.();
  }

  private bindEvents(): void {
    this.canvas.addEventListener("pointerenter", () => {
      this.hovering = true;
      this.onViewChange?.();
    });
    this.canvas.addEventListener("pointerleave", () => {
      this.hovering = false;
      this.onViewChange?.();
    });

    new SurfaceGestureController(this.canvas, {
      onStart: () => {
        if (this.viewInitialized) this.userManipulated = true;
      },
      onDrag: ({ dx, dy }) => this.panByPixels(dx, dy),
      onPinchPan: (cdx, cdy, scale, cx, cy) => {
        this.panByPixels(cdx, cdy);
        this.zoomAnchored(scale, cx, cy);
      },
      onWheel: ({ deltaX, deltaY, isPinch, clientX, clientY }) => {
        if (!isPinch && Math.abs(deltaX) > Math.abs(deltaY) * 1.25) {
          this.panByPixels(-deltaX, -deltaY);
          return;
        }
        const gain = isPinch ? 0.008 : 0.0018;
        this.zoomAnchored(Math.exp(deltaY * gain), clientX, clientY);
      },
      onDoubleClick: () => this.resetView(),
    });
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

  render(
    kind: AttractorKind,
    points: Float32Array,
    bounds: [number, number, number, number],
    heroSpark?: HeroSpark
  ): void {
    const count = Math.floor(points.length / 3);

    // Only auto-fit bounds when the view has NOT been manually manipulated by the user!
    if (!this.viewInitialized || (!this.userManipulated && count > 0)) {
      let effUMin = bounds[0];
      let effUMax = bounds[1];
      let effVMin = bounds[2];
      let effVMax = bounds[3];
      for (let i = 0; i < count; i++) {
        const u = points[i * 3];
        const v = points[i * 3 + 1];
        if (u < effUMin) effUMin = u;
        if (u > effUMax) effUMax = u;
        if (v < effVMin) effVMin = v;
        if (v > effVMax) effVMax = v;
      }
      if (
        effUMin < bounds[0] ||
        effUMax > bounds[1] ||
        effVMin < bounds[2] ||
        effVMax > bounds[3]
      ) {
        const padU = (effUMax - effUMin) * 0.08 + 0.05;
        const padV = (effVMax - effVMin) * 0.08 + 0.05;
        effUMin -= padU;
        effUMax += padU;
        effVMin -= padV;
        effVMax += padV;
      }
      this.viewCenterU = (effUMin + effUMax) * 0.5;
      this.viewCenterV = (effVMin + effVMax) * 0.5;
      this.viewSpanU = Math.max(effUMax - effUMin, 1e-6);
      this.viewSpanV = Math.max(effVMax - effVMin, 1e-6);
      this.baseSpanU = this.viewSpanU;
      this.viewInitialized = true;
    }

    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    ctx.fillStyle = "#090e1a";
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);

    const uMin = this.viewCenterU - this.viewSpanU * 0.5;
    const vMin = this.viewCenterV - this.viewSpanV * 0.5;
    const uSpan = Math.max(this.viewSpanU, 1e-9);
    const vSpan = Math.max(this.viewSpanV, 1e-9);

    ctx.strokeStyle = this.hovering ? "rgba(56, 232, 255, 0.35)" : "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_L, PAD_T, plotW, plotH);

    ctx.save();
    ctx.beginPath();
    ctx.rect(PAD_L, PAD_T, plotW, plotH);
    ctx.clip();

    for (let i = 0; i < count; i++) {
      const u = points[i * 3];
      const v = points[i * 3 + 1];
      const m = points[i * 3 + 2];
      const sx = PAD_L + ((u - uMin) / uSpan) * plotW;
      const sy = PAD_T + (1 - (v - vMin) / vSpan) * plotH;
      if (sx < PAD_L || sx > PAD_L + plotW || sy < PAD_T || sy > PAD_T + plotH) continue;
      const hue = kind === 0 ? 210 - m * 190 : kind === 1 ? 235 - m * 195 : 265 - m * 210;
      ctx.fillStyle = `hsla(${hue.toFixed(0)}, 92%, 68%, 0.78)`;
      ctx.fillRect(sx - 0.9, sy - 0.9, 1.9, 1.9);
    }

    if (heroSpark && heroSpark.seq > 0) {
      if (heroSpark.seq !== this.lastSparkSeq) {
        this.lastSparkSeq = heroSpark.seq;
        this.sparkAge = 0;
      }
      if (this.sparkAge < 1) {
        this.sparkAge = Math.min(1, this.sparkAge + 0.065);
        const sx = PAD_L + ((heroSpark.u - uMin) / uSpan) * plotW;
        const sy = PAD_T + (1 - (heroSpark.v - vMin) / vSpan) * plotH;
        const alpha = Math.max(0, 1 - this.sparkAge);
        ctx.beginPath();
        ctx.arc(sx, sy, 3.5 + this.sparkAge * 16, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 224, 102, ${(alpha * 0.95).toFixed(3)})`;
        ctx.lineWidth = 2.0;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sx, sy, 2.8, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(255, 252, 230, ${alpha.toFixed(3)})`;
        ctx.fill();
      }
    }
    ctx.restore();

    const meta = ATTRACTORS[kind];
    const ptsLabel = count >= 1000 ? `${(count / 1000).toFixed(1)}k` : `${count}`;
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(`Poincaré Σ · ${ptsLabel} pts`, PAD_L, 14);

    const zoomVal = this.getZoomFactor();
    const rightBadge =
      zoomVal > 1.08 ? `${zoomVal.toFixed(1)}×` : this.hovering ? "Drag · Scroll" : "";
    if (rightBadge) {
      const rw = ctx.measureText(rightBadge).width;
      ctx.fillStyle = "#38e8ff";
      ctx.fillText(rightBadge, PAD_L + plotW - rw - 40, 14);
    }

    ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
    ctx.fillText(meta.poincareAxes[0], PAD_L + plotW * 0.5 - 4, this.cssH - 5);
    ctx.fillText(meta.poincareAxes[1], 8, PAD_T + plotH * 0.5 + 3);
  }
}
