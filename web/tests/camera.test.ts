import { describe, expect, it } from "vitest";
import { StudyCamera } from "../src/camera";

describe("StudyCamera", () => {
  it("projects off-axis 3D points accurately and clips behind-camera points", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.yaw = 0;
    cam.pitch = 0;
    cam.distance = 3.0;
    const mvp = cam.buildMatrix(16 / 9);

    const origin = cam.projectToScreen([0, 0, 0], mvp, 1600, 900);
    const rightPt = cam.projectToScreen([-0.5, 0, 0], mvp, 1600, 900);
    const topPt = cam.projectToScreen([0, 0, 0.5], mvp, 1600, 900);
    const behindPt = cam.projectToScreen([0, 5.0, 0], mvp, 1600, 900);

    expect(origin).not.toBeNull();
    expect(rightPt).not.toBeNull();
    expect(topPt).not.toBeNull();
    expect(behindPt).toBeNull();

    // Origin sits at viewport center; off-axis points move meaningfully off center
    expect(Math.abs(origin![0] - 800)).toBeLessThan(1.0);
    expect(Math.abs(origin![1] - 450)).toBeLessThan(1.0);
    expect(rightPt![0]).toBeGreaterThan(850);
    expect(topPt![1]).toBeLessThan(400);
  });

  it("clips a 3D Poincare plane polygon in homogeneous space when a corner passes behind near plane", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.distance = 0.8; // close zoom where corner crosses near plane
    const mvp = cam.buildMatrix(16 / 9);

    const quad: [number, number, number][] = [
      [-1.1, -1.1, 0],
      [1.1, -1.1, 0],
      [1.1, 1.1, 0],
      [-1.1, 1.1, 0],
    ];
    const clipped = cam.clipPolygonToScreen(quad, mvp, 1600, 900);
    expect(clipped.length).toBeGreaterThanOrEqual(3);
    for (const [sx, sy] of clipped) {
      expect(Number.isFinite(sx)).toBe(true);
      expect(Number.isFinite(sy)).toBe(true);
    }
  });

  it("preserves exact off-origin cursor anchor under 2D deep fractal zoom to 50,000x", () => {
    const cam = new StudyCamera();
    cam.reset("2d");
    const aspect = 16 / 9;
    const ndcX = 0.42;
    const ndcY = -0.31;

    // World point under cursor before zoom
    const worldX0 = cam.center2d[0] + (ndcX * aspect) / cam.zoom2d;
    const worldY0 = cam.center2d[1] + ndcY / cam.zoom2d;

    for (let i = 0; i < 40; i++) {
      cam.zoom(0.76, ndcX, ndcY, aspect);
    }
    expect(cam.zoom2d).toBeGreaterThan(10000);

    const worldX1 = cam.center2d[0] + (ndcX * aspect) / cam.zoom2d;
    const worldY1 = cam.center2d[1] + ndcY / cam.zoom2d;
    expect(Math.abs(worldX1 - worldX0)).toBeLessThan(1e-12);
    expect(Math.abs(worldY1 - worldY0)).toBeLessThan(1e-12);
  });

  it("produces unit-length orthogonal rotationBasis independent of camera distance", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.distance = 0.15; // minimum allowed distance
    const { right, up } = cam.rotationBasis();
    const rLen = Math.hypot(...right);
    const uLen = Math.hypot(...up);
    const dot = right[0] * up[0] + right[1] * up[1] + right[2] * up[2];
    expect(Math.abs(rLen - 1)).toBeLessThan(1e-6);
    expect(Math.abs(uLen - 1)).toBeLessThan(1e-6);
    expect(Math.abs(dot)).toBeLessThan(1e-6);
  });
});
