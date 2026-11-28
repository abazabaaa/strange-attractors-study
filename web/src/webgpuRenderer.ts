// High-resolution WebGPU exact-integer atomic histogram renderer with
// log-density + AgX-style Display P3 tone mapping, device-loss recovery,
// and safe fresh-canvas Canvas2D fallback.

import splatWgsl from "./shaders/splat.wgsl?raw";
import tonemapWgsl from "./shaders/tonemap.wgsl?raw";

const MAX_POINTS_PER_DRAW = 65536;
// 2560 x 1440 x 16 bytes = 58.98 MB, safely below WebGPU's 128 MiB default storage binding limit
const MAX_BACKING_W = 2560;
const MAX_BACKING_H = 1440;
const TARGET_VISIBLE_POINTS = 3_500_000;

export interface RenderOptions {
  mvp: Float32Array;
  paletteId: number;
  exposure: number;
  gamma: number;
  densityScale: number;
  clearAccum: boolean;
}

export class WebGpuAttractorRenderer {
  private canvas: HTMLCanvasElement;
  private device: GPUDevice | null = null;
  private ctx: GPUCanvasContext | null = null;
  private format: GPUTextureFormat = "bgra8unorm";
  private splatPipeline: GPUComputePipeline | null = null;
  private tonePipeline: GPURenderPipeline | null = null;
  private histBuf: GPUBuffer | null = null;
  private pointBuf: GPUBuffer | null = null;
  private splatUniformBuf: GPUBuffer | null = null;
  private toneUniformBuf: GPUBuffer | null = null;
  private splatBindGroup: GPUBindGroup | null = null;
  private toneBindGroup: GPUBindGroup | null = null;
  private width = 1;
  private height = 1;
  private cssW = 1280;
  private cssH = 800;
  private needsClear = true;
  private visibleAccumPoints = 0;
  private readonly splatUniformData = new Float32Array(20);
  private readonly toneUniformData = new Float32Array(8);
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

