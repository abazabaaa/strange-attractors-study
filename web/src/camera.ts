// Quaternion Virtual Trackball 3D camera + exact screen-basis 3D pan +
// smooth inertial damping + f64-preserved 2D deep fractal pan/zoom camera.
//
// Design principles:
// - Grab-the-object mental model: dragging right moves the front face right;
//   dragging down moves the front face down — consistent across 3D, Hénon, & Poincaré.
// - Zero gimbal lock & zero polar wall: rotate freely 360° over the top of any attractor.
// - Exact screen-basis 3D pan: Δtarget = (-dx * right + dy * up) * (2*d*tan(fov/2)/H),
//   so panning moves the grabbed point 1:1 with the cursor even straight overhead.
// - Preserved Hénon 2D ring origin (`ringOrigin2d`): panning shifts projection via
//   `(ringOrigin2d - center2d)` so the 524k GPU ring is NEVER wiped during a drag or pause.

export type CameraMode = "3d" | "2d";
export type ViewPreset = "home" | "top" | "edge";

export type Quat = [number, number, number, number]; // [x, y, z, w]

export class StudyCamera {
  mode: CameraMode = "3d";

  // 3D Quaternion orientation: transforms camera-local basis (right=+X, up=+Y, back=+Z) into world space
  orientation: Quat = quatFromYawPitch(0.68, 0.34);
  distance = 2.85;
  target: [number, number, number] = [0, 0, 0];
  fovY = (44 * Math.PI) / 180;

  // Inertial damping velocities (decayed smoothly in stepDamping(dt))
  private spinAxis: [number, number, number] = [0, 0, 1];
  private spinSpeed = 0; // rad/sec
  private zoomVel = 0; // log-distance / sec

  // 2D deep fractal pan/zoom state (normalized coordinates in full f64)
  center2d: [number, number] = [0, 0];
  zoom2d = 1.05;

  reset(mode: CameraMode): void {
    this.mode = mode;
    this.stopInertia();
    if (mode === "3d") {
      this.setPreset("home");
    } else {
      this.center2d = [0, 0];
      this.zoom2d = 1.05;
    }
  }

  /** Snap to a canonical scientific orientation (Home, Top-Down, or Edge-On 2.06D wings). */
  setPreset(preset: ViewPreset): void {
    this.stopInertia();
    this.target = [0, 0, 0];
    if (preset === "home") {
      this.orientation = quatFromYawPitch(0.68, 0.34);
      this.distance = 2.85;
    } else if (preset === "top") {
      this.orientation = quatFromYawPitch(0.0, Math.PI * 0.5 - 0.001);
      this.distance = 2.95;
    } else {
      // Edge-on view exposing Lorenz's razor-thin 2.06D fractal sheets
      this.orientation = quatFromYawPitch(0.78, 0.04);
      this.distance = 2.75;
    }
  }

  /** Set 3D camera from classic spherical (yaw, pitch, distance) — used by StoryChoreographer. */
  setSphericalPose(yaw: number, pitch: number, distance?: number): void {
    this.stopInertia();
    this.orientation = quatFromYawPitch(yaw, pitch);
    if (distance !== undefined) {
      this.distance = Math.max(0.18, Math.min(16.0, distance));
    }
  }

  stopInertia(): void {
    this.spinSpeed = 0;
    this.zoomVel = 0;
  }

