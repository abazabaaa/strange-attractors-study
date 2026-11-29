import { describe, expect, it } from "vitest";
import { CanvasDensityRaster } from "../src/densityRaster";

describe("Canvas2D density field", () => {
  it("preserves palette and subpixel coverage when many samples coincide, and clears on reset", () => {
    const data = new Uint8ClampedArray(4 * 4 * 4);
    const image = { width: 4, height: 4, data, colorSpace: "srgb" } as ImageData;
    const raster = new CanvasDensityRaster(image);
    const pixel = (x: number, y: number) => Array.from(data.slice((4 * y + x) * 4, (4 * y + x + 1) * 4));
    for (let i = 0; i < 10000; i++) raster.splat(1.5, 1.5, 1, 2, 1);
    raster.resolve(1.4, .92, 1.9);
    const gold = pixel(1, 1);
    expect(gold[0]).toBeGreaterThan(gold[2] + 40);
    expect(gold[3]).toBe(255);
    expect(pixel(1, 2)).toEqual(gold);
    expect(pixel(2, 1)).toEqual(gold);
    expect(pixel(2, 2)).toEqual(gold);
    expect(pixel(0, 0)[3]).toBe(0);

    raster.clear();
    raster.splat(0, 0, 0, 0, 1);
    raster.resolve(1.4, .92, 1.9);
    expect(pixel(1, 1)[3]).toBe(0);
    const blue = pixel(0, 0);
    expect(blue[2]).toBeGreaterThan(blue[0]);
  });
});
