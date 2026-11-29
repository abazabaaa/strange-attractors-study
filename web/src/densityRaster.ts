// Linear-light RGB and metric coordinate for the density renderer's color stops.
export const DENSITY_PALETTES = [
  new Float32Array([ // Lorenz
    0.05, 0.36, 0.96, 0,
    0.06, 0.82, 0.88, 0.35,
    0.99, 0.58, 0.14, 0.68,
    0.98, 0.22, 0.34, 1,
  ]),
  new Float32Array([ // Rössler
    0.10, 0.24, 0.90, 0,
    0.05, 0.78, 0.78, 0.40,
    0.98, 0.74, 0.14, 0.75,
    0.99, 0.22, 0.56, 1,
  ]),
  new Float32Array([ // Hénon's three stops occupy the same four-slot GPU uniform.
    0.38, 0.16, 0.96, 0,
    0.06, 0.80, 0.98, 0.55,
    0.99, 0.82, 0.28, 1,
    0.99, 0.82, 0.28, 1,
  ]),
];

const colorTables = DENSITY_PALETTES.map((stops) => {
  const colors = new Float32Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const t = i / 255;
    const left = t <= stops[7] ? 0 : t <= stops[11] ? 4 : 8;
    const f = (t - stops[left + 3]) / (stops[left + 7] - stops[left + 3]);
    for (let c = 0; c < 3; c++) {
      colors[3 * i + c] = stops[left + c] + f * (stops[left + 4 + c] - stops[left + c]);
    }
  }
  return colors;
});

const toSrgb = Uint8Array.from({ length: 4097 }, (_, i) => {
  const s = i / 4096;
  return Math.round(255 * (s <= 0.0031308 ? 12.92 * s : 1.055 * s ** (1 / 2.4) - 0.055));
});

/** Incremental, bilinearly splatted Canvas2D density field. Resolve only pixels
 * touched in this batch; repeated hits increase exposure in logarithmic space. */
export class CanvasDensityRaster {
  private readonly sums: Float32Array;
  private readonly dirty: number[] = [];

  constructor(private readonly image: ImageData) {
    this.sums = new Float32Array(image.data.length);
  }

  clear(): void {
    this.sums.fill(0);
    this.image.data.fill(0);
    this.dirty.length = 0;
  }

  splat(x: number, y: number, metric: number, paletteId: number, depth: number): void {
    const color = colorTables[paletteId];
    const i = Math.round(Math.min(1, Math.max(0, metric)) * 255) * 3;
    const r = color[i] * depth, g = color[i + 1] * depth, b = color[i + 2] * depth;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    this.add(x0, y0, (1 - fx) * (1 - fy), r, g, b);
    this.add(x0 + 1, y0, fx * (1 - fy), r, g, b);
    this.add(x0, y0 + 1, (1 - fx) * fy, r, g, b);
    this.add(x0 + 1, y0 + 1, fx * fy, r, g, b);
  }

  private add(x: number, y: number, weight: number, r: number, g: number, b: number): void {
    if (weight <= 0 || x < 0 || x >= this.image.width || y < 0 || y >= this.image.height) return;
    const offset = 4 * (y * this.image.width + x);
    this.sums[offset] += weight * r;
    this.sums[offset + 1] += weight * g;
    this.sums[offset + 2] += weight * b;
    this.sums[offset + 3] += weight;
    // A dirty slot is queued once. resolve() restores its opaque alpha.
    if (this.image.data[offset + 3] !== 1) {
      this.image.data[offset + 3] = 1;
      this.dirty.push(offset);
    }
  }

  resolve(exposure: number, gamma: number, densityScale: number): ImageData {
    const denom = Math.log1p(42 * densityScale);
    const pixels = this.image.data;
    for (const i of this.dirty) {
      const hits = this.sums[i + 3];
      const intensity = Math.min(4.5, Math.log1p(hits * densityScale) * exposure / denom) ** gamma;
      const scale = intensity / hits;
      const r = this.sums[i] * scale, g = this.sums[i + 1] * scale, b = this.sums[i + 2] * scale;
      const luma = .22897 * r + .69174 * g + .07929 * b;
      const t = Math.max(0, Math.min(1, (luma - .65) / (2.4 - .65)));
      const highlight = .4 * t * t * (3 - 2 * t);
      const gain = (1 - highlight) / (1 + .68 * luma);
      const lift = highlight * luma / (1 + luma);
      pixels[i] = toSrgb[Math.min(4096, Math.round((.007 + lift + gain * r) * 4096))];
      pixels[i + 1] = toSrgb[Math.min(4096, Math.round((.010 + lift + gain * g) * 4096))];
      pixels[i + 2] = toSrgb[Math.min(4096, Math.round((.018 + lift + gain * b) * 4096))];
      pixels[i + 3] = 255;
    }
    this.dirty.length = 0;
    return this.image;
  }
}