  /**
   * Rotate 3D view via continuous screen-space quaternion virtual trackball (zero pole lock!)
   * OR 1:1 pixel-locked pan in 2D mode.
   * Returns actual rotation angle in radians (0 in 2D mode) for honest mastery tracking.
   */
  orbit(
    dx: number,
    dy: number,
    viewportWidth = 1280,
    viewportHeight = 720,
    dtSec = 1 / 60
  ): number {
    if (dx === 0 && dy === 0) return 0;
    if (this.mode === "2d") {
      const worldPerPx = 2.0 / Math.max(this.zoom2d * Math.max(viewportHeight, 1), 1e-6);
      this.center2d[0] -= dx * worldPerPx;
      this.center2d[1] += dy * worldPerPx;
      return 0;
    }

    // Normalize drag distance to viewport size so half a screen drag ≈ 105° on any display
    const scale = Math.PI * 1.15 / Math.max(Math.min(viewportWidth, viewportHeight), 240);
    const rx = dx * scale;
    const ry = dy * scale;
    const angle = Math.hypot(rx, ry);
    if (angle < 1e-7) return 0;

    // Grab-the-object model:
    // Front point (+back) moves in drag direction v_drag = rx*right - ry*up ->
    // object axis is (back x v_drag) = rx*up + ry*right, so camera orbits by -axis:
    // - Dragging RIGHT (dx > 0): camera orbits around -up -> eye moves left -> front moves RIGHT
    // - Dragging DOWN  (dy > 0): camera orbits around -right -> eye moves up -> front moves DOWN
    const { right, up } = this.rotationBasis();
    const invA = 1 / angle;
    const ax = (up[0] * -rx + right[0] * -ry) * invA;
    const ay = (up[1] * -rx + right[1] * -ry) * invA;
    const az = (up[2] * -rx + right[2] * -ry) * invA;
    const aLen = Math.hypot(ax, ay, az) || 1;
    const axis: [number, number, number] = [ax / aLen, ay / aLen, az / aLen];

    const dq = quatFromAxisAngle(axis, angle);
    this.orientation = quatNormalize(quatMul(dq, this.orientation));

    // Record angular velocity for gentle inertial release glide (capped & smoothed)
    const safeDt = Math.max(0.008, Math.min(0.08, dtSec));
    const instSpeed = Math.min(5.2, angle / safeDt);
    const aligned =
      axis[0] * this.spinAxis[0] + axis[1] * this.spinAxis[1] + axis[2] * this.spinAxis[2];
    this.spinAxis = axis;
    this.spinSpeed = aligned > 0.5 ? instSpeed * 0.65 + this.spinSpeed * 0.35 : instSpeed;
    return angle;
  }

  /**
   * Decay stored drag velocity if the user paused their hand before releasing,
   * preventing a stationary release from unexpectedly spinning the attractor.
   */
  decayDragVelocity(idleSec: number): void {
    if (!Number.isFinite(idleSec) || idleSec <= 0) return;
    if (idleSec >= 0.08) {
      this.spinSpeed = 0;
      return;
    }
    this.spinSpeed *= Math.exp(-28 * idleSec);
    if (this.spinSpeed < 0.15) this.spinSpeed = 0;
  }

