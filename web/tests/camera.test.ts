import { describe, expect, it } from "vitest";
import { StudyCamera } from "../src/camera";
import { SurfaceGestureController, normalizeWheelDeltas } from "../src/gestureController";

describe("StudyCamera (Quaternion Virtual Trackball, Screen-Basis Pan, & Hénon Ring Preservation)", () => {
  it("projects off-axis 3D points accurately and clips behind-camera points", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.setSphericalPose(0, 0, 3.0);
    const mvp = cam.buildMatrix(16 / 9);

    const origin = cam.projectToScreen([0, 0, 0], mvp, 1600, 900);
    const rightPt = cam.projectToScreen([-0.5, 0, 0], mvp, 1600, 900);
    const topPt = cam.projectToScreen([0, 0, 0.5], mvp, 1600, 900);
    const behindPt = cam.projectToScreen([0, 5.0, 0], mvp, 1600, 900);

    expect(origin).not.toBeNull();
    expect(rightPt).not.toBeNull();
    expect(topPt).not.toBeNull();
    expect(behindPt).toBeNull();

    expect(Math.abs(origin![0] - 800)).toBeLessThan(1.0);
    expect(Math.abs(origin![1] - 450)).toBeLessThan(1.0);
    expect(rightPt![0]).toBeGreaterThan(850);
    expect(topPt![1]).toBeLessThan(400);
  });

  it("moves foreground landmarks WITH the hand on BOTH axes (grab-the-object consistency) with ZERO polar wall", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.setSphericalPose(0, 0, 3.0);
    // Foreground landmark directly in front of camera (eye is at [0, 3, 0], looking at [0, 0, 0])
    const landmark: [number, number, number] = [0, 0.6, 0];

    const p0 = cam.projectToScreen(landmark, cam.buildMatrix(16 / 9), 1280, 720)!;
    // Drag RIGHT -> foreground landmark MUST move RIGHT (+X on screen)
    cam.orbit(40, 0, 1280, 720);
    const pRight = cam.projectToScreen(landmark, cam.buildMatrix(16 / 9), 1280, 720)!;
    expect(pRight[0]).toBeGreaterThan(p0[0] + 15);

    // Reset and drag DOWN -> foreground landmark MUST move DOWN (+Y on screen)
    cam.setSphericalPose(0, 0, 3.0);
    const p0b = cam.projectToScreen(landmark, cam.buildMatrix(16 / 9), 1280, 720)!;
    cam.orbit(0, 40, 1280, 720);
    const pDown = cam.projectToScreen(landmark, cam.buildMatrix(16 / 9), 1280, 720)!;
    expect(pDown[1]).toBeGreaterThan(p0b[1] + 15);

    // ZERO POLAR WALL: drag downward 1000 px (well past the old 182 px Euler wall!)
    // Every single 20 px step must rotate smoothly with identical angular step and NO freeze!
    cam.reset("3d");
    for (let i = 0; i < 50; i++) {
      const prevForward = cam.rotationBasis().forward;
      const angle = cam.orbit(0, 20, 1280, 720);
      const nextForward = cam.rotationBasis().forward;
      const chord = Math.hypot(
        nextForward[0] - prevForward[0],
        nextForward[1] - prevForward[1],
        nextForward[2] - prevForward[2]
      );
      expect(angle).toBeGreaterThan(0.08);
      expect(chord).toBeGreaterThan(0.08);
    }

    // Reversing by 1 pixel immediately rotates back in the opposite direction
    const beforeRev = cam.rotationBasis().forward;
    const revAngle = cam.orbit(0, -1, 1280, 720);
    const afterRev = cam.rotationBasis().forward;
    expect(revAngle).toBeGreaterThan(0.003);
    expect(
      Math.hypot(
        afterRev[0] - beforeRev[0],
        afterRev[1] - beforeRev[1],
        afterRev[2] - beforeRev[2]
      )
    ).toBeGreaterThan(0.003);
  });

  it("pans 1:1 with screen coordinates even straight overhead (Top preset)", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.setPreset("top");

    const aspect = 1280 / 720;
    const before = cam.projectToScreen([0, 0, 0], cam.buildMatrix(aspect), 1280, 720)!;
    // Drag 100 px RIGHT and 60 px DOWN -> world origin MUST move ~100 px RIGHT and ~60 px DOWN on screen!
    cam.pan(100, 60, 720);
    const after = cam.projectToScreen([0, 0, 0], cam.buildMatrix(aspect), 1280, 720)!;

    expect(Math.abs(after[0] - before[0] - 100)).toBeLessThan(2.0);
    expect(Math.abs(after[1] - before[1] - 60)).toBeLessThan(2.0);
  });

  it("decays inertial damping smoothly after release and stops cleanly", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.orbit(60, 0, 1280, 720, 1 / 60);

    const moved1 = cam.stepDamping(1 / 60, false);
    expect(moved1).toBe(true);
    // After ~1.5 seconds of frames, damping settles completely to rest
    let lastMoved = true;
    for (let i = 0; i < 120; i++) {
      lastMoved = cam.stepDamping(1 / 60, false);
    }
    expect(lastMoved).toBe(false);
  });

  it("preserves Hénon 2D ring projection across pans without resetting ringOrigin2d", () => {
    const cam = new StudyCamera();
    cam.reset("2d");
    cam.zoom2d = 200;
    const ringOrigin: [number, number] = [0.4, 0.12];
    cam.center2d = [0.4, 0.12];
    const aspect = 1280 / 720;

    // A point packed relative to ringOrigin at offset (0, 0) projects to screen center
    const p0 = cam.projectToScreen([0, 0, 0], cam.buildMatrix(aspect, true, ringOrigin), 1280, 720)!;
    expect(Math.abs(p0[0] - 640)).toBeLessThan(0.5);
    expect(Math.abs(p0[1] - 360)).toBeLessThan(0.5);

    // Pan 80 px right & 40 px down while keeping ringOrigin unchanged -> point moves exact (+80, +40) px!
    cam.pan(80, 40, 720);
    const p1 = cam.projectToScreen([0, 0, 0], cam.buildMatrix(aspect, true, ringOrigin), 1280, 720)!;
    expect(Math.abs(p1[0] - (640 + 80))).toBeLessThan(0.5);
    expect(Math.abs(p1[1] - (360 + 40))).toBeLessThan(0.5);
  });

  it("clips a 3D Poincare plane polygon in homogeneous space and preserves off-origin 2D zoom anchor", () => {
    const cam = new StudyCamera();
    cam.reset("3d");
    cam.distance = 0.8;
    const quad: [number, number, number][] = [
      [-1.1, -1.1, 0],
      [1.1, -1.1, 0],
      [1.1, 1.1, 0],
      [-1.1, 1.1, 0],
    ];
    const clipped = cam.clipPolygonToScreen(quad, cam.buildMatrix(16 / 9), 1600, 900);
    expect(clipped.length).toBeGreaterThanOrEqual(3);

    cam.reset("2d");
    const aspect = 16 / 9;
    const ndcX = 0.42;
    const ndcY = -0.31;
    const wx0 = cam.center2d[0] + (ndcX * aspect) / cam.zoom2d;
    const wy0 = cam.center2d[1] + ndcY / cam.zoom2d;
    for (let i = 0; i < 40; i++) cam.zoom(0.76, ndcX, ndcY, aspect);
    const wx1 = cam.center2d[0] + (ndcX * aspect) / cam.zoom2d;
    const wy1 = cam.center2d[1] + ndcY / cam.zoom2d;
    expect(Math.abs(wx1 - wx0)).toBeLessThan(1e-12);
    expect(Math.abs(wy1 - wy0)).toBeLessThan(1e-12);
  });

  it("normalizes wheel units and guarantees pointer ownership & clean cancellation in SurfaceGestureController", () => {
    expect(normalizeWheelDeltas(2, -3, 1, 720)).toEqual([32, -48]);
    expect(normalizeWheelDeltas(0, 1, 2, 1000)).toEqual([0, 850]);

    // Minimal synthetic EventTarget stub matching HTMLElement surface
    const listeners = new Map<string, ((e: any) => void)[]>();
    const classes = new Set<string>();
    const fakeEl = {
      clientHeight: 720,
      classList: {
        toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)),
      },
      addEventListener: (type: string, fn: (e: any) => void) => {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
      hasPointerCapture: () => false,
    };
    const emit = (type: string, ev: any) => {
      for (const fn of listeners.get(type) ?? []) fn(ev);
    };
    // Provide minimal global window/document stubs for Node test environment
    (globalThis as any).window ??= { addEventListener: () => {} };
    (globalThis as any).document ??= { addEventListener: () => {}, hidden: false };

    const drags: [number, number][] = [];
    let taps = 0;
    const ctrl = new SurfaceGestureController(fakeEl as unknown as HTMLElement, {
      onDrag: ({ dx, dy }) => drags.push([dx, dy]),
      onTap: () => taps++,
    });

    // 1. Start drag with pointer 1, move 80px -> must NOT fire onTap on pointerup!
    emit("pointerdown", { pointerId: 1, button: 0, buttons: 1, pointerType: "mouse", clientX: 100, clientY: 100, shiftKey: false, target: fakeEl });
    expect(ctrl.isDragging()).toBe(true);
    emit("pointermove", { pointerId: 1, buttons: 1, pointerType: "mouse", clientX: 180, clientY: 100, shiftKey: false });
    expect(drags.length).toBe(1);
    expect(drags[0]).toEqual([80, 0]);
    emit("pointerup", { pointerId: 1 });
    expect(taps).toBe(0);
    expect(ctrl.isDragging()).toBe(false);

    // 2. Confirmed tap (< 6px travel) fires onTap cleanly
    emit("pointerdown", { pointerId: 2, button: 0, buttons: 1, pointerType: "mouse", clientX: 50, clientY: 50, shiftKey: false, target: fakeEl });
    emit("pointermove", { pointerId: 2, buttons: 1, pointerType: "mouse", clientX: 52, clientY: 51, shiftKey: false });
    emit("pointerup", { pointerId: 2 });
    expect(taps).toBe(1);

    // 3. Mouse pointermove with buttons === 0 immediately cancels stuck drag
    emit("pointerdown", { pointerId: 3, button: 0, buttons: 1, pointerType: "mouse", clientX: 10, clientY: 10, shiftKey: false, target: fakeEl });
    emit("pointermove", { pointerId: 3, buttons: 0, pointerType: "mouse", clientX: 90, clientY: 90, shiftKey: false });
    expect(ctrl.isDragging()).toBe(false);
    expect(drags.length).toBe(2); // did NOT apply the buttons===0 jump!
  });
});
