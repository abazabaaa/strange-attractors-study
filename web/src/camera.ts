// Smooth 3D spherical orbit/pan/zoom camera AND true 2D deep fractal pan/zoom
// camera (for inspecting Hénon Cantor-set layers down to 1e-4 scale).
// Produces column-major Float32Array(16) matrices matching WebGPU / WGSL NDC [0, 1].

export type CameraMode = "3d" | "2d";

export class StudyCamera {
  mode: CameraMode = "3d";
  // 3D spherical orbit state
  yaw = 0.68;
  pitch = 0.34;
  distance = 2.85;
  target: [number, number, number] = [0, 0, 0];
  fovY = (44 * Math.PI) / 180;
  // 2D deep fractal pan/zoom state (normalized coordinates in f64)
  center2d: [number, number] = [0, 0];
  zoom2d = 1.0;

  reset(mode: CameraMode): void {
    this.mode = mode;
    if (mode === "3d") {
      this.yaw = 0.68;
      this.pitch = 0.34;
      this.distance = 2.85;
      this.target = [0, 0, 0];
    } else {
      this.center2d = [0, 0];
      this.zoom2d = 1.05;
    }
  }

  orbit(dx: number, dy: number, viewportHeight = 720): void {
    if (this.mode === "3d") {
      this.yaw -= dx * 0.0065;
      this.pitch = Math.max(-1.52, Math.min(1.52, this.pitch + dy * 0.0065));
    } else {
      // Exact 1:1 pixel-locked pan in 2D normalized fractal space
      const worldPerPx = 2.0 / Math.max(this.zoom2d * Math.max(viewportHeight, 1), 1e-6);
      this.center2d[0] -= dx * worldPerPx;
      this.center2d[1] += dy * worldPerPx;
    }
  }

  pan(dx: number, dy: number, viewportHeight = 720): void {
    if (this.mode === "2d") {
      this.orbit(dx, dy, viewportHeight);
      return;
    }
    const rightX = Math.cos(this.yaw);
    const rightY = -Math.sin(this.yaw);
    const scale = this.distance * 0.0014;
    this.target[0] -= rightX * dx * scale;
    this.target[1] -= rightY * dx * scale;
    this.target[2] += dy * scale;
  }

  zoom(factor: number, ndcX = 0, ndcY = 0, aspect = 1): void {
    if (this.mode === "3d") {
      this.distance = Math.max(0.15, Math.min(16.0, this.distance * factor));
    } else {
      // Zoom smoothly toward cursor position in 2D fractal space in full f64
      const safeAspect = Math.max(aspect, 0.1);
      const worldX = this.center2d[0] + (ndcX * safeAspect) / this.zoom2d;
      const worldY = this.center2d[1] + ndcY / this.zoom2d;
      this.zoom2d = Math.max(0.25, Math.min(50000.0, this.zoom2d / factor));
      this.center2d[0] = worldX - (ndcX * safeAspect) / this.zoom2d;
      this.center2d[1] = worldY - ndcY / this.zoom2d;
    }
  }

  /**
   * Build column-major 4x4 MVP matrix for WebGPU (depth in [0, 1]).
   * When `centered2d` is true in 2D mode, translation is omitted because WASM
   * already subtracted `center2d` in f64 before packing f32 offsets.
   */
  buildMatrix(aspect: number, centered2d = false): Float32Array {
    const safeAspect = Math.max(aspect, 0.1);
    if (this.mode === "2d") {
      const sx = this.zoom2d / safeAspect;
      const sy = this.zoom2d;
      const tx = centered2d ? 0 : -this.center2d[0] * sx;
      const ty = centered2d ? 0 : -this.center2d[1] * sy;
      return new Float32Array([
        sx, 0, 0, 0,
        0, sy, 0, 0,
        0, 0, 0.1, 0,
        tx, ty, 0.5, 1,
      ]);
    }

    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const eye: [number, number, number] = [
      this.target[0] + this.distance * cp * sy,
      this.target[1] + this.distance * cp * cy,
      this.target[2] + this.distance * sp,
    ];
    const view = lookAtZUp(eye, this.target);
    const proj = perspectiveWebGPU(this.fovY, safeAspect, 0.02, 50.0);
    return mulMat4(proj, view);
  }

  /** Pure 3D rotation basis (right, up) for screen-space orientation triad independent of distance. */
  rotationBasis(): { right: [number, number, number]; up: [number, number, number] } {
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    // forward = normalize(target - eye) = (-cp*sy, -cp*cy, -sp)
    const fx = -cp * sy;
    const fy = -cp * cy;
    const fz = -sp;
    // right = normalize(f x (0,0,1)) = (fy, -fx, 0) / hypot
    const rl = Math.hypot(fy, -fx) || 1;
    const rx = fy / rl;
    const ry = -fx / rl;
    const rz = 0;
    // up = r x f
    const ux = ry * fz - rz * fy;
    const uy = rz * fx - rx * fz;
    const uz = rx * fy - ry * fx;
    return {
      right: [rx, ry, rz],
      up: [ux, uy, uz],
    };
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

    // Clip against near plane (z >= 0), far plane (w - z >= 0), and positive w (w >= 1e-5)
    poly = clipHalfSpace(poly, (v) => v[2]);
    poly = clipHalfSpace(poly, (v) => v[3] - v[2]);
    poly = clipHalfSpace(poly, (v) => v[3] - 1e-5);

    if (poly.length < 3) return [];
    return poly.map(([x, y, , w]) => [(x / w * 0.5 + 0.5) * width, (0.5 - y / w * 0.5) * height]);
  }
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

function lookAtZUp(eye: [number, number, number], target: [number, number, number]): Float32Array {
  let fx = target[0] - eye[0];
  let fy = target[1] - eye[1];
  let fz = target[2] - eye[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;

  let rx = fy;
  let ry = -fx;
  let rz = 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;

  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  return new Float32Array([
    rx, ux, -fx, 0,
    ry, uy, -fy, 0,
    rz, uz, -fz, 0,
    -(rx * eye[0] + ry * eye[1] + rz * eye[2]),
    -(ux * eye[0] + uy * eye[1] + uz * eye[2]),
    fx * eye[0] + fy * eye[1] + fz * eye[2],
    1,
  ]);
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
