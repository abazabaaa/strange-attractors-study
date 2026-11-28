// Interactive high-DPI Bifurcation + Lyapunov lambda_1(param) diagram.
// Supports click/drag parameter scrubbing, Feigenbaum period-doubling markers,
// and non-blocking incremental rendering as WASM computes columns.

import { ATTRACTORS, canvasXToParam, paramToCanvasX } from "../studyConfig";
import { AttractorKind, BifurcationData } from "../wasmBridge";

const PAD_L = 42;
const PAD_R = 14;
const PAD_T = 22;
const PAD_B = 22;

export class BifurcationPanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private dragging = false;
  private lastData: BifurcationData | null = null;
  private onScrub: (param: number) => void;

  constructor(canvas: HTMLCanvasElement, onScrub: (param: number) => void) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to acquire 2D context for BifurcationPanel");
    this.ctx = ctx;
    this.onScrub = onScrub;
    this.bindEvents();
  }

  private bindEvents(): void {
    const scrubAt = (clientX: number) => {
      if (!this.lastData) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const p = canvasXToParam(
        x,
        this.lastData.paramMin,
        this.lastData.paramMax,
        this.cssW,
        PAD_L,
        PAD_R
      );
      this.onScrub(p);
    };

    this.canvas.addEventListener("pointerdown", (e) => {
      this.dragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      scrubAt(e.clientX);
    });
    this.canvas.addEventListener("pointermove", (e) => {
      if (!this.dragging) return;
      scrubAt(e.clientX);
    });
    this.canvas.addEventListener("pointerup", () => {
      this.dragging = false;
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
    data: BifurcationData,
    params: [number, number, number],
    progress: number
  ): void {
    this.lastData = data;
    const meta = ATTRACTORS[kind];
    const currentParam = params[meta.sweptIndex];
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    // Background
    ctx.fillStyle = "#0a0f1c";
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
    const bifH = Math.floor(plotH * 0.66);
    const lyapTop = PAD_T + bifH + 8;
    const lyapH = Math.max(24, plotH - bifH - 8);

    // Subtle divider between bifurcation orbit plot and lambda_1(param) strip
    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD_L, lyapTop - 4);
    ctx.lineTo(PAD_L + plotW, lyapTop - 4);
    ctx.stroke();

    const { paramMin, paramMax, valMin, valMax, points, lyapunov } = data;
    const valSpan = Math.max(valMax - valMin, 1e-6);

    // Feigenbaum markers (only valid when Rossler fixed params a, b are at classic 0.2, 0.2)
    const showFeigenbaum =
      kind === 1 &&
      meta.feigenbaumMarkers &&
      Math.abs(params[0] - 0.2) < 0.015 &&
      Math.abs(params[1] - 0.2) < 0.015;
    if (showFeigenbaum && meta.feigenbaumMarkers) {
      ctx.font = "500 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      for (const m of meta.feigenbaumMarkers) {
        const mx = paramToCanvasX(m.param, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
        ctx.strokeStyle = "rgba(255, 213, 107, 0.28)";
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(mx, PAD_T);
        ctx.lineTo(mx, PAD_T + bifH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(255, 213, 107, 0.78)";
        ctx.fillText(m.label, mx + 2, PAD_T + 10);
      }
    }

    // Bifurcation points
    ctx.fillStyle = "rgba(56, 232, 255, 0.42)";
    for (let i = 0; i < points.length; i += 2) {
      const p = points[i];
      const v = points[i + 1];
      const sx = paramToCanvasX(p, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
      const t = (v - valMin) / valSpan;
      if (t < 0 || t > 1) continue;
      const sy = PAD_T + (1 - t) * bifH;
      ctx.fillRect(sx, sy, 1.35, 1.35);
    }

    // Lyapunov lambda_1(param) strip
    const lMin = -0.6;
    const lMax = kind === 0 ? 1.4 : kind === 1 ? 0.25 : 0.6;
    const zeroY = lyapTop + (1 - (0 - lMin) / (lMax - lMin)) * lyapH;

    // Dashed zero line (chaos threshold)
    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(PAD_L, zeroY);
    ctx.lineTo(PAD_L + plotW, zeroY);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw lambda_1 curve colored by sign (coral for > 0 chaos, emerald for <= 0 periodic)
    if (lyapunov.length >= 4) {
      for (let i = 2; i < lyapunov.length; i += 2) {
        const p0 = lyapunov[i - 2];
        const l0 = lyapunov[i - 1];
        const p1 = lyapunov[i];
        const l1 = lyapunov[i + 1];
        if (!Number.isFinite(l0) || !Number.isFinite(l1)) continue;
        const x0 = paramToCanvasX(p0, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
        const x1 = paramToCanvasX(p1, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
        const y0 =
          lyapTop + (1 - Math.max(0, Math.min(1, (l0 - lMin) / (lMax - lMin)))) * lyapH;
        const y1 =
          lyapTop + (1 - Math.max(0, Math.min(1, (l1 - lMin) / (lMax - lMin)))) * lyapH;
        ctx.strokeStyle = l1 > 0.005 ? "#ff5c7c" : "#34d399";
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }

    // Active parameter scrubber crosshair
    const curX = paramToCanvasX(currentParam, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
    ctx.strokeStyle = "#ffd56b";
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(curX, PAD_T - 2);
    ctx.lineTo(curX, lyapTop + lyapH);
    ctx.stroke();

    // Axis labels
    ctx.font = "500 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(
      `Bifurcation & λ₁(${meta.sweptSymbol}) — click/drag to scrub (${meta.sweptSymbol} = ${currentParam.toFixed(2)})`,
      PAD_L,
      14
    );
    ctx.fillText("λ₁", 8, lyapTop + 10);
    ctx.fillStyle = "rgba(148, 163, 184, 0.7)";
    ctx.fillText("0", 28, zeroY + 3);
    ctx.fillText(paramMin.toFixed(1), PAD_L, this.cssH - 6);
    ctx.fillText(paramMax.toFixed(1), PAD_L + plotW - 26, this.cssH - 6);

    // Subtle sweep progress indicator
    if (progress < 1) {
      ctx.fillStyle = "rgba(56, 232, 255, 0.7)";
      ctx.fillRect(PAD_L, PAD_T - 2, plotW * progress, 2);
    }
  }
}
