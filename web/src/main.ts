// Minimal PR #2 entrypoint wiring WASM f64 engine + WebGPU exact-histogram HDR
// density renderer + DPR-scaled vector overlay + 3D/2D interactive camera.
// Full interactive study panels (bifurcation, Poincare, Takens, telemetry) land in PR #3.

import "./style.css";
import { StudyCamera } from "./camera";
import { OverlayRenderer } from "./overlayRenderer";
import { AttractorKind, StudyWasmBridge } from "./wasmBridge";
import { WebGpuAttractorRenderer } from "./webgpuRenderer";

const DEFAULTS: Record<AttractorKind, [number, number, number]> = {
  0: [10, 28, 8 / 3],
  1: [0.2, 0.2, 5.7],
  2: [1.4, 0.3, 0],
};

async function boot(): Promise<void> {
  const viewport = document.getElementById("viewport") as HTMLDivElement;
  const gpuCanvas = document.getElementById("gpu-canvas") as HTMLCanvasElement;
  const overlayCanvas = document.getElementById("overlay-canvas") as HTMLCanvasElement;
  const backendBadge = document.getElementById("backend-badge") as HTMLSpanElement;
  const statPoints = document.getElementById("stat-points") as HTMLSpanElement;
  const statLyap = document.getElementById("stat-lyap") as HTMLSpanElement;
  const statDky = document.getElementById("stat-dky") as HTMLSpanElement;

  const gpuRenderer = new WebGpuAttractorRenderer(gpuCanvas, (b) => {
    backendBadge.textContent = b === "webgpu" ? "WebGPU HDR" : "Canvas2D Fallback";
  });
  const [wasm] = await Promise.all([
    StudyWasmBridge.fromUrl("/wasm/attractor_wasm.wasm", 0),
    gpuRenderer.init(),
  ]);

  const overlay = new OverlayRenderer(overlayCanvas);
  const camera = new StudyCamera();
  let kind: AttractorKind = 0;
  let params: [number, number, number] = [...DEFAULTS[0]];
  let clearNext = true;

  function syncView2d(): void {
    if (kind !== 2) return;
    const rect = viewport.getBoundingClientRect();
    const aspect = rect.width / Math.max(rect.height, 1);
    wasm.setView2d(
      camera.center2d[0],
      camera.center2d[1],
      aspect / camera.zoom2d,
      1.0 / camera.zoom2d
    );
  }

  function resizeAll(): void {
    const rect = viewport.getBoundingClientRect();
    gpuRenderer.resize(rect.width, rect.height);
    overlay.resize(rect.width, rect.height);
    syncView2d();
    clearNext = true;
  }
  resizeAll();
  window.addEventListener("resize", resizeAll);

  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.kind) as AttractorKind;
      if (next === kind) return;
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      kind = next;
      params = [...DEFAULTS[kind]];
      wasm.setConfig(kind, params[0], params[1], params[2]);
      camera.reset(kind === 2 ? "2d" : "3d");
      syncView2d();
      clearNext = true;
    });
  });

  let dragging = false;
  let panMode = false;
  let lastX = 0;
  let lastY = 0;
  viewport.addEventListener("contextmenu", (e) => e.preventDefault());
  viewport.addEventListener("pointerdown", (e) => {
    dragging = true;
    panMode = e.button === 2 || e.shiftKey;
    lastX = e.clientX;
    lastY = e.clientY;
    viewport.setPointerCapture(e.pointerId);
  });
  viewport.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    const h = viewport.clientHeight || 720;
    if (panMode) {
      camera.pan(dx, dy, h);
    } else {
      camera.orbit(dx, dy, h);
    }
    syncView2d();
    clearNext = true;
  });
  viewport.addEventListener("pointerup", () => {
    dragging = false;
  });
  viewport.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = viewport.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      const ndcY = 1 - ((e.clientY - rect.top) / Math.max(rect.height, 1)) * 2;
      const aspect = rect.width / Math.max(rect.height, 1);
      const factor = Math.exp(e.deltaY * 0.0014);
      camera.zoom(factor, ndcX, ndcY, aspect);
      syncView2d();
      clearNext = true;
    },
    { passive: false }
  );
  viewport.addEventListener("dblclick", () => {
    camera.reset(kind === 2 ? "2d" : "3d");
    syncView2d();
    clearNext = true;
  });

  function frame(): void {
    const needDensity = clearNext || !gpuRenderer.isConverged();
    const batch = needDensity ? (kind === 2 ? 32000 : 20000) : 0;
    const twinSubsteps = kind === 2 ? 1 : 4;
    wasm.stepBatch(batch, twinSubsteps);

    const rect = viewport.getBoundingClientRect();
    const aspect = rect.width / Math.max(rect.height, 1);
    const mvp = camera.buildMatrix(aspect, kind === 2);

    if (needDensity) {
      const pts = wasm.getPointBatch();
      gpuRenderer.render(pts, {
        mvp,
        paletteId: kind,
        exposure: 1.35,
        gamma: 0.92,
        densityScale: kind === 2 ? 1.8 : 1.0,
        clearAccum: clearNext,
      });
      clearNext = false;
    }

    const twins = wasm.getTwinTrails();
    overlay.render({
      kind,
      mvp,
      camera,
      showTwins: true,
      showFixedPoints: true,
      showPoincarePlane: true,
      takensMode: false,
      twinA: twins.a,
      twinB: twins.b,
      twinCount: twins.count,
      fixedPoints: wasm.getFixedPoints(),
      poincarePlane: wasm.getPoincarePlane(),
      params,
    });

    const tel = wasm.getTelemetry();
    statPoints.textContent = `${(gpuRenderer.getVisibleAccumulatedPoints() / 1e6).toFixed(2)}M visible`;
    statLyap.textContent = `λ₁ = ${Number.isFinite(tel.lambda1) ? tel.lambda1.toFixed(3) : "−∞"}`;
    statDky.textContent = `D_KY = ${tel.kaplanYorkeDim.toFixed(2)}`;

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error("Failed to initialize Strange Attractors Study:", err);
});
