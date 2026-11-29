// High-resolution WebGPU cinematic renderer:
// 1. Persistent 524,288-point GPU ring buffer (zero-flicker 60 FPS camera flights!)
// 2. 2x2 bilinear sub-pixel anti-aliased exact-integer atomic histogram splatting
// 3. Full-res rgba16float HDR resolve + quarter-res soft-knee separable Gaussian bloom
// 4. Display P3 AgX-style tone mapping + device-loss recovery + fresh-canvas Canvas2D fallback

import { CanvasDensityRaster, DENSITY_PALETTES } from "./densityRaster";
import bloomBlurWgsl from "./shaders/bloom_blur.wgsl?raw";
import resolveWgsl from "./shaders/resolve.wgsl?raw";
import splatWgsl from "./shaders/splat.wgsl?raw";
import tonemapWgsl from "./shaders/tonemap.wgsl?raw";

const RING_CAPACITY = 524_288; // 8 MiB persistent GPU point ring buffer
const MAX_POINTS_PER_UPLOAD = 65_536;
const PROBE_RING_CAPACITY = 4_096;
const MAX_BACKING_W = 2560;
const MAX_BACKING_H = 1440;
const TARGET_VISIBLE_POINTS = 3_500_000;
const SUBPIXEL_WEIGHT_SCALE = 256;

/** Pure frustum visibility counter matching splat.wgsl NDC clip bounds [-1,1] x [-1,1] x [0,1]. */
export function countVisibleInFrustum(
  points: Float32Array,
  count: number,
  mvp: Float32Array
): number {
  let visible = 0;
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const px = points[o];
    const py = points[o + 1];
    const pz = points[o + 2];
    const x = mvp[0] * px + mvp[4] * py + mvp[8] * pz + mvp[12];
    const y = mvp[1] * px + mvp[5] * py + mvp[9] * pz + mvp[13];
    const z = mvp[2] * px + mvp[6] * py + mvp[10] * pz + mvp[14];
    const w = mvp[3] * px + mvp[7] * py + mvp[11] * pz + mvp[15];
    if (w <= 1e-5 || z < 0 || z > w) continue;
    const ndcX = x / w;
    const ndcY = y / w;
    if (ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) continue;
    visible++;
  }
  return visible;
}

export interface RenderOptions {
  mvp: Float32Array;
  paletteId: number;
  exposure: number;
  gamma: number;
  densityScale: number;
  clearAccum: boolean;
  /** Reset the persistent 524k ring buffer (use when switching attractors, params, or 2D center). */
  resetRing?: boolean;
  /** Enable subtle 3D atmospheric depth cueing (true in 3D, false in 2D Henon). */
  depthCue?: boolean;
  /** Bloom intensity multiplier (default 0.34). */
  bloomStrength?: number;
}

export class WebGpuAttractorRenderer {
  private canvas: HTMLCanvasElement;
  private device: GPUDevice | null = null;
  private ctx: GPUCanvasContext | null = null;
  private format: GPUTextureFormat = "bgra8unorm";

  private splatPipeline: GPUComputePipeline | null = null;
  private resolvePipeline: GPUComputePipeline | null = null;
  private bloomExtractPipeline: GPUComputePipeline | null = null;
  private bloomBlurPipeline: GPUComputePipeline | null = null;
  private tonePipeline: GPURenderPipeline | null = null;

  private histBuf: GPUBuffer | null = null;
  private ringBuf: GPUBuffer | null = null;
  private splatUniformBuf: GPUBuffer | null = null;
  private resolveUniformBuf: GPUBuffer | null = null;
  private blurHUniformBuf: GPUBuffer | null = null;
  private blurVUniformBuf: GPUBuffer | null = null;
  private toneUniformBuf: GPUBuffer | null = null;

  private hdrTex: GPUTexture | null = null;
  private bloomTexA: GPUTexture | null = null;
  private bloomTexB: GPUTexture | null = null;
  private bloomSampler: GPUSampler | null = null;

  private splatBindGroup: GPUBindGroup | null = null;
  private resolveBindGroup: GPUBindGroup | null = null;
  private bloomExtractBindGroup: GPUBindGroup | null = null;
  private blurHBindGroup: GPUBindGroup | null = null;
  private blurVBindGroup: GPUBindGroup | null = null;
  private toneBindGroup: GPUBindGroup | null = null;