  /**
   * Estimate camera depth at a screen grab point (lx, ly) from visible equilibria and
   * resident probe samples so panning locks grabbed foreground landmarks 1:1 to the cursor.
   * Falls back to target-plane `this.distance` when grabbing empty background space.
   */
  pickPanDepth(
    lx: number,
    ly: number,
    width: number,
    height: number,
    fixedPoints?: Float32Array,
    probeSamples?: Float32Array,
    probeCount = 0
  ): number {
    if (this.mode !== "3d" || width <= 0 || height <= 0) return this.distance;
    const aspect = width / Math.max(height, 1);
    const mvp = this.buildMatrix(aspect);
    const { forward } = this.rotationBasis();
    const eye: [number, number, number] = [
      this.target[0] - forward[0] * this.distance,
      this.target[1] - forward[1] * this.distance,
      this.target[2] - forward[2] * this.distance,
    ];

    const camDepth = (px: number, py: number, pz: number): number =>
      (px - eye[0]) * forward[0] + (py - eye[1]) * forward[1] + (pz - eye[2]) * forward[2];

    // 1. Prefer exact visible equilibrium landmark if grabbed within 28 px
    if (fixedPoints && fixedPoints.length >= 4) {
      let bestDist2 = 28 * 28;
      let bestZ: number | null = null;
      const nFp = Math.floor(fixedPoints.length / 4);
      for (let i = 0; i < nFp; i++) {
        const px = fixedPoints[i * 4];
        const py = fixedPoints[i * 4 + 1];
        const pz = fixedPoints[i * 4 + 2];
        const sc = this.projectToScreen([px, py, pz], mvp, width, height);
        if (!sc) continue;
        const d2 = (sc[0] - lx) * (sc[0] - lx) + (sc[1] - ly) * (sc[1] - ly);
        const z = camDepth(px, py, pz);
        if (z > 0.05 && d2 <= bestDist2) {
          bestDist2 = d2;
          bestZ = z;
        }
      }
      if (bestZ !== null) {
        return Math.max(0.12, Math.min(Math.max(this.distance * 1.5, 16.0), bestZ));
      }
    }

    // 2. Otherwise inspect resident 3D probe samples within 24 px of grab point
    if (probeSamples && probeCount > 0) {
      const hitDepths: number[] = [];
      const r2 = 24 * 24;
      const n = Math.min(probeCount, Math.floor(probeSamples.length / 4));
      for (let i = 0; i < n; i++) {
        const px = probeSamples[i * 4];
        const py = probeSamples[i * 4 + 1];
        const pz = probeSamples[i * 4 + 2];
        const sc = this.projectToScreen([px, py, pz], mvp, width, height);
        if (!sc) continue;
        const d2 = (sc[0] - lx) * (sc[0] - lx) + (sc[1] - ly) * (sc[1] - ly);
        if (d2 <= r2) {
          const z = camDepth(px, py, pz);
          if (z > 0.05) hitDepths.push(z);
        }
      }
      if (hitDepths.length >= 3) {
        hitDepths.sort((a, b) => a - b);
        // 20th-percentile near surface rejects stray outliers while locking foreground lobes
        const zNear = hitDepths[Math.floor(hitDepths.length * 0.2)];
        return Math.max(0.12, Math.min(Math.max(this.distance * 1.5, 16.0), zNear));
      }
    }

    return this.distance;
  }

  /**
   * Exact screen-basis pan: drags the scene 1:1 with the pointer on screen from ANY angle,
   * including straight overhead or upside-down. When `panDepth` matches a grabbed foreground
   * landmark's camera depth, that landmark stays locked 1:1 under the pointer!
   */
  pan(dx: number, dy: number, viewportHeight = 720, panDepth?: number): void {
    if (dx === 0 && dy === 0) return;
    if (this.mode === "2d") {
      this.orbit(dx, dy, viewportHeight, viewportHeight);
      return;
    }
    this.stopInertia();
    const { right, up } = this.rotationBasis();
    const depth =
      panDepth !== undefined && Number.isFinite(panDepth) && panDepth > 0.05
        ? panDepth
        : this.distance;
    const worldPerPx =
      (2.0 * depth * Math.tan(this.fovY * 0.5)) / Math.max(viewportHeight, 1);
    const moveX = -dx * worldPerPx;
    const moveY = dy * worldPerPx;
    this.target[0] += right[0] * moveX + up[0] * moveY;
    this.target[1] += right[1] * moveX + up[1] * moveY;
    this.target[2] += right[2] * moveX + up[2] * moveY;
  }

