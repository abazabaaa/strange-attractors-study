// Fullscreen HDR log-density + AgX-inspired Display P3 tone mapper with static
// interleaved-gradient dither. Preserves both gossamer outer filaments and
// razor-sharp fractal Cantor layers inside dense attractor cores.

struct ToneUniforms {
  // x: exposure, y: gamma, z: density_scale, w: bg_mode
  params: vec4<f32>,
};

@group(0) @binding(0) var accum_tex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> tone: ToneUniforms;

struct VsOut {
  @builtin(position) pos: vec4<f32>,
};

@vertex
fn vs_main(@builtin(vertex_index) vid: u32) -> VsOut {
  var out: VsOut;
  // Fullscreen triangle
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
  let px = vec2<i32>(in.pos.xy);
  let dims = vec2<i32>(textureDimensions(accum_tex));
  let clamped = clamp(px, vec2<i32>(0), dims - vec2<i32>(1));
  let acc = textureLoad(accum_tex, clamped, 0);

  // Subtle deep-observatory radial backdrop
  let uv = (in.pos.xy / vec2<f32>(dims)) * 2.0 - 1.0;
  let r2 = dot(uv, uv);
  let bg = vec3<f32>(0.008, 0.011, 0.019) * (1.0 - 0.35 * clamp(r2, 0.0, 1.0));

  let density = acc.a;
  if (!(density > 1e-6)) {
    let d = ign_dither(in.pos.xy) / 255.0;
    return vec4<f32>(clamp(srgb_oetf(bg) + vec3<f32>(d), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
  }

  // Normalized chromaticity * logarithmic density exposure (prevents muddy white-out).
  // Splat weight is 0.01 per hit to stay safely below rgba16float's 65504 limit even on
  // single-pixel fixed points; scale back to hit-equivalent density here.
  let hits = min(density * 100.0, 1e7);
  let avg_rgb = select(vec3<f32>(1.0), clamp(acc.rgb / density, vec3<f32>(0.0), vec3<f32>(2.0)), density < 60000.0);
  let k = max(tone.params.z, 0.1);
  let log_d = log(1.0 + hits * k) / log(1.0 + 36.0 * k);
  let intensity = pow(clamp(log_d * tone.params.x, 0.0, 4.0), tone.params.y);

  // AgX-style soft highlight roll-off: preserves hue through midtones, gently
  // desaturates only at extreme caustic density peaks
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