  private width = 1;
  private height = 1;
  private bloomW = 1;
  private bloomH = 1;
  private cssW = 1280;
  private cssH = 800;
  private needsClear = true;
  private visibleAccumPoints = 0;

  // Persistent GPU ring buffer state (mirrored in CPU fallback for Canvas2D)
  private ringHead = 0;
  private ringCount = 0;
  private canvasRaster: CanvasDensityRaster | null = null;
  private fallbackRing: Float32Array | null = null;
  // Compact 4,096-point probe ring to measure in-frustum visible fraction without GPU readback
  private readonly probeRing = new Float32Array(PROBE_RING_CAPACITY * 4);
  private probeHead = 0;
  private probeCount = 0;

  // Pre-allocated uniform staging buffers (zero per-frame GC)
  private readonly splatUniformBufData = new ArrayBuffer(160);
  private readonly splatUniformF32 = new Float32Array(this.splatUniformBufData, 0, 20);
  private readonly splatColors = new Float32Array(this.splatUniformBufData, 96, 16);
  private readonly splatUniformU32 = new Uint32Array(this.splatUniformBufData, 80, 4);
  private readonly resolveUniformData = new Float32Array(8);
  private readonly toneUniformData = new Float32Array(4);

  public backend: "webgpu" | "canvas2d" = "webgpu";
  private ctx2d: CanvasRenderingContext2D | null = null;
  private onBackendChange?: (backend: "webgpu" | "canvas2d") => void;

  constructor(canvas: HTMLCanvasElement, onBackendChange?: (b: "webgpu" | "canvas2d") => void) {
    this.canvas = canvas;
    this.onBackendChange = onBackendChange;
  }

  async init(): Promise<"webgpu" | "canvas2d"> {
    if (!navigator.gpu) {
      return this.initCanvas2DFallback(false);
    }
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!adapter) {
        return this.initCanvas2DFallback(false);
      }
      this.device = await adapter.requestDevice();
      const ctx = this.canvas.getContext("webgpu");
      if (!ctx) {
        return this.initCanvas2DFallback(true);
      }
      this.ctx = ctx;
      this.format = navigator.gpu.getPreferredCanvasFormat();
      const colorSpace: PredefinedColorSpace =
        typeof window !== "undefined" &&
        window.matchMedia &&
        window.matchMedia("(color-gamut: p3)").matches
          ? "display-p3"
          : "srgb";
      this.ctx.configure({
        device: this.device,
        format: this.format,
        alphaMode: "opaque",
        colorSpace,
      });

      this.device.lost.then(() => {
        if (this.backend === "webgpu") {
          this.initCanvas2DFallback(true);
        }
      });