  /**
   * Smooth zoom / dolly:
   * - In 2D mode: exact f64 cursor-anchored zoom up to 50,000x.
   * - In 3D mode: exact cursor-anchored dolly on the target plane (keeps inspected point locked under cursor!).
   */
  zoom(factor: number, ndcX = 0, ndcY = 0, aspect = 1): void {
    if (!Number.isFinite(factor) || factor <= 0 || Math.abs(factor - 1) < 1e-7) return;
    const safeAspect = Math.max(aspect, 0.1);
    if (this.mode === "3d") {
      const prevDist = this.distance;
      const nextDist = Math.max(0.18, Math.min(16.0, prevDist * factor));
      const deltaDist = prevDist - nextDist;
      if (Math.abs(deltaDist) > 1e-7 && (Math.abs(ndcX) > 1e-4 || Math.abs(ndcY) > 1e-4)) {
        // Exact target-plane ray anchor: keeps the point at (ndcX, ndcY) stationary across repeated zooms
        const { right, up } = this.rotationBasis();
        const halfH = Math.tan(this.fovY * 0.5);
        const shiftX = ndcX * halfH * safeAspect * deltaDist;
        const shiftY = ndcY * halfH * deltaDist;
        this.target[0] += right[0] * shiftX + up[0] * shiftY;
        this.target[1] += right[1] * shiftX + up[1] * shiftY;
        this.target[2] += right[2] * shiftX + up[2] * shiftY;
      }
      this.distance = nextDist;
    } else {
      const worldX = this.center2d[0] + (ndcX * safeAspect) / this.zoom2d;
      const worldY = this.center2d[1] + ndcY / this.zoom2d;
      this.zoom2d = Math.max(0.25, Math.min(50000.0, this.zoom2d / factor));
      this.center2d[0] = worldX - (ndcX * safeAspect) / this.zoom2d;
      this.center2d[1] = worldY - ndcY / this.zoom2d;
    }
  }

  /**
   * Advance smooth inertial damping after user releases drag.
   * While dragging is still active, decays stored velocity rapidly so holding still
   * before releasing never causes an unexpected post-release rotation!
   * Returns true if the camera moved this frame (caller should reproject).
   */
  stepDamping(dtSec: number, isDragging: boolean): boolean {
    if (this.mode !== "3d") {
      return false;
    }
    const safeDt = Math.max(0, Math.min(0.05, dtSec));
    if (isDragging) {
      if (this.spinSpeed > 0) {
        this.spinSpeed *= Math.exp(-24.0 * safeDt);
        if (this.spinSpeed < 0.05) this.spinSpeed = 0;
      }
      return false;
    }
    let moved = false;

    if (this.spinSpeed > 0.015) {
      const stepAngle = this.spinSpeed * safeDt;
      const dq = quatFromAxisAngle(this.spinAxis, stepAngle);
      this.orientation = quatNormalize(quatMul(dq, this.orientation));
      // Exponential decay (~0.18s glide)
      this.spinSpeed *= Math.exp(-9.5 * safeDt);
      if (this.spinSpeed <= 0.015) this.spinSpeed = 0;
      moved = true;
    } else {
      this.spinSpeed = 0;
    }

    if (Math.abs(this.zoomVel) > 0.005) {
      this.distance = Math.max(0.18, Math.min(16.0, this.distance * Math.exp(this.zoomVel * safeDt)));
      this.zoomVel *= Math.exp(-12.0 * safeDt);
      moved = true;
    } else {
      this.zoomVel = 0;
    }

    return moved;
  }

  /**
   * Return exact orthonormal 3D camera basis vectors in world space:
   * - `right`: screen +X (right)
   * - `up`: screen +Y (up)
   * - `forward`: into screen (-camera Z)
   */
  rotationBasis(): {
    right: [number, number, number];
    up: [number, number, number];
    forward: [number, number, number];
  } {
    const right = quatRotateVec(this.orientation, [1, 0, 0]);
    const up = quatRotateVec(this.orientation, [0, 1, 0]);
    const back = quatRotateVec(this.orientation, [0, 0, 1]);
    return {
      right,
      up,
      forward: [-back[0], -back[1], -back[2]],
    };
  }

  /**
   * Current elevation angle in [-pi/2, +pi/2] relative to the XY horizontal plane.
   * Works cleanly for any quaternion pose (including upside-down) for the Edge-On mastery goal.
   */
  elevationRad(): number {
    const { forward } = this.rotationBasis();
    return Math.asin(Math.max(-1, Math.min(1, -forward[2])));
  }

