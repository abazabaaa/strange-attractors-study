// Live log10|Delta x(t)| twin-trajectory divergence plot showing the complete
// t = 0 -> t_now exponential ramp, shaded predictable zone (0 .. t_pred),
// theoretical e^(lambda_1 * t) slope, and glowing prediction horizon marker.

import { CHAOS_LAMBDA_THRESHOLD } from "../studyConfig";
import { TelemetrySnapshot } from "../wasmBridge";

const PAD_L = 34;
const PAD_R = 10;
const PAD_T = 18;
const PAD_B = 18;

export class DivergencePanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to acquire 2D context for DivergencePanel");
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

  render(history: Float32Array, tel: TelemetrySnapshot): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    ctx.fillStyle = "#090e1a";
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
    const logEps = tel.eps0 > 0 ? Math.log10(tel.eps0) : -6;
    const yMin = Math.min(-7.0, Math.floor(logEps) - 1);
    const yMax = 2.0;

    ctx.strokeStyle = "rgba(148, 163, 184, 0.16)";
    ctx.lineWidth = 1;
    ctx.strokeRect(PAD_L, PAD_T, plotW, plotH);

    const count = Math.floor(history.length / 2);
    const hasChaosHorizon =
      Number.isFinite(tel.lambda1) &&
      tel.lambda1 > CHAOS_LAMBDA_THRESHOLD &&
      tel.tPredHorizon > 0;
    const tMax = Math.max(
      count > 0 ? history[(count - 1) * 2] : 10,
      hasChaosHorizon ? tel.tPredHorizon * 1.4 : 10,
      1
    );

    const mapX = (t: number) => PAD_L + Math.max(0, Math.min(1, t / tMax)) * plotW;
    const mapY = (lg: number) =>
      PAD_T + (1 - Math.max(0, Math.min(1, (lg - yMin) / (yMax - yMin)))) * plotH;

    // Shaded predictable zone (0 .. t_pred)
    if (hasChaosHorizon) {
      const hx = mapX(Math.min(tel.tPredHorizon, tMax));
      ctx.fillStyle = "rgba(56, 232, 255, 0.06)";
      ctx.fillRect(PAD_L, PAD_T, Math.max(0, hx - PAD_L), plotH);
    }

    // Theoretical exponential growth line: log10(eps0) + (lambda1 / ln 10) * t
    if (hasChaosHorizon && tel.eps0 > 0) {
      const slope = tel.lambda1 / Math.LN10;
      const tEnd = Math.min(tMax, (yMax - logEps) / slope);
      ctx.strokeStyle = "rgba(255, 213, 107, 0.65)";
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(mapX(0), mapY(logEps));
      ctx.lineTo(mapX(tEnd), mapY(logEps + slope * tEnd));
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Prediction horizon vertical marker + callout
    if (hasChaosHorizon && tel.tPredHorizon <= tMax) {
      const hx = mapX(tel.tPredHorizon);
      ctx.strokeStyle = "rgba(255, 92, 124, 0.72)";
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(hx, PAD_T);
      ctx.lineTo(hx, PAD_T + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = "600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.fillStyle = "#ff5c7c";
      // Place t_pred callout in the clean space near the bottom of the horizon line (below saturation plateau)
      ctx.fillText(`t_pred ${tel.tPredHorizon.toFixed(1)}`, Math.min(hx + 4, PAD_L + plotW - 58), PAD_T + plotH - 6);
    }

    // Measured log10|Delta x(t)| curve
    if (count >= 2) {
      ctx.strokeStyle = "#38e8ff";
      ctx.lineWidth = 1.65;
      ctx.beginPath();
      for (let i = 0; i < count; i++) {
        const sx = mapX(history[i * 2]);
        const sy = mapY(history[i * 2 + 1]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();
    }

    ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText("log₁₀|Δx(t)|", PAD_L, 12);
    ctx.fillStyle = "rgba(148, 163, 184, 0.72)";
    ctx.fillText(String(yMax), 6, PAD_T + 8);
    ctx.fillText(String(Math.round(logEps)), 4, mapY(logEps) + 3);
    ctx.fillText(`t = ${tel.twinElapsedT.toFixed(1)}`, PAD_L + plotW - 50, this.cssH - 4);
  }
}
