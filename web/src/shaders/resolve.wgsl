// Compute pass 1: Resolve integer sub-pixel histogram into linear rgba16float HDR texture.
// Compute pass 2: Quarter-resolution 4x4 box downsample + soft-knee HDR bloom extract.

struct ResolveUniforms {
  // x: exposure, y: gamma, z: density_scale, w: width
  params: vec4<f32>,
  // x: height, y: bloom_threshold, z: bloom_knee, w: weight_scale
  extra: vec4<f32>,
};

@group(0) @binding(0) var<storage, read> hist: array<u32>;
@group(0) @binding(1) var<uniform> u: ResolveUniforms;
@group(0) @binding(2) var hdr_out: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_resolve(@builtin(global_invocation_id) gid: vec3<u32>) {
  let w = u32(u.params.w);
  let h = u32(u.extra.x);
  if (gid.x >= w || gid.y >= h) {
    return;
  }

  let base = (gid.y * w + gid.x) * 4u;
  let wq = hist[base + 3u];
  if (wq == 0u) {
    textureStore(hdr_out, vec2<i32>(gid.xy), vec4<f32>(0.0, 0.0, 0.0, 0.0));
    return;
  }

  let weight_scale = max(u.extra.w, 1.0);
  let hits = f32(wq) / weight_scale;
  let avg_rgb = vec3<f32>(
    f32(hist[base + 0u]),
    f32(hist[base + 1u]),
    f32(hist[base + 2u])
  ) / f32(wq);

  let k = max(u.params.z, 0.1);
  let log_d = log(1.0 + hits * k) / log(1.0 + 42.0 * k);
  let intensity = pow(clamp(log_d * u.params.x, 0.0, 4.5), u.params.y);
  let hdr = avg_rgb * intensity;

  textureStore(hdr_out, vec2<i32>(gid.xy), vec4<f32>(hdr, 1.0));
}

// Separate bind group layout for quarter-res soft-knee bloom extraction
@group(0) @binding(0) var hdr_in: texture_2d<f32>;
@group(0) @binding(1) var<uniform> bu: ResolveUniforms;
@group(0) @binding(2) var bloom_out: texture_storage_2d<rgba16float, write>;

@compute @workgroup_size(8, 8)
fn cs_bloom_extract(@builtin(global_invocation_id) gid: vec3<u32>) {
  let out_dims = textureDimensions(bloom_out);
  if (gid.x >= out_dims.x || gid.y >= out_dims.y) {
    return;
  }
  let in_dims = vec2<i32>(textureDimensions(hdr_in));
  let base_xy = vec2<i32>(gid.xy) * 4;

  var sum = vec3<f32>(0.0);
  for (var dy = 0; dy < 4; dy++) {
    for (var dx = 0; dx < 4; dx++) {
      let c = clamp(base_xy + vec2<i32>(dx, dy), vec2<i32>(0), in_dims - vec2<i32>(1));
      sum += textureLoad(hdr_in, c, 0).rgb;
    }
  }
  let avg = sum * (1.0 / 16.0);
  let luma = dot(avg, vec3<f32>(0.22897, 0.69174, 0.07929));
  let thresh = bu.extra.y;
  let knee = max(bu.extra.z, 1e-4);
  let soft = smoothstep(thresh - knee, thresh + knee, luma);
  let bright = avg * soft;

  textureStore(bloom_out, vec2<i32>(gid.xy), vec4<f32>(bright, 1.0));
}
