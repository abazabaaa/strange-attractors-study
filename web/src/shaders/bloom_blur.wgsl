// Separable 9-tap Gaussian blur compute shader for quarter-res HDR optical bloom.

struct BlurUniforms {
  // x: dir_x, y: dir_y, z: radius_scale, w: unused
  dir: vec4<f32>,
};

@group(0) @binding(0) var src_tex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> u: BlurUniforms;
@group(0) @binding(2) var dst_tex: texture_storage_2d<rgba16float, write>;

const WEIGHTS: array<f32, 5> = array<f32, 5>(
  0.22702703,
  0.19459459,
  0.12162162,
  0.05405405,
  0.01621622
);

@compute @workgroup_size(8, 8)
fn cs_blur(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(dst_tex);
  if (gid.x >= dims.x || gid.y >= dims.y) {
    return;
  }
  let max_c = vec2<i32>(dims) - vec2<i32>(1);
  let center = vec2<i32>(gid.xy);
  let step_dir = vec2<i32>(i32(u.dir.x), i32(u.dir.y));

  var acc = textureLoad(src_tex, center, 0).rgb * WEIGHTS[0];
  for (var i = 1; i < 5; i++) {
    let off = step_dir * i;
    let p_pos = clamp(center + off, vec2<i32>(0), max_c);
    let p_neg = clamp(center - off, vec2<i32>(0), max_c);
    acc += (textureLoad(src_tex, p_pos, 0).rgb + textureLoad(src_tex, p_neg, 0).rgb) * WEIGHTS[i];
  }

  textureStore(dst_tex, center, vec4<f32>(acc, 1.0));
}
