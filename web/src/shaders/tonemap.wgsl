// Fullscreen exact-histogram log-density + AgX-inspired Display P3 tone mapper
// with static interleaved-gradient dither.

struct ToneUniforms {
  // x: exposure, y: gamma, z: density_scale, w: width
  params: vec4<f32>,
  // x: height, yzw: unused
  extra: vec4<f32>,
};

@group(0) @binding(0) var<storage, read> hist: array<u32>;
@group(0) @binding(1) var<uniform> tone: ToneUniforms;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  let x = f32((vid << 1u) & 2u) * 2.0 - 1.0;
  let y = f32(vid & 2u) * 2.0 - 1.0;
  out.pos = vec4<f32>(x, y, 0.0, 1.0);
  return out;
}

fn srgb_oetf(c: vec3<f32>) -> vec3<f32> {
  let lo = c * 12.92;
  let hi = 1.055 * pow(max(c, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.4)) - 0.055;
  return select(lo, hi, c > vec3<f32>(0.0031308));
}

fn ign_dither(coord: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(coord, vec2<f32>(0.06711056, 0.00583715)))) - 0.5;
}

@fragment
fn fs_main(in: VsOut) -> @location(0) vec4<f32> {
  let w = u32(max(tone.params.w, 1.0));
  let h = u32(max(tone.extra.x, 1.0));
  let px = min(u32(max(in.pos.x, 0.0)), w - 1u);
  let py = min(u32(max(in.pos.y, 0.0)), h - 1u);
  let base = (py * w + px) * 4u;

  // Deep-observatory radial backdrop
  let uv = vec2<f32>(f32(px) / f32(w), f32(py) / f32(h)) * 2.0 - 1.0;
  let r2 = dot(uv, uv);
  let bg = vec3<f32>(0.008, 0.011, 0.019) * (1.0 - 0.35 * clamp(r2, 0.0, 1.0));

  let hits_u = hist[base + 3u];
  if (hits_u == 0u) {
    let d = ign_dither(in.pos.xy) / 255.0;
    return vec4<f32>(clamp(srgb_oetf(bg) + vec3<f32>(d), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
  }

  let hits = f32(hits_u);
  let avg_rgb = vec3<f32>(
    f32(hist[base + 0u]),
    f32(hist[base + 1u]),
    f32(hist[base + 2u])
  ) / (hits * 256.0);

  let k = max(tone.params.z, 0.1);
  let log_d = log(1.0 + hits * k) / log(1.0 + 48.0 * k);
  let intensity = pow(clamp(log_d * tone.params.x, 0.0, 4.0), tone.params.y);

  // AgX-style soft highlight roll-off
  let hdr = avg_rgb * intensity;
  let luma = dot(hdr, vec3<f32>(0.22897, 0.69174, 0.07929));
  let shoulder = luma / (1.0 + luma);
  let highlight_mix = smoothstep(0.55, 2.2, luma) * 0.42;
  let mapped = mix(hdr / (1.0 + luma * 0.72), vec3<f32>(shoulder), highlight_mix);

  let linear_out = bg + mapped;
  let encoded = srgb_oetf(clamp(linear_out, vec3<f32>(0.0), vec3<f32>(1.0)));
  let d = ign_dither(in.pos.xy) / 255.0;
  return vec4<f32>(clamp(encoded + vec3<f32>(d), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
