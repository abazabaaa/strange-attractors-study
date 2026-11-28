// Live 1D scalar x(t) time-series strip showing the single observable wire
// with animated Red (t), Mint (t-tau), and Blue (t-2*tau) delay connectors
// matching the exact fractional lag interpolation used in Rust TakensEmbedder.

const PAD_L = 12;
const PAD_R = 12;
const PAD_T = 22;
const PAD_B = 14;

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

  render(seriesX: Float32Array, tau: number, dt: number, unfoldScore = 0): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssW, this.cssH);

    ctx.fillStyle = "#090e1a";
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
      ctx.strokeStyle = "rgba(56, 232, 255, 0.85)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const sx = PAD_L + (i / (n - 1)) * plotW;
        const v = Math.max(-1.2, Math.min(1.2, seriesX[i]));
        const sy = midY - (v / 1.25) * (plotH * 0.44);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.stroke();

      // Exact fractional lag beads matching TakensEmbedder::sample_at_lag
      const lag = Math.max(1.0, tau / Math.max(dt, 1e-6));
      const defs: [number, string, string][] = [
        [0.0, "#ff6b81", "X: t"],
        [lag, "#4be3ac", "Y: t−τ"],
        [2.0 * lag, "#5ab8ff", "Z: t−2τ"],
      ];
      const coords: { sx: number; sy: number; col: string; lbl: string }[] = [];
      for (const [lagSamples, col, lbl] of defs) {
        const pos = n - 1 - lagSamples;
        if (pos < 0 || pos > n - 1) continue;
        const i0 = Math.floor(pos);
        const i1 = Math.min(n - 1, i0 + 1);
        const frac = pos - i0;
        const raw = seriesX[i0] * (1 - frac) + seriesX[i1] * frac;
        const sx = PAD_L + (pos / (n - 1)) * plotW;
        const v = Math.max(-1.2, Math.min(1.2, raw));
        const sy = midY - (v / 1.25) * (plotH * 0.44);
        coords.push({ sx, sy, col, lbl });
      }

      // Draw horizontal τ bracket linking the 3 delay beads
      if (coords.length >= 2) {
        ctx.strokeStyle = "rgba(255, 213, 107, 0.45)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 2]);
        ctx.beginPath();
        ctx.moveTo(coords[0].sx, PAD_T + plotH + 4);
        ctx.lineTo(coords[coords.length - 1].sx, PAD_T + plotH + 4);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.font = "600 9px ui-monospace, SFMono-Regular, Menlo, monospace";
      for (const c of coords) {
        ctx.strokeStyle = c.col;
        ctx.globalAlpha = 0.35;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(c.sx, c.sy);
        ctx.lineTo(c.sx, PAD_T + plotH + 4);
        ctx.stroke();
        ctx.globalAlpha = 1;

        ctx.fillStyle = c.col;
        ctx.beginPath();
        ctx.arc(c.sx, c.sy, 4.0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = "#090e1a";
        ctx.lineWidth = 1.2;
        ctx.stroke();
      }
    }

    ctx.font = "600 10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.fillStyle = "#cbd5e1";
    ctx.fillText(`1D Wire x(t) · τ = ${tau.toFixed(dt >= 1 ? 0 : 3)}`, PAD_L, 14);

    // Unfolding score pill on right
    const pct = Math.round(unfoldScore * 100);
    const scoreTxt = `Unfold ${pct}%`;
    const sw = ctx.measureText(scoreTxt).width;
    ctx.fillStyle = pct >= 70 ? "#34d399" : pct >= 40 ? "#ffd56b" : "#94a3b8";
    ctx.fillText(scoreTxt, PAD_L + plotW - sw, 14);
  }
}
