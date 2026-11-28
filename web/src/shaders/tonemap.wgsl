// Final fullscreen HDR composite: full-res linear rgba16float density field +
// bilinearly upsampled optical bloom + AgX-inspired Display P3 tone mapping +
// static interleaved-gradient dither.

struct ToneUniforms {
  // x: bloom_strength, y: width, z: height, w: unused
  params: vec4<f32>,
};

@group(0) @binding(0) var hdr_tex: texture_2d<f32>;
@group(0) @binding(1) var bloom_tex: texture_2d<f32>;
@group(0) @binding(2) var bloom_sampler: sampler;
@group(0) @binding(3) var<uniform> tone: ToneUniforms;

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
  let dims = vec2<i32>(textureDimensions(hdr_tex));
  let px = clamp(vec2<i32>(in.pos.xy), vec2<i32>(0), dims - vec2<i32>(1));
  let uv = (vec2<f32>(px) + vec2<f32>(0.5)) / vec2<f32>(dims);

  // Deep-observatory subtle radial backdrop
  let centered = uv * 2.0 - 1.0;
  let r2 = dot(centered, centered);
  let bg = vec3<f32>(0.007, 0.010, 0.018) * (1.0 - 0.36 * clamp(r2, 0.0, 1.0));

  let hdr = textureLoad(hdr_tex, px, 0).rgb;
  let bloom = textureSampleLevel(bloom_tex, bloom_sampler, uv, 0.0).rgb * tone.params.x;
  let combined = hdr + bloom;

  // AgX-inspired soft highlight roll-off: retains chromatic richness through midtones,
  // smoothly rolls caustic peaks toward luminous ivory without RGB channel clipping.
  let luma = dot(combined, vec3<f32>(0.22897, 0.69174, 0.07929));
  let shoulder = luma / (1.0 + luma);
  let highlight_mix = smoothstep(0.65, 2.4, luma) * 0.40;
  let mapped = mix(combined / (1.0 + luma * 0.68), vec3<f32>(shoulder), highlight_mix);

  let linear_out = bg + mapped;
  let encoded = srgb_oetf(clamp(linear_out, vec3<f32>(0.0), vec3<f32>(1.0)));
  let d = ign_dither(in.pos.xy) / 255.0;
  return vec4<f32>(clamp(encoded + vec3<f32>(d), vec3<f32>(0.0), vec3<f32>(1.0)), 1.0);
}
