// Live 1D scalar x(t) time-series strip showing the single observable signal
// used by Takens' delay embedding (x(t), x(t - tau), x(t - 2*tau)).

const PAD_L = 10;
const PAD_R = 10;
const PAD_T = 18;
const PAD_B = 10;

export class TakensPanel {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private cssW = 1;
  private cssH = 1;
  private dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Failed to acquire 2D context for TakensPanel");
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

  render(seriesX: Float32Array, tau: number, dt: number): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    ctx.fillStyle = "#0a0f1c";
    ctx.fillRect(0, 0, this.cssW, this.cssH);

    const plotW = Math.max(1, this.cssW - PAD_L - PAD_R);
    const plotH = Math.max(1, this.cssH - PAD_T - PAD_B);
    const midY = PAD_T + plotH * 0.5;

    ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(PAD_L, midY);
    ctx.lineTo(PAD_L + plotW, midY);
    ctx.stroke();

    const n = seriesX.length;
    if (n >= 2) {
      ctx.strokeStyle = "#38e8ff";
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const sx = PAD_L + (i / (n - 1)) * plotW;
        const v = Math.max(-1.2, Math.min(1.2, seriesX[i]));
        const sy = midY - (v / 1.25) * (plotH * 0.45);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();

      // Visual lag markers at exact fractional lags t, t - tau, t - 2*tau
      // matching TakensEmbedder::sample_at_lag linear interpolation in Rust
      const lag = Math.max(1.0, tau / Math.max(dt, 1e-6));
      const markers: [number, string, string][] = [
        [0.0, "#ff6b81", "t"],
        [lag, "#4be3ac", "t−τ"],
        [2.0 * lag, "#5ab8ff", "t−2τ"],
      ];
      ctx.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      for (const [lagSamples, col, lbl] of markers) {
        const pos = n - 1 - lagSamples;
        if (pos < 0 || pos > n - 1) continue;
        const i0 = Math.floor(pos);
        const i1 = Math.min(n - 1, i0 + 1);
        const frac = pos - i0;
        const raw = seriesX[i0] * (1 - frac) + seriesX[i1] * frac;
        const sx = PAD_L + (pos / (n - 1)) * plotW;
        const v = Math.max(-1.2, Math.min(1.2, raw));
        const sy = midY - (v / 1.25) * (plotH * 0.45);
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillText(lbl, Math.max(PAD_L, sx - 12), PAD_T + 8);
      }
    }

    ctx.font = "500 9.5px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#94a3b8";
    ctx.fillText(`1D Observable x(t)  ·  τ = ${tau.toFixed(dt >= 1 ? 0 : 3)}`, PAD_L, 12);
  }
}
