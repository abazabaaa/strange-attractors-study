// High-DPI zoomable 2D Poincare Cross-Section / Return Map panel with
// synchronized 3D->2D piercing sparks, pointer-anchored zoom, and non-clipping header.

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
  private zoom = 1.0;
  private panU = 0;
  private panV = 0;
  private dragging = false;
  private hovering = false;
  private lastX = 0;
  private lastY = 0;
  private lastBounds: [number, number, number, number] = [-1, 1, -1, 1];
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

  resetView(): void {
    this.zoom = 1.0;
    this.panU = 0;
    this.panV = 0;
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
    this.canvas.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      const dx = e.clientX - this.lastX;
      const dy = e.clientY - this.lastY;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
      const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
      const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
      const spanU = (this.lastBounds[1] - this.lastBounds[0]) / this.zoom;
      const spanV = (this.lastBounds[3] - this.lastBounds[2]) / this.zoom;
      this.panU -= (dx / plotW) * spanU;
      this.panV += (dy / plotH) * spanV;
      this.onViewChange?.();
    });
    this.canvas.addEventListener("pointerup", () => {
      this.dragging = false;
    });
    this.canvas.addEventListener(
      "wheel",
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
        const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
        const fx = Math.max(0, Math.min(1, (e.clientX - rect.left - PAD_L) / plotW)) - 0.5;
        const fy = 0.5 - Math.max(0, Math.min(1, (e.clientY - rect.top - PAD_T) / plotH));

        const baseU = this.lastBounds[1] - this.lastBounds[0];
        const baseV = this.lastBounds[3] - this.lastBounds[2];
        const uCursor = this.panU + (fx * baseU) / this.zoom;
        const vCursor = this.panV + (fy * baseV) / this.zoom;

        const factor = Math.exp(-e.deltaY * 0.0018);
        this.zoom = Math.max(0.5, Math.min(200, this.zoom * factor));
        this.panU = uCursor - (fx * baseU) / this.zoom;
        this.panV = vCursor - (fy * baseV) / this.zoom;
        this.onViewChange?.();
      },
      { passive: false }
    );
    this.canvas.addEventListener("dblclick", () => this.resetView());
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
    let effUMin = bounds[0];
    let effUMax = bounds[1];
    let effVMin = bounds[2];
    let effVMax = bounds[3];
    const count = Math.floor(points.length / 3);
    for (let i = 0; i < count; i++) {
      const u = points[i * 3];
      const v = points[i * 3 + 1];
      if (u < effUMin) effUMin = u;
      if (u > effUMax) effUMax = u;
      if (v < effVMin) effVMin = v;
      if (v > effVMax) effVMax = v;
    }
    if (effUMin < bounds[0] || effUMax > bounds[1] || effVMin < bounds[2] || effVMax > bounds[3]) {
      const padU = (effUMax - effUMin) * 0.08 + 0.05;
      const padV = (effVMax - effVMin) * 0.08 + 0.05;
      effUMin -= padU;
      effUMax += padU;
      effVMin -= padV;
      effVMax += padV;
    }
    const effBounds: [number, number, number, number] = [effUMin, effUMax, effVMin, effVMax];
    this.lastBounds = effBounds;

    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    ctx.fillStyle = "#090e1a";
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);

    const midU = (effBounds[0] + effBounds[1]) * 0.5 + this.panU;
    const midV = (effBounds[2] + effBounds[3]) * 0.5 + this.panV;
    const halfU = ((effBounds[1] - effBounds[0]) * 0.5) / this.zoom;
    const halfV = ((effBounds[3] - effBounds[2]) * 0.5) / this.zoom;
    const uMin = midU - halfU;
    const uMax = midU + halfU;
    const vMin = midV - halfV;
    const vMax = midV + halfV;

    ctx.strokeStyle = this.hovering ? "rgba(56, 232, 255, 0.35)" : "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_L, PAD_T, plotW, plotH);

    const uSpan = Math.max(uMax - uMin, 1e-9);
    const vSpan = Math.max(vMax - vMin, 1e-9);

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

    // Synchronized golden ripple spark matching the 3D Poincare plane piercing!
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

    // Compact non-clipping header
    const meta = ATTRACTORS[kind];
    const ptsLabel = count >= 1000 ? `${(count / 1000).toFixed(1)}k` : `${count}`;
    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(`Poincaré Σ · ${ptsLabel} pts`, PAD_L, 14);

    // Right-aligned zoom / scroll affordance badge
    const rightBadge = this.zoom > 1.05 ? `${this.zoom.toFixed(1)}×` : this.hovering ? "⊕ Scroll" : "";
    if (rightBadge) {
      const rw = ctx.measureText(rightBadge).width;
      ctx.fillStyle = "#38e8ff";
      ctx.fillText(rightBadge, PAD_L + plotW - rw, 14);
    }

    ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
    ctx.fillText(meta.poincareAxes[0], PAD_L + plotW * 0.5 - 4, this.cssH - 5);
    ctx.fillText(meta.poincareAxes[1], 8, PAD_T + plotH * 0.5 + 3);
  }
}
