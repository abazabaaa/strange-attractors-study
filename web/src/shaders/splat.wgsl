// Compute-shader exact integer histogram splatting into a linear storage buffer.
// Each pixel stores 4 atomic<u32> words: [r_sum_q8, g_sum_q8, b_sum_q8, hit_count].
// Eliminates rgba16float rounding stalls (which freeze at ~2,799 hits) and hue drift,
// supporting >16 million exact hits per pixel on every WebGPU device.

struct SplatUniforms {
  mvp: mat4x4<f32>,
  // x: width, y: height, z: palette_id, w: point_count
  dims: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: SplatUniforms;
@group(0) @binding(1) var<storage, read> points: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> hist: array<atomic<u32>>;

fn palette_color(t_in: f32, pid: f32) -> vec3<f32> {
  let t = clamp(t_in, 0.0, 1.0);
  if (pid < 0.5) {
    // Lorenz: deep azure <-> cyan <-> warm amber-coral
    let c0 = vec3<f32>(0.05, 0.34, 0.92);
    let c1 = vec3<f32>(0.08, 0.78, 0.85);
    let c2 = vec3<f32>(0.98, 0.56, 0.14);
    let c3 = vec3<f32>(0.96, 0.24, 0.30);
    if (t < 0.35) {
      return mix(c0, c1, t / 0.35);
    } else if (t < 0.68) {
      return mix(c1, c2, (t - 0.35) / 0.33);
    }
    return mix(c2, c3, (t - 0.68) / 0.32);
  } else if (pid < 1.5) {
    // Rossler: indigo <-> teal <-> luminous gold-magenta
    let c0 = vec3<f32>(0.10, 0.22, 0.86);
    let c1 = vec3<f32>(0.06, 0.74, 0.76);
    let c2 = vec3<f32>(0.96, 0.72, 0.14);
    let c3 = vec3<f32>(0.98, 0.22, 0.52);
    if (t < 0.4) {
      return mix(c0, c1, t / 0.4);
    } else if (t < 0.75) {
      return mix(c1, c2, (t - 0.4) / 0.35);
    }
    return mix(c2, c3, (t - 0.75) / 0.25);
  } else {
    // Henon: violet <-> electric cyan <-> warm ivory-gold
    let c0 = vec3<f32>(0.36, 0.16, 0.92);
    let c1 = vec3<f32>(0.08, 0.76, 0.96);
    let c2 = vec3<f32>(0.98, 0.78, 0.26);
    if (t < 0.55) {
      return mix(c0, c1, t / 0.55);
    }
    return mix(c1, c2, (t - 0.55) / 0.45);
  }
}

@compute @workgroup_size(128)
fn cs_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let count = u32(u.dims.w);
  let i = gid.x;
  if (i >= count) {
    return;
  }

  let pm = points[i];
  let clip = u.mvp * vec4<f32>(pm.xyz, 1.0);
  if (clip.w <= 1e-5 || clip.z < 0.0 || clip.z > clip.w) {
    return;
  }
  let ndc = clip.xy / clip.w;
  if (ndc.x < -1.0 || ndc.x > 1.0 || ndc.y < -1.0 || ndc.y > 1.0) {
    return;
  }

  let w = u32(u.dims.x);
  let h = u32(u.dims.y);
  let px = u32(clamp((ndc.x * 0.5 + 0.5) * u.dims.x, 0.0, u.dims.x - 1.0));
  let py = u32(clamp((0.5 - ndc.y * 0.5) * u.dims.y, 0.0, u.dims.y - 1.0));
  let base = (py * w + px) * 4u;

  let col = palette_color(pm.w, u.dims.z);
  atomicAdd(&hist[base + 0u], u32(clamp(col.r, 0.0, 1.0) * 256.0 + 0.5));
  atomicAdd(&hist[base + 1u], u32(clamp(col.g, 0.0, 1.0) * 256.0 + 0.5));
  atomicAdd(&hist[base + 2u], u32(clamp(col.b, 0.0, 1.0) * 256.0 + 0.5));
  atomicAdd(&hist[base + 3u], 1u);
}
