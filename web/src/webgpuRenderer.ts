// High-resolution WebGPU linear rgba16float HDR density accumulation renderer
// with Display P3 swapchain support and automatic high-DPI Canvas2D fallback.

import splatWgsl from "./shaders/splat.wgsl?raw";
import tonemapWgsl from "./shaders/tonemap.wgsl?raw";

const MAX_POINTS_PER_DRAW = 65536;
const MAX_BACKING_W = 3840;
const MAX_BACKING_H = 2160;

export interface RenderOptions {
  mvp: Float32Array;
  paletteId: number;
  exposure: number;
  gamma: number;
  densityScale: number;
  clearAccum: boolean;
}

export class WebGpuAttractorRenderer {
  private readonly canvas: HTMLCanvasElement;
  private device: GPUDevice | null = null;
  private ctx: GPUCanvasContext | null = null;
  private format: GPUTextureFormat = "bgra8unorm";
  private splatPipeline: GPURenderPipeline | null = null;
  private tonePipeline: GPURenderPipeline | null = null;
  private accumTex: GPUTexture | null = null;
  private accumView: GPUTextureView | null = null;
  private vertexBuf: GPUBuffer | null = null;
  private splatUniformBuf: GPUBuffer | null = null;
  private toneUniformBuf: GPUBuffer | null = null;
  private splatBindGroup: GPUBindGroup | null = null;
  private toneBindGroup: GPUBindGroup | null = null;
  private width = 1;
  private height = 1;
  private needsClear = true;
  private accumulatedPoints = 0;
  private readonly maxAccumPoints = 4_000_000;
  private readonly splatUniformData = new Float32Array(20);
  private readonly toneUniformData = new Float32Array(4);
  public backend: "webgpu" | "canvas2d" = "webgpu";
  private ctx2d: CanvasRenderingContext2D | null = null;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
  }

  async init(): Promise<"webgpu" | "canvas2d"> {
    if (!navigator.gpu) {
      return this.initCanvas2DFallback();
    }
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!adapter) {
      return this.initCanvas2DFallback();
    }
    try {
      this.device = await adapter.requestDevice();
      const ctx = this.canvas.getContext("webgpu");
      if (!ctx) {
        return this.initCanvas2DFallback();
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

      this.vertexBuf = this.device.createBuffer({
        size: MAX_POINTS_PER_DRAW * 16,
        usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
      });
      this.splatUniformBuf = this.device.createBuffer({
        size: 80, // mat4 (64) + vec4 (16)
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      this.toneUniformBuf = this.device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      const splatModule = this.device.createShaderModule({ code: splatWgsl });
      const toneModule = this.device.createShaderModule({ code: tonemapWgsl });

      this.splatPipeline = this.device.createRenderPipeline({
        layout: "auto",
        vertex: {
          module: splatModule,
          entryPoint: "vs_main",
          buffers: [
            {
              arrayStride: 16,
              attributes: [{ shaderLocation: 0, offset: 0, format: "float32x4" }],
            },
          ],
        },
        fragment: {
          module: splatModule,
          entryPoint: "fs_main",
          targets: [
            {
              format: "rgba16float",
              blend: {
                color: { srcFactor: "one", dstFactor: "one", operation: "add" },
                alpha: { srcFactor: "one", dstFactor: "one", operation: "add" },
              },
            },
          ],
        },
        primitive: { topology: "point-list" },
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

      this.splatBindGroup = this.device.createBindGroup({
        layout: this.splatPipeline.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: { buffer: this.splatUniformBuf } }],
      });

      this.resize(this.canvas.clientWidth || 1280, this.canvas.clientHeight || 800);
      this.backend = "webgpu";
      return "webgpu";
    } catch {
      return this.initCanvas2DFallback();
    }
  }

  private initCanvas2DFallback(): "canvas2d" {
    this.backend = "canvas2d";
    this.ctx2d = this.canvas.getContext("2d");
    this.resize(this.canvas.clientWidth || 1280, this.canvas.clientHeight || 800);
    return "canvas2d";
  }

  resize(cssW: number, cssH: number): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.min(MAX_BACKING_W, Math.round(cssW * dpr)));
    const h = Math.max(1, Math.min(MAX_BACKING_H, Math.round(cssH * dpr)));
    if (w === this.width && h === this.height && (this.accumTex || this.backend === "canvas2d")) {
      return;
    }
    this.width = w;
    this.height = h;
    this.canvas.width = w;
    this.canvas.height = h;
    this.needsClear = true;

    if (this.backend === "webgpu" && this.device && this.tonePipeline && this.toneUniformBuf) {
      this.accumTex?.destroy();
      this.accumTex = this.device.createTexture({
        size: [w, h],
        format: "rgba16float",
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.accumView = this.accumTex.createView();
      this.toneBindGroup = this.device.createBindGroup({
        layout: this.tonePipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: this.accumView },
          { binding: 1, resource: { buffer: this.toneUniformBuf } },
        ],
      });
    }
  }

  invalidate(): void {
    this.needsClear = true;
    this.accumulatedPoints = 0;
  }

  getAccumulatedPoints(): number {
    return this.accumulatedPoints;
  }

  render(points: Float32Array, opts: RenderOptions): void {
    const doClear = opts.clearAccum || this.needsClear;
    this.needsClear = false;
    if (doClear) {
      this.accumulatedPoints = 0;
    }

    if (this.backend === "canvas2d") {
      this.renderCanvas2D(points, opts, doClear);
      return;
    }
    if (
      !this.device ||
      !this.ctx ||
      !this.splatPipeline ||
      !this.tonePipeline ||
      !this.accumView ||
      !this.vertexBuf ||
      !this.splatUniformBuf ||
      !this.toneUniformBuf ||
      !this.splatBindGroup ||
      !this.toneBindGroup
    ) {
      return;
    }

    const remainingBudget = Math.max(0, this.maxAccumPoints - this.accumulatedPoints);
    const pointCount = Math.min(Math.floor(points.length / 4), MAX_POINTS_PER_DRAW, remainingBudget);
    if (pointCount > 0) {
      this.device.queue.writeBuffer(
        this.vertexBuf,
        0,
        points.buffer,
        points.byteOffset,
        pointCount * 16
      );
      this.accumulatedPoints += pointCount;
    }

    this.splatUniformData.set(opts.mvp, 0);
    this.splatUniformData[16] = 1.0 / this.width;
    this.splatUniformData[17] = 1.0 / this.height;
    this.splatUniformData[18] = opts.paletteId;
    this.splatUniformData[19] = 0.01; // prevents rgba16float overflow on fixed points
    this.device.queue.writeBuffer(this.splatUniformBuf, 0, this.splatUniformData);

    this.toneUniformData[0] = opts.exposure;
    this.toneUniformData[1] = opts.gamma;
    this.toneUniformData[2] = opts.densityScale;
    this.toneUniformData[3] = 0.0;
    this.device.queue.writeBuffer(this.toneUniformBuf, 0, this.toneUniformData);

    const encoder = this.device.createCommandEncoder();

    // Pass 1: Accumulate new points into linear rgba16float HDR target
    const splatPass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: this.accumView,
          loadOp: doClear ? "clear" : "load",
          storeOp: "store",
          clearValue: { r: 0, g: 0, b: 0, a: 0 },
        },
      ],
    });
    if (pointCount > 0) {
      splatPass.setPipeline(this.splatPipeline);
      splatPass.setBindGroup(0, this.splatBindGroup);
      splatPass.setVertexBuffer(0, this.vertexBuf);
      splatPass.draw(pointCount);
    }
    splatPass.end();

    // Pass 2: Log-density + AgX-style tone mapping to Display P3 swapchain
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

  private renderCanvas2D(points: Float32Array, opts: RenderOptions, clear: boolean): void {
    const ctx = this.ctx2d;
    if (!ctx) return;
    if (clear) {
      ctx.globalCompositeOperation = "source-over";
      ctx.fillStyle = "#080c16";
      ctx.fillRect(0, 0, this.width, this.height);
    }
    const m = opts.mvp;
    const count = Math.floor(points.length / 4);
    ctx.globalCompositeOperation = "lighter";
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
      const sx = (x / w * 0.5 + 0.5) * this.width;
      const sy = (0.5 - y / w * 0.5) * this.height;
      const hue = opts.paletteId === 0 ? 210 - metric * 190 : opts.paletteId === 1 ? 235 - metric * 200 : 265 - metric * 215;
      ctx.fillStyle = `hsla(${hue.toFixed(0)}, 88%, 62%, 0.14)`;
      ctx.fillRect(sx, sy, 1.3, 1.3);
    }
    ctx.globalCompositeOperation = "source-over";
  }
}