      this.pointBuf = this.device.createBuffer({
        size: MAX_POINTS_PER_DRAW * 16,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.splatUniformBuf = this.device.createBuffer({
        size: 80, // mat4 (64) + vec4 (16)
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.toneUniformBuf = this.device.createBuffer({
        size: 32, // 2 x vec4
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const splatModule = this.device.createShaderModule({ code: splatWgsl });
      const toneModule = this.device.createShaderModule({ code: tonemapWgsl });

      this.splatPipeline = this.device.createComputePipeline({
        layout: "auto",
        compute: { module: splatModule, entryPoint: "cs_main" },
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
    this.histBuf = null;
    this.device = null;
    this.ctx = null;

    // Once getContext("webgpu") has been called on a canvas, getContext("2d") returns null.
    // Swap in a fresh canvas element inside the same parent so 2D fallback always succeeds.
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
    this.backend = "canvas2d";
    this.resize(this.cssW || this.canvas.clientWidth || 1280, this.cssH || this.canvas.clientHeight || 800);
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
    this.canvas.width = w;
    this.canvas.height = h;
    this.needsClear = true;
    this.visibleAccumPoints = 0;

    if (
      this.backend === "webgpu" &&
      this.device &&
      this.splatPipeline &&
      this.tonePipeline &&
      this.pointBuf &&
      this.splatUniformBuf &&
      this.toneUniformBuf
    ) {
      this.histBuf?.destroy();
      const byteSize = w * h * 16;
      this.histBuf = this.device.createBuffer({
        size: byteSize,
        usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
      });
      this.splatBindGroup = this.device.createBindGroup({
        layout: this.splatPipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.splatUniformBuf } },
          { binding: 1, resource: { buffer: this.pointBuf } },
          { binding: 2, resource: { buffer: this.histBuf } },
        ],
      });
      this.toneBindGroup = this.device.createBindGroup({
        layout: this.tonePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: { buffer: this.histBuf } },
          { binding: 1, resource: { buffer: this.toneUniformBuf } },
        ],
      });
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

  render(points: Float32Array, opts: RenderOptions): void {
    const doClear = opts.clearAccum || this.needsClear;
    this.needsClear = false;
    if (doClear) {
      this.visibleAccumPoints = 0;
    }

    const pointCount = Math.min(Math.floor(points.length / 4), MAX_POINTS_PER_DRAW);
    if (!doClear && this.visibleAccumPoints >= TARGET_VISIBLE_POINTS) {
      return;
    }

    if (this.backend === "canvas2d") {
      this.renderCanvas2D(points, pointCount, opts, doClear);
      return;
    }
    if (
      !this.device ||
      !this.ctx ||
      !this.splatPipeline ||
      !this.tonePipeline ||
      !this.histBuf ||
      !this.pointBuf ||
      !this.splatUniformBuf ||
      !this.toneUniformBuf ||
      !this.splatBindGroup ||
      !this.toneBindGroup
    ) {
      return;
    }

    if (pointCount > 0) {
      this.device.queue.writeBuffer(
        this.pointBuf,
        0,
        points.buffer,
        points.byteOffset,
        pointCount * 16
      );
      this.visibleAccumPoints += pointCount;
    }

    this.splatUniformData.set(opts.mvp, 0);
    this.splatUniformData[16] = this.width;
    this.splatUniformData[17] = this.height;
    this.splatUniformData[18] = opts.paletteId;
    this.splatUniformData[19] = pointCount;
    this.device.queue.writeBuffer(this.splatUniformBuf, 0, this.splatUniformData);

    this.toneUniformData[0] = opts.exposure;
    this.toneUniformData[1] = opts.gamma;
    this.toneUniformData[2] = opts.densityScale;
    this.toneUniformData[3] = this.width;
    this.toneUniformData[4] = this.height;
    this.device.queue.writeBuffer(this.toneUniformBuf, 0, this.toneUniformData);

    const encoder = this.device.createCommandEncoder();
    if (doClear) {
      encoder.clearBuffer(this.histBuf);
    }

    if (pointCount > 0) {
      const computePass = encoder.beginComputePass();
      computePass.setPipeline(this.splatPipeline);
      computePass.setBindGroup(0, this.splatBindGroup);
      computePass.dispatchWorkgroups(Math.ceil(pointCount / 128));
      computePass.end();
    }

    const swapView = this.ctx.getCurrentTexture().createView();
    const tonePass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: swapView,
          loadOp: "clear",
          storeOp: "store",
          clearValue: { r: 0.008, g: 0.011, b: 0.019, a: 1.0 },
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
    count: number,
    opts: RenderOptions,
    clear: boolean
  ): void {
    const ctx = this.ctx2d;
    if (!ctx) return;
    if (clear) {
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#080c16";
      ctx.fillRect(0, 0, this.width, this.height);
    }
    const m = opts.mvp;
    ctx.globalCompositeOperation = "lighter";
    let drawn = 0;
    for (let i = 0; i < count; i++) {
      const px = points[i * 4];
      const py = points[i * 4 + 1];
      const pz = points[i * 4 + 2];
      const metric = points[i * 4 + 3];
      const x = m[0] * px + m[4] * py + m[8] * pz + m[12];
      const y = m[1] * px + m[5] * py + m[9] * pz + m[13];
      const z = m[2] * px + m[6] * py + m[10] * pz + m[14];
      const w = m[3] * px + m[7] * py + m[11] * pz + m[15];
      if (w <= 1e-5 || z < 0 || z > w) continue;
      const ndcX = x / w;
      const ndcY = y / w;
      if (ndcX < -1 || ndcX > 1 || ndcY < -1 || ndcY > 1) continue;
      const sx = (ndcX * 0.5 + 0.5) * this.width;
      const sy = (0.5 - ndcY * 0.5) * this.height;
      const hue =
        opts.paletteId === 0
          ? 210 - metric * 190
          : opts.paletteId === 1
            ? 235 - metric * 200
            : 265 - metric * 215;
      ctx.fillStyle = `hsla(${hue.toFixed(0)}, 88%, 62%, 0.14)`;
      ctx.fillRect(sx, sy, 1.3, 1.3);
      drawn++;
    }
    this.visibleAccumPoints += drawn;
    ctx.globalCompositeOperation = "source-over";
  }
}
