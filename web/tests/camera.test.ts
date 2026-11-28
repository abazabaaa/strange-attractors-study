import { describe, expect, it } from "vitest";
import { StudyCamera } from "../src/camera";

describe("StudyCamera", () => {
  it("projects origin to viewport center in 3D orbit mode", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    const mvp = cam.buildMatrix(16 / 9);
    const p = cam.projectToScreen([0, 0, 0], mvp, 1600, 900);
    expect(p).not.toBeNull();
    expect(p![0]).toBeCloseTo(800, 2);
    expect(p![1]).toBeCloseTo(450, 2);
  });

  it("supports deep 2D fractal zoom down to 1e-4 scale without NaN", () => {
    const cam = new StudyCamera();
    cam.reset("2d");
    for (let i = 0; i < 40; i++) {
      cam.zoom(0.75, 0.2, -0.1, 1.5);
    }
    expect(cam.zoom2d).toBeGreaterThan(10000);
    const mvp = cam.buildMatrix(1.5);
    for (let i = 0; i < 16; i++) {
      expect(Number.isFinite(mvp[i])).toBe(true);
    }
  });
});