  /**
   * Build column-major 4x4 MVP matrix for WebGPU (depth in [0, 1]).
   * In 2D mode, `ringOrigin2d` is the f64 origin subtracted by WASM before packing f32 points;
   * residual translation `(ringOrigin2d - center2d)` is applied in GPU clip space so panning
   * NEVER needs to wipe the 524k GPU ring buffer!
   */
  buildMatrix(
    aspect: number,
    centered2d = false,
    ringOrigin2d: [number, number] = [0, 0]
  ): Float32Array {
    const safeAspect = Math.max(aspect, 0.1);
    if (this.mode === "2d") {
      const sx = this.zoom2d / safeAspect;
      const sy = this.zoom2d;
      const offsetX = centered2d ? ringOrigin2d[0] - this.center2d[0] : -this.center2d[0];
      const offsetY = centered2d ? ringOrigin2d[1] - this.center2d[1] : -this.center2d[1];
      const tx = offsetX * sx;
      const ty = offsetY * sy;
      return new Float32Array([
        sx, 0, 0, 0,
        0, sy, 0, 0,
        0, 0, 0.1, 0,
        tx, ty, 0.5, 1,
      ]);
    }

    const { right, up, forward } = this.rotationBasis();
    const eye: [number, number, number] = [
      this.target[0] - forward[0] * this.distance,
      this.target[1] - forward[1] * this.distance,
      this.target[2] - forward[2] * this.distance,
    ];
    const view = new Float32Array([
      right[0], up[0], -forward[0], 0,
      right[1], up[1], -forward[1], 0,
      right[2], up[2], -forward[2], 0,
      -(right[0] * eye[0] + right[1] * eye[1] + right[2] * eye[2]),
      -(up[0] * eye[0] + up[1] * eye[1] + up[2] * eye[2]),
      forward[0] * eye[0] + forward[1] * eye[1] + forward[2] * eye[2],
      1,
    ]);
    const proj = perspectiveWebGPU(this.fovY, safeAspect, 0.02, 50.0);
    return mulMat4(proj, view);
  }

  /** Project a 3D normalized world point into pixel coordinates (returns null if behind camera). */
  projectToScreen(
    p: [number, number, number],
    mvp: Float32Array,
    width: number,
    height: number
  ): [number, number] | null {
    const x = mvp[0] * p[0] + mvp[4] * p[1] + mvp[8] * p[2] + mvp[12];
    const y = mvp[1] * p[0] + mvp[5] * p[1] + mvp[9] * p[2] + mvp[13];
    const z = mvp[2] * p[0] + mvp[6] * p[1] + mvp[10] * p[2] + mvp[14];
    const w = mvp[3] * p[0] + mvp[7] * p[1] + mvp[11] * p[2] + mvp[15];
    if (w <= 1e-5 || z < 0 || z > w) return null;
    const ndcX = x / w;
    const ndcY = y / w;
    return [(ndcX * 0.5 + 0.5) * width, (0.5 - ndcY * 0.5) * height];
  }

  /**
   * Clip a 3D convex polygon in homogeneous clip space against WebGPU depth planes
   * (z >= 0 and z <= w, w > 1e-5) so zooming inside the attractor never makes
   * the Poincare section plane disappear when a single corner passes behind the camera.
   */
  clipPolygonToScreen(
    corners: [number, number, number][],
    mvp: Float32Array,
    width: number,
    height: number
  ): [number, number][] {
    let poly: [number, number, number, number][] = corners.map((p) => [
      mvp[0] * p[0] + mvp[4] * p[1] + mvp[8] * p[2] + mvp[12],
      mvp[1] * p[0] + mvp[5] * p[1] + mvp[9] * p[2] + mvp[13],
      mvp[2] * p[0] + mvp[6] * p[1] + mvp[10] * p[2] + mvp[14],
      mvp[3] * p[0] + mvp[7] * p[1] + mvp[11] * p[2] + mvp[15],
    ]);

    poly = clipHalfSpace(poly, (v) => v[2]);
    poly = clipHalfSpace(poly, (v) => v[3] - v[2]);
    poly = clipHalfSpace(poly, (v) => v[3] - 1e-5);

    if (poly.length < 3) return [];
    return poly.map(([x, y, , w]) => [((x / w) * 0.5 + 0.5) * width, (0.5 - (y / w) * 0.5) * height]);
  }
}

