// Interactive high-DPI Bifurcation + Lyapunov lambda_1(param) diagram with:
// - Shared SurfaceGestureController (pointer ID ownership, cancel/blur/buttons===0 safety)
// - Deduplicated scrub callbacks (zero repeated rebuilds at clamped endpoints!)
// - Visual endpoint wall feedback (dimmed ◀/▶ chevron + glowing edge cue at min/max)
// - Glowing golden diamond scrubber handle (◀ ◆ ▶) & non-overlapping Feigenbaum markers.

import { SurfaceGestureController } from "../gestureController";
import { ATTRACTORS, canvasXToParam, paramToCanvasX } from "../studyConfig";
import { AttractorKind, BifurcationData } from "../wasmBridge";

const PAD_L = 40;
const PAD_R = 14;
const PAD_T = 28;
const PAD_B = 20;

export class BifurcationPanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;
  private dragging = false;
  private hovering = false;
  private lastData: BifurcationData | null = null;
  private lastEmittedParam = NaN;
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
    const scrubAt = (clientX: number, forceEmit = false) => {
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
      // Deduplicate clamped endpoints and vertical-only motion to avoid wasteful WASM rebuilds
      if (!forceEmit && Number.isFinite(this.lastEmittedParam) && Math.abs(p - this.lastEmittedParam) < 1e-4) {
        return;
      }
      this.lastEmittedParam = p;
      this.onScrub(p);
    };

    this.canvas.addEventListener("pointerenter", () => {
      this.hovering = true;
    });
    this.canvas.addEventListener("pointerleave", () => {
      this.hovering = false;
    });

    new SurfaceGestureController(this.canvas, {
      onStart: (clientX, clientY) => {
        const rect = this.canvas.getBoundingClientRect();
        const ly = clientY - rect.top;
        // Ignore clicks strictly inside the top badge header unless near the diamond handle rail
        if (ly < PAD_T - 12) return;
        this.dragging = true;
        this.lastEmittedParam = NaN;
        scrubAt(clientX, true);
      },
      onDrag: ({ clientX }) => {
        if (!this.dragging) return;
        scrubAt(clientX, false);
      },
      onEnd: () => {
        this.dragging = false;
        this.lastEmittedParam = NaN;
      },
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
    progress: number,
    detectedPeriod = -1,
    pulsePhase = 0,
    highlightHandle = false
  ): void {
    this.lastData = data;
    const meta = ATTRACTORS[kind];
    const currentParam = params[meta.sweptIndex];
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    ctx.fillStyle = "#090e1a";
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
    const bifH = Math.floor(plotH * 0.66);
    const lyapTop = PAD_T + bifH + 8;
    const lyapH = Math.max(22, plotH - bifH - 8);

    const { paramMin, paramMax, valMin, valMax, points, lyapunov } = data;
    const valSpan = Math.max(valMax - valMin, 1e-6);
    const atMin = currentParam <= paramMin + 1e-4;
    const atMax = currentParam >= paramMax - 1e-4;

    ctx.strokeStyle =
      this.hovering || this.dragging ? "rgba(255, 213, 107, 0.3)" : "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_L, PAD_T, plotW, bifH);

    // Subtle visual endpoint limit bar so dragging to min/max clearly signals the range wall
    if (this.dragging && (atMin || atMax)) {
      const ex = atMin ? PAD_L : PAD_L + plotW;
      ctx.strokeStyle = "rgba(255, 213, 107, 0.85)";
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(ex, PAD_T);
      ctx.lineTo(ex, lyapTop + lyapH);
      ctx.stroke();
    }

    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD_L, lyapTop - 4);
    ctx.lineTo(PAD_L + plotW, lyapTop - 4);
    ctx.stroke();

    const showFeigenbaum =
      kind === 1 &&
      meta.feigenbaumMarkers &&
      Math.abs(params[0] - 0.2) < 0.015 &&
      Math.abs(params[1] - 0.2) < 0.015;
    if (showFeigenbaum && meta.feigenbaumMarkers) {
      ctx.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      meta.feigenbaumMarkers.forEach((m, idx) => {
        const mx = paramToCanvasX(m.param, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
        ctx.strokeStyle = "rgba(255, 213, 107, 0.26)";
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(mx, PAD_T);
        ctx.lineTo(mx, PAD_T + bifH);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(255, 213, 107, 0.82)";
        const ly = PAD_T + (idx % 2 === 0 ? 11 : 22);
        ctx.fillText(m.label, mx + 3, ly);
      });
    }

    ctx.fillStyle = "rgba(56, 232, 255, 0.48)";
    for (let i = 0; i < points.length; i += 2) {
      const p = points[i];
      const v = points[i + 1];
      const sx = paramToCanvasX(p, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
      const t = (v - valMin) / valSpan;
      if (t < 0 || t > 1) continue;
      const sy = PAD_T + (1 - t) * bifH;
      ctx.fillRect(sx, sy, 1.4, 1.4);
    }

    const lMin = -0.6;
    const lMax = kind === 0 ? 1.4 : kind === 1 ? 0.25 : 0.6;
    const zeroY = lyapTop + (1 - (0 - lMin) / (lMax - lMin)) * lyapH;

    ctx.fillStyle = "rgba(255, 92, 124, 0.05)";
    ctx.fillRect(PAD_L, lyapTop, plotW, Math.max(0, zeroY - lyapTop));

    ctx.strokeStyle = "rgba(148, 163, 184, 0.35)";
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(PAD_L, zeroY);
    ctx.lineTo(PAD_L + plotW, zeroY);
    ctx.stroke();
    ctx.setLineDash([]);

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
        ctx.strokeStyle = l1 > 0.015 ? "#ff5c7c" : "#34d399";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
      }
    }

    const curX = paramToCanvasX(currentParam, paramMin, paramMax, this.cssW, PAD_L, PAD_R);
    ctx.save();
    ctx.strokeStyle = this.dragging ? "#fff2b2" : "#ffd56b";
    ctx.lineWidth = this.dragging ? 2.0 : 1.5;
    ctx.beginPath();
    ctx.moveTo(curX, PAD_T);
    ctx.lineTo(curX, lyapTop + lyapH);
    ctx.stroke();

    const pulse = 0.5 + 0.5 * Math.sin(pulsePhase * 4.5);
    if (highlightHandle || this.hovering || this.dragging) {
      ctx.beginPath();
      ctx.arc(curX, PAD_T, 9 + pulse * 6, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255, 213, 107, ${(0.25 + 0.45 * pulse).toFixed(2)})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    const r = this.dragging ? 7.5 : 6.2;
    ctx.beginPath();
    ctx.moveTo(curX, PAD_T - r);
    ctx.lineTo(curX + r, PAD_T);
    ctx.lineTo(curX, PAD_T + r);
    ctx.lineTo(curX - r, PAD_T);
    ctx.closePath();
    ctx.fillStyle = this.dragging ? "#fff4c2" : "#ffd56b";
    ctx.fill();
    ctx.strokeStyle = "#090e1a";
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Directional drag chevrons (dim side that has reached range wall!)
    const chevOff = r + 5 + (highlightHandle ? pulse * 2.5 : 0);
    ctx.font = "700 9px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = atMin ? "rgba(148, 163, 184, 0.25)" : "rgba(255, 224, 130, 0.85)";
    ctx.fillText("◀", curX - chevOff - 6, PAD_T + 3);
    ctx.fillStyle = atMax ? "rgba(148, 163, 184, 0.25)" : "rgba(255, 224, 130, 0.85)";
    ctx.fillText("▶", curX + chevOff, PAD_T + 3);
    ctx.restore();

    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(`${meta.sweptSymbol} = ${currentParam.toFixed(2)}`, PAD_L, 15);

    const periodText =
      detectedPeriod < 0
        ? "Measuring…"
        : detectedPeriod >= 1
          ? detectedPeriod === 3 || detectedPeriod >= 5
            ? `Period ${detectedPeriod} Window`
            : `Period ${detectedPeriod}`
          : "Chaos / Aperiodic";
    const pillColor =
      detectedPeriod < 0 ? "#94a3b8" : detectedPeriod >= 1 ? "#34d399" : "#ff5c7c";
    const pillBg =
      detectedPeriod < 0
        ? "rgba(148, 163, 184, 0.14)"
        : detectedPeriod >= 1
          ? "rgba(52, 211, 153, 0.14)"
          : "rgba(255, 92, 124, 0.14)";
    const textW = ctx.measureText(periodText).width;
    const pillX = PAD_L + 66;
    ctx.fillStyle = pillBg;
    ctx.fillRect(pillX, 4, textW + 12, 15);
    ctx.fillStyle = pillColor;
    ctx.fillText(periodText, pillX + 6, 15);

    ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#94a3b8";
    // Name the sampled observable as well as the swept parameter. These are the
    // quantities emitted by compute_bifurcation_column for each system.
    const observable = ["z", "−y on Σ", "xₙ"][kind];
    ctx.save();
    ctx.textAlign = "center";
    ctx.translate(11, PAD_T + bifH / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.fillText(observable, 0, 0);
    ctx.restore();
    ctx.textAlign = "right";
    ctx.fillText(String(Number(valMax.toFixed(1))), PAD_L - 4, PAD_T + 6);
    ctx.fillText(String(Number(valMin.toFixed(1))), PAD_L - 4, PAD_T + bifH);
    ctx.textAlign = "center";
    ctx.fillText(meta.sweptSymbol, PAD_L + plotW / 2, this.cssH - 5);
    ctx.textAlign = "left";
    ctx.fillText("λ₁", 8, lyapTop + 10);
    ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
    ctx.fillText("0", 26, zeroY + 3);
    ctx.fillText(paramMin.toFixed(1), PAD_L, this.cssH - 5);
    ctx.fillText(paramMax.toFixed(1), PAD_L + plotW - 26, this.cssH - 5);

    if (progress < 1) {
      ctx.fillStyle = "rgba(56, 232, 255, 0.75)";
      ctx.fillRect(PAD_L, PAD_T - 2, plotW * progress, 2);
    }
  }
}
