// Additive linear HDR rgba16float point-cloud splatting shader.
// Each vertex carries normalized position (x, y, z) and physical metric in [0, 1].
// RGB accumulates weighted linear color; Alpha accumulates exact hit density.

struct Uniforms {
  mvp: mat4x4<f32>,
  // x: point_radius_ndc_x, y: point_radius_ndc_y, z: palette_id, w: weight
  params: vec4<f32>,
};

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VertexIn {
  @location(0) pos_metric: vec4<f32>,
};

struct VertexOut {
  @builtin(position) clip_pos: vec4<f32>,
  @location(0) color: vec3<f32>,
  @location(1) weight: f32,
};

// Perceptually curated linear Display P3 palettes keyed to attractor physics:
// 0 = Lorenz (lobe polarity + altitude: deep azure <-> cyan <-> warm amber-coral)
// 1 = Rossler (base orbit <-> nonlinear z-folding lift: indigo <-> teal <-> luminous gold-magenta)
// 2 = Henon (stretched arms <-> folding apex: violet <-> electric cyan <-> warm ivory-gold)
fn palette_color(t_in: f32, pid: f32) -> vec3<f32> {
  let t = clamp(t_in, 0.0, 1.0);
  if (pid < 0.5) {
    // Lorenz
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
    // Rossler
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
    // Henon
    let c0 = vec3<f32>(0.36, 0.16, 0.92);
    let c1 = vec3<f32>(0.08, 0.76, 0.96);
    let c2 = vec3<f32>(0.98, 0.78, 0.26);
    if (t < 0.55) {
      return mix(c0, c1, t / 0.55);
    }
    return mix(c1, c2, (t - 0.55) / 0.45);
  }
}

@vertex
fn vs_main(in: VertexIn) -> VertexOut {
  var out: VertexOut;
  let pos = vec4<f32>(in.pos_metric.xyz, 1.0);
  out.clip_pos = u.mvp * pos;
  out.color = palette_color(in.pos_metric.w, u.params.z);
  out.weight = u.params.w;
  return out;
}

@fragment
fn fs_main(in: VertexOut) -> @location(0) vec4<f32> {
  return vec4<f32>(in.color * in.weight, in.weight);
}