// --- Pure Quaternion & Matrix Math ---

/** Construct camera orientation quaternion from Z-up spherical (yaw, pitch) matching lookAtZUp. */
export function quatFromYawPitch(yaw: number, pitch: number): Quat {
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);

  // Camera back (+Z_cam) points from target to eye: (cp*sy, cp*cy, sp)
  const bx = cp * sy;
  const by = cp * cy;
  const bz = sp;

  // Forward = -back; right = normalize(forward x (0,0,1)) = (-by, bx, 0) / hypot
  let rx = -by;
  let ry = bx;
  let rz = 0;
  const rl = Math.hypot(rx, ry);
  if (rl < 1e-7) {
    rx = Math.cos(yaw);
    ry = -Math.sin(yaw);
  } else {
    rx /= rl;
    ry /= rl;
  }

  // Up = back x right (so right x up = back, right-handed basis)
  const ux = by * rz - bz * ry;
  const uy = bz * rx - bx * rz;
  const uz = bx * ry - by * rx;

  return quatFromBasis([rx, ry, rz], [ux, uy, uz], [bx, by, bz]);
}

function quatFromBasis(
  r: [number, number, number],
  u: [number, number, number],
  b: [number, number, number]
): Quat {
  // Columns of rotation matrix M are [r, u, b]
  const m00 = r[0], m01 = u[0], m02 = b[0];
  const m10 = r[1], m11 = u[1], m12 = b[1];
  const m20 = r[2], m21 = u[2], m22 = b[2];
  const trace = m00 + m11 + m22;
  let x: number, y: number, z: number, w: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    w = 0.25 * s;
    x = (m21 - m12) / s;
    y = (m02 - m20) / s;
    z = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
    w = (m21 - m12) / s;
    x = 0.25 * s;
    y = (m01 + m10) / s;
    z = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
    w = (m02 - m20) / s;
    x = (m01 + m10) / s;
    y = 0.25 * s;
    z = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
    w = (m10 - m01) / s;
    x = (m02 + m20) / s;
    y = (m12 + m21) / s;
    z = 0.25 * s;
  }
  return quatNormalize([x, y, z, w]);
}

export function quatFromAxisAngle(axis: [number, number, number], angle: number): Quat {
  const half = angle * 0.5;
  const s = Math.sin(half);
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(half)];
}

export function quatMul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatNormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

export function quatRotateVec(q: Quat, v: [number, number, number]): [number, number, number] {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function clipHalfSpace(
  poly: [number, number, number, number][],
  evalDist: (v: [number, number, number, number]) => number
): [number, number, number, number][] {
  if (poly.length === 0) return [];
  const out: [number, number, number, number][] = [];
  let prev = poly[poly.length - 1];
  let prevD = evalDist(prev);
  for (const curr of poly) {
    const currD = evalDist(curr);
    const prevIn = prevD >= 0;
    const currIn = currD >= 0;
    if (prevIn !== currIn) {
      const denom = prevD - currD;
      const t = Math.abs(denom) > 1e-12 ? prevD / denom : 0;
      out.push([
        prev[0] + t * (curr[0] - prev[0]),
        prev[1] + t * (curr[1] - prev[1]),
        prev[2] + t * (curr[2] - prev[2]),
        prev[3] + t * (curr[3] - prev[3]),
      ]);
    }
    if (currIn) {
      out.push(curr);
    }
    prev = curr;
    prevD = currD;
  }
  return out;
}

function perspectiveWebGPU(fovY: number, aspect: number, near: number, far: number): Float32Array {
  const f = 1.0 / Math.tan(fovY * 0.5);
  const nf = 1.0 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, far * nf, -1,
    0, 0, far * near * nf, 0,
  ]);
}

export function mulMat4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[0 * 4 + r] * b[c * 4 + 0] +
        a[1 * 4 + r] * b[c * 4 + 1] +
        a[2 * 4 + r] * b[c * 4 + 2] +
        a[3 * 4 + r] * b[c * 4 + 3];
    }
  }
  return out;
}
