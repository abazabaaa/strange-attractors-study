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
  // 2D deep fractal pan/zoom state (normalized coordinates)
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
      // Zoom smoothly toward cursor position in 2D fractal space!
      const worldX = this.center2d[0] + (ndcX * aspect) / this.zoom2d;
      const worldY = this.center2d[1] + ndcY / this.zoom2d;
      this.zoom2d = Math.max(0.25, Math.min(50000.0, this.zoom2d / factor));
      this.center2d[0] = worldX - (ndcX * aspect) / this.zoom2d;
      this.center2d[1] = worldY - ndcY / this.zoom2d;
    }
  }

  /** Build column-major 4x4 MVP matrix for WebGPU (depth in [0, 1]). */
  buildMatrix(aspect: number): Float32Array {
    const safeAspect = Math.max(aspect, 0.1);
    if (this.mode === "2d") {
      const sx = this.zoom2d / safeAspect;
      const sy = this.zoom2d;
      const tx = -this.center2d[0] * sx;
      const ty = -this.center2d[1] * sy;
      // Column-major ortho matrix mapping z=0 -> ndc.z = 0.5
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
}

function lookAtZUp(eye: [number, number, number], target: [number, number, number]): Float32Array {
  let fx = target[0] - eye[0];
  let fy = target[1] - eye[1];
  let fz = target[2] - eye[2];
  const fl = Math.hypot(fx, fy, fz) || 1;
  fx /= fl;
  fy /= fl;
  fz /= fl;

  // right = normalize(f x up_z)
  let rx = fy * 1 - fz * 0;
  let ry = fz * 0 - fx * 1;
  let rz = fx * 0 - fy * 0;
  const rl = Math.hypot(rx, ry, rz) || 1;
  rx /= rl;
  ry /= rl;
  rz /= rl;

  // true up = r x f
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