      this.ringBuf = this.device.createBuffer({
        size: RING_CAPACITY * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.splatUniformBuf = this.device.createBuffer({
        size: this.splatUniformBufData.byteLength,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.resolveUniformBuf = this.device.createBuffer({
        size: 32,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.blurHUniformBuf = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.blurVUniformBuf = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.toneUniformBuf = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      this.device.queue.writeBuffer(this.blurHUniformBuf, 0, new Float32Array([1, 0, 1, 0]));
      this.device.queue.writeBuffer(this.blurVUniformBuf, 0, new Float32Array([0, 1, 1, 0]));

      this.bloomSampler = this.device.createSampler({
        magFilter: "linear",
        minFilter: "linear",
        addressModeU: "clamp-to-edge",
        addressModeV: "clamp-to-edge",
      });

      const splatModule = this.device.createShaderModule({ code: splatWgsl });
      const resolveModule = this.device.createShaderModule({ code: resolveWgsl });
      const blurModule = this.device.createShaderModule({ code: bloomBlurWgsl });
      const toneModule = this.device.createShaderModule({ code: tonemapWgsl });

      this.splatPipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: splatModule, entryPoint: "cs_main" },
      });
      this.resolvePipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: resolveModule, entryPoint: "cs_resolve" },
      });
      this.bloomExtractPipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: resolveModule, entryPoint: "cs_bloom_extract" },
      });
      this.bloomBlurPipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: blurModule, entryPoint: "cs_blur" },
      });
      this.tonePipeline = this.device.createRenderPipeline({
        layout: "auto",
        vertex: { module: toneModule, entryPoint: "vs_main" },
        fragment: {
          module: toneModule,
          entryPoint: "fs_main",
          targets: [{ format: this.format }],
        },
        primitive: { topology: "triangle-list" },
      });

      this.backend = "webgpu";
      this.resize(this.canvas.clientWidth || 1280, this.canvas.clientHeight || 800);
      this.onBackendChange?.("webgpu");
      return "webgpu";
    } catch {
      return this.initCanvas2DFallback(true);
    }
  }

  private initCanvas2DFallback(replaceCanvas: boolean): "canvas2d" {
    this.histBuf?.destroy();
    this.hdrTex?.destroy();
    this.bloomTexA?.destroy();
    this.bloomTexB?.destroy();
    this.histBuf = null;
    this.hdrTex = null;
    this.bloomTexA = null;
    this.bloomTexB = null;
    this.device = null;
    this.ctx = null;

    if (replaceCanvas && this.canvas.parentElement) {
      const fresh = document.createElement("canvas");
      fresh.id = this.canvas.id;
      fresh.className = this.canvas.className;
      fresh.style.cssText = this.canvas.style.cssText;
      this.canvas.parentElement.replaceChild(fresh, this.canvas);
      this.canvas = fresh;
    }

    const ctx2d = this.canvas.getContext("2d");
    if (!ctx2d) {
      throw new Error("Neither WebGPU nor 2D canvas context could be acquired");
    }
    this.ctx2d = ctx2d;
    // Zero-hit pixels stay transparent; match the raster's linear-light black level.
    this.canvas.style.backgroundColor = "#141924";
    const prevProbeCount = this.probeCount;
    this.fallbackRing = new Float32Array(65_536 * 4);
    if (prevProbeCount > 0) {
      // Preserve live CPU probe samples across runtime GPU loss so a paused field never blanks!
      this.fallbackRing.set(this.probeRing.subarray(0, prevProbeCount * 4), 0);
      this.ringCount = prevProbeCount;
      this.ringHead = prevProbeCount % 65_536;
    } else {
      this.ringHead = 0;
      this.ringCount = 0;
    }
    this.visibleAccumPoints = 0;
    this.width = 0;
    this.height = 0;
    this.needsClear = true;
    this.backend = "canvas2d";
    this.resize(
      this.cssW || this.canvas.clientWidth || 1280,
      this.cssH || this.canvas.clientHeight || 800
    );
    this.onBackendChange?.("canvas2d");
    return "canvas2d";
  }

  resize(cssW: number, cssH: number): void {
    this.cssW = Math.max(1, cssW);
    this.cssH = Math.max(1, cssH);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.min(MAX_BACKING_W, Math.round(this.cssW * dpr)));
    const h = Math.max(1, Math.min(MAX_BACKING_H, Math.round(this.cssH * dpr)));
    if (w === this.width && h === this.height && (this.histBuf || this.backend === "canvas2d")) {
      return;
    }
    this.width = w;
    this.height = h;
    this.bloomW = Math.max(1, Math.ceil(w / 4));
    this.bloomH = Math.max(1, Math.ceil(h / 4));
    this.canvas.width = w;
    this.canvas.height = h;
    if (this.ctx2d) this.canvasRaster = new CanvasDensityRaster(this.ctx2d.createImageData(w, h));
    this.needsClear = true;
    this.visibleAccumPoints = 0;

    if (
      this.backend === "webgpu" &&
      this.device &&
      this.splatPipeline &&
      this.resolvePipeline &&
      this.bloomExtractPipeline &&
      this.bloomBlurPipeline &&
      this.tonePipeline &&
      this.ringBuf &&
      this.splatUniformBuf &&
      this.resolveUniformBuf &&
      this.blurHUniformBuf &&
      this.blurVUniformBuf &&
      this.toneUniformBuf &&
      this.bloomSampler
    ) {
      this.histBuf?.destroy();
      this.hdrTex?.destroy();
      this.bloomTexA?.destroy();
      this.bloomTexB?.destroy();

      this.histBuf = this.device.createBuffer({
        size: w * h * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.hdrTex = this.device.createTexture({
        size: [w, h],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.bloomTexA = this.device.createTexture({
        size: [this.bloomW, this.bloomH],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.bloomTexB = this.device.createTexture({
        size: [this.bloomW, this.bloomH],
        format: "rgba16float",
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
      });

      const hdrView = this.hdrTex.createView();
      const bloomAView = this.bloomTexA.createView();
      const bloomBView = this.bloomTexB.createView();

      this.splatBindGroup = this.device.createBindGroup({
        layout: this.splatPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.splatUniformBuf } },
          { binding: 1, resource: { buffer: this.ringBuf } },
          { binding: 2, resource: { buffer: this.histBuf } },
        ],
      });
      this.resolveBindGroup = this.device.createBindGroup({
        layout: this.resolvePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.histBuf } },
          { binding: 1, resource: { buffer: this.resolveUniformBuf } },
          { binding: 2, resource: hdrView },
        ],
      });
      this.bloomExtractBindGroup = this.device.createBindGroup({
        layout: this.bloomExtractPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: hdrView },
          { binding: 1, resource: { buffer: this.resolveUniformBuf } },
          { binding: 2, resource: bloomAView },
        ],
      });
      this.blurHBindGroup = this.device.createBindGroup({
        layout: this.bloomBlurPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: bloomAView },
          { binding: 1, resource: { buffer: this.blurHUniformBuf } },
          { binding: 2, resource: bloomBView },
        ],
      });
      this.blurVBindGroup = this.device.createBindGroup({
        layout: this.bloomBlurPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: bloomBView },
          { binding: 1, resource: { buffer: this.blurVUniformBuf } },
          { binding: 2, resource: bloomAView },
        ],
      });
      this.toneBindGroup = this.device.createBindGroup({
        layout: this.tonePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: hdrView },
          { binding: 1, resource: bloomAView },
          { binding: 2, resource: this.bloomSampler },
          { binding: 3, resource: { buffer: this.toneUniformBuf } },
        ],
      });
    }
  }

  resetRing(): void {
    this.ringHead = 0;
    this.ringCount = 0;
    this.probeHead = 0;
    this.probeCount = 0;
    this.needsClear = true;
    this.visibleAccumPoints = 0;
  }

  private recordProbeSamples(points: Float32Array, uploadCount: number): void {
    if (uploadCount <= 0) return;
    const stride = Math.max(1, Math.floor(uploadCount / 256));
    for (let i = 0; i < uploadCount; i += stride) {
      const dst = this.probeHead * 4;
      const src = i * 4;
      this.probeRing[dst] = points[src];
      this.probeRing[dst + 1] = points[src + 1];
      this.probeRing[dst + 2] = points[src + 2];
      this.probeRing[dst + 3] = points[src + 3];
      this.probeHead = (this.probeHead + 1) % PROBE_RING_CAPACITY;
      if (this.probeCount < PROBE_RING_CAPACITY) this.probeCount++;
    }
  }

  invalidate(): void {
    this.needsClear = true;
    this.visibleAccumPoints = 0;
  }

  isConverged(): boolean {
    return !this.needsClear && this.visibleAccumPoints >= TARGET_VISIBLE_POINTS;
  }

  getVisibleAccumulatedPoints(): number {
    return this.visibleAccumPoints;
  }

  getRingPointCount(): number {
    return this.ringCount;
  }

  getProbeSamples(): { data: Float32Array; count: number } {
    return { data: this.probeRing, count: this.probeCount };
  }

  render(points: Float32Array, opts: RenderOptions): void {
    if (opts.resetRing) {
      this.ringHead = 0;
      this.ringCount = 0;
      this.probeHead = 0;
      this.probeCount = 0;
    }
    const doClear = opts.clearAccum || opts.resetRing || this.needsClear;
    this.needsClear = false;
    if (doClear) {
      this.visibleAccumPoints = 0;
    }

    const uploadCount = Math.min(Math.floor(points.length / 4), MAX_POINTS_PER_UPLOAD);
    if (!doClear && this.visibleAccumPoints >= TARGET_VISIBLE_POINTS) {
      return;
    }

    if (uploadCount > 0) {
      this.recordProbeSamples(points, uploadCount);
    }

    if (this.backend === "canvas2d") {
      this.renderCanvas2D(points, uploadCount, opts, doClear);
      return;
    }
    if (
      !this.device ||
      !this.ctx ||
      !this.splatPipeline ||
      !this.resolvePipeline ||
      !this.bloomExtractPipeline ||
      !this.bloomBlurPipeline ||
      !this.tonePipeline ||
      !this.histBuf ||
      !this.ringBuf ||
      !this.splatUniformBuf ||
      !this.resolveUniformBuf ||
      !this.toneUniformBuf ||
      !this.splatBindGroup ||
      !this.resolveBindGroup ||
      !this.bloomExtractBindGroup ||
      !this.blurHBindGroup ||
      !this.blurVBindGroup ||
      !this.toneBindGroup
    ) {
      return;
    }

    // Upload new points into persistent circular GPU ring buffer (handles wrap cleanly)
    const writeStart = this.ringHead;
    if (uploadCount > 0) {
      const firstChunk = Math.min(uploadCount, RING_CAPACITY - this.ringHead);
      this.device.queue.writeBuffer(
        this.ringBuf,
        this.ringHead * 16,
        points.buffer,
        points.byteOffset,
        firstChunk * 16
      );
      if (firstChunk < uploadCount) {
        const secondChunk = uploadCount - firstChunk;
        this.device.queue.writeBuffer(
          this.ringBuf,
          0,
          points.buffer,
          points.byteOffset + firstChunk * 16,
          secondChunk * 16
        );
      }
      this.ringHead = (this.ringHead + uploadCount) % RING_CAPACITY;
      this.ringCount = Math.min(this.ringCount + uploadCount, RING_CAPACITY);
    }

    // On camera move / clear: reproject the ENTIRE resident ring buffer in 1 compute pass
    // (zero flicker 60 FPS orbits!). When stationary: incrementally splat only the new slice.
    const dispatchStart = doClear ? 0 : writeStart;
    const dispatchCount = doClear ? this.ringCount : uploadCount;
    if (doClear) {
      const ratio =
        this.probeCount > 0
          ? countVisibleInFrustum(this.probeRing, this.probeCount, opts.mvp) / this.probeCount
          : 0;
      this.visibleAccumPoints = Math.round(dispatchCount * ratio);
    } else if (uploadCount > 0) {
      this.visibleAccumPoints += countVisibleInFrustum(points, uploadCount, opts.mvp);
    }

    this.splatColors.set(DENSITY_PALETTES[opts.paletteId]);
    this.splatUniformF32.set(opts.mvp, 0);
    this.splatUniformF32[16] = this.width;
    this.splatUniformF32[17] = this.height;
    this.splatUniformF32[18] = opts.paletteId;
    this.splatUniformF32[19] = dispatchCount;
    this.splatUniformU32[0] = dispatchStart;
    this.splatUniformU32[1] = RING_CAPACITY;
    this.splatUniformU32[2] = opts.depthCue === false ? 0 : 1;
    this.splatUniformU32[3] = SUBPIXEL_WEIGHT_SCALE;
    this.device.queue.writeBuffer(this.splatUniformBuf, 0, this.splatUniformBufData);

    this.resolveUniformData[0] = opts.exposure;
    this.resolveUniformData[1] = opts.gamma;
    this.resolveUniformData[2] = opts.densityScale;
    this.resolveUniformData[3] = this.width;
    this.resolveUniformData[4] = this.height;
    this.resolveUniformData[5] = 0.52; // soft-knee bloom threshold
    this.resolveUniformData[6] = 0.28; // soft-knee width
    this.resolveUniformData[7] = SUBPIXEL_WEIGHT_SCALE;
    this.device.queue.writeBuffer(this.resolveUniformBuf, 0, this.resolveUniformData);

    this.toneUniformData[0] = opts.bloomStrength ?? 0.34;
    this.toneUniformData[1] = this.width;
    this.toneUniformData[2] = this.height;
    this.toneUniformData[3] = 0.0;
    this.device.queue.writeBuffer(this.toneUniformBuf, 0, this.toneUniformData);

    const encoder = this.device.createCommandEncoder();
    if (doClear) {
      encoder.clearBuffer(this.histBuf);
    }

    // Pass 1: 2x2 bilinear sub-pixel atomic splat
    if (dispatchCount > 0) {
      const splatPass = encoder.beginComputePass();
      splatPass.setPipeline(this.splatPipeline);
      splatPass.setBindGroup(0, this.splatBindGroup);
      splatPass.dispatchWorkgroups(Math.ceil(dispatchCount / 128));
      splatPass.end();
    }

    // Pass 2: Resolve histogram -> full-res rgba16float HDR texture
    {
      const pass = encoder.beginComputePass();
      pass.setPipeline(this.resolvePipeline);
      pass.setBindGroup(0, this.resolveBindGroup);
      pass.dispatchWorkgroups(Math.ceil(this.width / 8), Math.ceil(this.height / 8));
      pass.end();
    }

    // Pass 3: Quarter-res soft-knee HDR bloom extract + separable H & V Gaussian blur
    {
      const bwGroups = Math.ceil(this.bloomW / 8);
      const bhGroups = Math.ceil(this.bloomH / 8);

      const extPass = encoder.beginComputePass();
      extPass.setPipeline(this.bloomExtractPipeline);
      extPass.setBindGroup(0, this.bloomExtractBindGroup);
      extPass.dispatchWorkgroups(bwGroups, bhGroups);
      extPass.end();

      const hPass = encoder.beginComputePass();
      hPass.setPipeline(this.bloomBlurPipeline);
      hPass.setBindGroup(0, this.blurHBindGroup);
      hPass.dispatchWorkgroups(bwGroups, bhGroups);
      hPass.end();

      const vPass = encoder.beginComputePass();
      vPass.setPipeline(this.bloomBlurPipeline);
      vPass.setBindGroup(0, this.blurVBindGroup);
      vPass.dispatchWorkgroups(bwGroups, bhGroups);
      vPass.end();
    }

    // Pass 4: Final AgX Display P3 tone mapping + bloom composite
    const swapView = this.ctx.getCurrentTexture().createView();
    const tonePass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: swapView,
          loadOp: "clear",
          storeOp: "store",
          clearValue: { r: 0.007, g: 0.010, b: 0.018, a: 1.0 },
        },
      ],
    });
    tonePass.setPipeline(this.tonePipeline);
    tonePass.setBindGroup(0, this.toneBindGroup);
    tonePass.draw(3);
    tonePass.end();

    this.device.queue.submit([encoder.finish()]);
  }

  private renderCanvas2D(
    points: Float32Array,
    uploadCount: number,
    opts: RenderOptions,
    clear: boolean
  ): void {
    const ctx = this.ctx2d;
    const raster = this.canvasRaster;
    if (!ctx || !raster) return;

    // Maintain a compact CPU ring buffer for zero-blank paused/orbit reprojection in 2D fallback
    if (this.fallbackRing && uploadCount > 0) {
      const cap = this.fallbackRing.length / 4;
      for (let i = 0; i < uploadCount; i++) {
        const dst = this.ringHead * 4;
        const src = i * 4;
        this.fallbackRing[dst] = points[src];
        this.fallbackRing[dst + 1] = points[src + 1];
        this.fallbackRing[dst + 2] = points[src + 2];
        this.fallbackRing[dst + 3] = points[src + 3];
        this.ringHead = (this.ringHead + 1) % cap;
      }
      this.ringCount = Math.min(this.ringCount + uploadCount, cap);
    }

    if (clear) raster.clear();

    const srcBuf = clear && this.fallbackRing ? this.fallbackRing : points;
    const count = clear ? this.ringCount : uploadCount;
    const m = opts.mvp;
    let drawn = 0;
    for (let i = 0; i < count; i++) {
      const px = srcBuf[i * 4];
      const py = srcBuf[i * 4 + 1];
      const pz = srcBuf[i * 4 + 2];
      const metric = srcBuf[i * 4 + 3];
      const x = m[0] * px + m[4] * py + m[8] * pz + m[12];
      const y = m[1] * px + m[5] * py + m[9] * pz + m[13];
      const z = m[2] * px + m[6] * py + m[10] * pz + m[14];
      const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (w <= 1e-5 || z < 0 || z > w) continue;
      const ndcX = x / w;
      const ndcY = y / w;
      if (ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) continue;
      const sx = (ndcX * 0.5 + 0.5) * this.width - 0.5;
      const sy = (0.5 - ndcY * 0.5) * this.height - 0.5;
      const depth = opts.depthCue === false ? 1 : Math.max(0.64, Math.min(1.24, 1.36 - 0.13 * w));
      raster.splat(sx, sy, metric, opts.paletteId, depth);
      drawn++;
    }
    this.visibleAccumPoints += drawn;
    if (clear || drawn > 0) {
      ctx.putImageData(raster.resolve(opts.exposure, opts.gamma, opts.densityScale), 0, 0);
    }
  }
}
