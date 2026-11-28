// Compute-shader 2x2 bilinear sub-pixel atomic histogram splatting from a
// persistent 524k-point GPU ring buffer.
// Each pixel stores 4 atomic<u32> words: [r_q8, g_q8, b_q8, weight_q8].
// Supports zero-flicker 60 FPS full-ring reprojection during camera motion AND
// progressive multi-million-point accumulation when stationary.

struct SplatUniforms {
  mvp: mat4x4<f32>,
  // x: width, y: height, z: palette_id, w: point_count
  dims: vec4<f32>,
  // x: ring_start, y: ring_capacity, z: depth_cue_enabled (0 or 1), w: weight_scale
  range: vec4<u32>,
};

@group(0) @binding(0) var<uniform> u: SplatUniforms;
@group(0) @binding(1) var<storage, read> ring_points: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> hist: array<atomic<u32>>;

fn palette_color(t_in: f32, pid: f32) -> vec3<f32> {
  let t = clamp(t_in, 0.0, 1.0);
  if (pid < 0.5) {
    // Lorenz: luminous sapphire <-> electric cyan <-> warm amber-coral
    let c0 = vec3<f32>(0.05, 0.36, 0.96);
    let c1 = vec3<f32>(0.06, 0.82, 0.88);
    let c2 = vec3<f32>(0.99, 0.58, 0.14);
    let c3 = vec3<f32>(0.98, 0.22, 0.34);
    if (t < 0.35) {
      return mix(c0, c1, t / 0.35);
    } else if (t < 0.68) {
      return mix(c1, c2, (t - 0.35) / 0.33);
    }
    return mix(c2, c3, (t - 0.68) / 0.32);
  } else if (pid < 1.5) {
    // Rossler: deep indigo <-> crystalline teal <-> gold <-> magenta fold
    let c0 = vec3<f32>(0.10, 0.24, 0.90);
    let c1 = vec3<f32>(0.05, 0.78, 0.78);
    let c2 = vec3<f32>(0.98, 0.74, 0.14);
    let c3 = vec3<f32>(0.99, 0.22, 0.56);
    if (t < 0.4) {
      return mix(c0, c1, t / 0.4);
    } else if (t < 0.75) {
      return mix(c1, c2, (t - 0.4) / 0.35);
    }
    return mix(c2, c3, (t - 0.75) / 0.25);
  } else {
    // Henon: royal violet <-> cyan <-> luminous champagne-gold
    let c0 = vec3<f32>(0.38, 0.16, 0.96);
    let c1 = vec3<f32>(0.06, 0.80, 0.98);
    let c2 = vec3<f32>(0.99, 0.82, 0.28);
    if (t < 0.55) {
      return mix(c0, c1, t / 0.55);
    }
    return mix(c1, c2, (t - 0.55) / 0.45);
  }
}

fn splat_pixel(px: i32, py: i32, w: i32, h: i32, col: vec3<f32>, wq: u32) {
  if (wq == 0u || px < 0 || py < 0 || px >= w || py >= h) {
    return;
  }
  let base = (u32(py) * u32(w) + u32(px)) * 4u;
  let wf = f32(wq);
  atomicAdd(&hist[base + 0u], u32(clamp(col.r, 0.0, 1.5) * wf + 0.5));
  atomicAdd(&hist[base + 1u], u32(clamp(col.g, 0.0, 1.5) * wf + 0.5));
  atomicAdd(&hist[base + 2u], u32(clamp(col.b, 0.0, 1.5) * wf + 0.5));
  atomicAdd(&hist[base + 3u], wq);
}

@compute @workgroup_size(128)
fn cs_main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let count = u32(u.dims.w);
  let i = gid.x;
  if (i >= count) {
    return;
  }

  let cap = max(u.range.y, 1u);
  let idx = (u.range.x + i) % cap;
  let pm = ring_points[idx];

  let clip = u.mvp * vec4<f32>(pm.xyz, 1.0);
  if (clip.w <= 1e-5 || clip.z < 0.0 || clip.z > clip.w) {
    return;
  }
  let ndc = clip.xy / clip.w;
  if (ndc.x < -1.0 || ndc.x > 1.0 || ndc.y < -1.0 || ndc.y > 1.0) {
    return;
  }

  // Continuous sub-pixel center for 2x2 bilinear anti-aliasing
  let fx = (ndc.x * 0.5 + 0.5) * u.dims.x - 0.5;
  let fy = (0.5 - ndc.y * 0.5) * u.dims.y - 0.5;
  let x0 = i32(floor(fx));
  let y0 = i32(floor(fy));
  let tx = fx - f32(x0);
  let ty = fy - f32(y0);

  let w = i32(u.dims.x);
  let h = i32(u.dims.y);

  // Subtle 3D atmospheric depth cue so near wings read forward of far wings
  let depth_mod = select(1.0, clamp(1.36 - 0.13 * clip.w, 0.64, 1.24), u.range.z > 0u);
  let col = palette_color(pm.w, u.dims.z) * depth_mod;
  let scale = f32(max(u.range.w, 1u));

  let w00 = u32((1.0 - tx) * (1.0 - ty) * scale + 0.5);
  let w10 = u32(tx * (1.0 - ty) * scale + 0.5);
  let w01 = u32((1.0 - tx) * ty * scale + 0.5);
  let w11 = u32(tx * ty * scale + 0.5);

  splat_pixel(x0, y0, w, h, col, w00);
  splat_pixel(x0 + 1, y0, w, h, col, w10);
  splat_pixel(x0, y0 + 1, w, h, col, w01);
  splat_pixel(x0 + 1, y0 + 1, w, h, col, w11);
}
