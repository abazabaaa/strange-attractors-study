// Strange Attractors Study Workbench — orchestrates the Rust/WASM f64 engine,
// WebGPU exact-integer HDR density renderer, DPR vector overlays, and the 4
// synchronized analytical panels (Bifurcation + lambda_1, Poincare Section,
// Twin Divergence log10|Delta x|, and 1D x(t) Takens Delay Embedding).

import "./style.css";
import { StudyCamera } from "./camera";
import { OverlayRenderer } from "./overlayRenderer";
import { BifurcationPanel } from "./panels/bifurcationPanel";
import { DivergencePanel } from "./panels/divergencePanel";
import { PoincarePanel } from "./panels/poincarePanel";
import { TakensPanel } from "./panels/takensPanel";
import {
  ATTRACTORS,
  STUDY_LENSES,
  StudyLensId,
  clampParam,
  classifyRegime,
  defaultParamsFor,
} from "./studyConfig";
import { AttractorKind, StudyWasmBridge } from "./wasmBridge";
import { WebGpuAttractorRenderer } from "./webgpuRenderer";

const BIFURC_COLS = 360;
const BIFURC_SAMPLES = 28;

function fmtNum(v: number, digits = 3): string {
  if (!Number.isFinite(v)) return v < 0 ? "−∞" : "+∞";
  return v.toFixed(digits);
}

async function boot(): Promise<void> {
  const viewport = document.getElementById("viewport") as HTMLDivElement;
  const gpuCanvas = document.getElementById("gpu-canvas") as HTMLCanvasElement;
  const overlayCanvas = document.getElementById("overlay-canvas") as HTMLCanvasElement;
  const bifCanvas = document.getElementById("bifurcation-canvas") as HTMLCanvasElement;
  const poincareCanvas = document.getElementById("poincare-canvas") as HTMLCanvasElement;
  const divCanvas = document.getElementById("divergence-canvas") as HTMLCanvasElement;
  const takensCanvas = document.getElementById("takens-canvas") as HTMLCanvasElement;

  const backendBadge = document.getElementById("backend-badge") as HTMLSpanElement;
  const statPoints = document.getElementById("stat-points") as HTMLSpanElement;
  const statLyap = document.getElementById("stat-lyap") as HTMLSpanElement;
  const statDky = document.getElementById("stat-dky") as HTMLSpanElement;

  const lensButtonsRoot = document.getElementById("lens-buttons") as HTMLDivElement;
  const insightCard = document.getElementById("insight-card") as HTMLElement;
  const insightTitle = document.getElementById("insight-title") as HTMLElement;
  const insightBody = document.getElementById("insight-body") as HTMLParagraphElement;
  const insightClose = document.getElementById("insight-close") as HTMLButtonElement;

  const btnModeToggle = document.getElementById("btn-mode-toggle") as HTMLButtonElement;
  const btnPause = document.getElementById("btn-pause") as HTMLButtonElement;
  const btnResetView = document.getElementById("btn-reset-view") as HTMLButtonElement;
  const btnResetParams = document.getElementById("btn-reset-params") as HTMLButtonElement;
  const btnPerturb = document.getElementById("btn-perturb") as HTMLButtonElement;

  const equationsBox = document.getElementById("equations-box") as HTMLDivElement;
  const paramSlidersRoot = document.getElementById("param-sliders") as HTMLDivElement;
  const chkTwins = document.getElementById("chk-twins") as HTMLInputElement;
  const chkFixed = document.getElementById("chk-fixed") as HTMLInputElement;
  const chkPoincare = document.getElementById("chk-poincare") as HTMLInputElement;

  const tauSlider = document.getElementById("tau-slider") as HTMLInputElement;
  const tauReadout = document.getElementById("tau-readout") as HTMLSpanElement;

  const regimeBadge = document.getElementById("regime-badge") as HTMLSpanElement;
  const mL1 = document.getElementById("m-l1") as HTMLSpanElement;
  const mL2 = document.getElementById("m-l2") as HTMLSpanElement;
  const mL3 = document.getElementById("m-l3") as HTMLSpanElement;
  const mDky = document.getElementById("m-dky") as HTMLSpanElement;
  const mSum = document.getElementById("m-sum") as HTMLSpanElement;
  const mTpred = document.getElementById("m-tpred") as HTMLSpanElement;

  const gpuRenderer = new WebGpuAttractorRenderer(gpuCanvas, (b) => {
    backendBadge.textContent = b === "webgpu" ? "WebGPU HDR" : "Canvas2D Fallback";
  });
  const [wasm] = await Promise.all([
    StudyWasmBridge.fromUrl("/wasm/attractor_wasm.wasm", 0),
    gpuRenderer.init(),
  ]);

  const overlay = new OverlayRenderer(overlayCanvas);
  let poincareDirty = true;
  const poincarePanel = new PoincarePanel(poincareCanvas, () => {
    poincareDirty = true;
  });
  const divergencePanel = new DivergencePanel(divCanvas);
  const takensPanel = new TakensPanel(takensCanvas);
  const camera = new StudyCamera();

  let kind: AttractorKind = 0;
  let params: [number, number, number] = defaultParamsFor(0);
  let tau = ATTRACTORS[0].defaultTau;
  let activeLens: StudyLensId = "invariant";
  let takensMode = false;
  let paused = false;
  let clearNext = true;
  let resetRingNext = true;
  let lastView2dCx = 0;
  let lastView2dCy = 0;
  let bifurcRemaining = 0;
  let bifurcDirty = true;
  let panelsDirty = true;
  let lastTakensLen = -1;
  const EMPTY_BATCH = new Float32Array(0);

  const sliderInputs: HTMLInputElement[] = [];
  const sliderReadouts: HTMLSpanElement[] = [];

  function syncView2d(): void {
    if (kind === 2 && !takensMode) {
      const rect = viewport.getBoundingClientRect();
      const aspect = rect.width / Math.max(rect.height, 1);
      if (
        Math.abs(camera.center2d[0] - lastView2dCx) > 1e-12 ||
        Math.abs(camera.center2d[1] - lastView2dCy) > 1e-12
      ) {
        lastView2dCx = camera.center2d[0];
        lastView2dCy = camera.center2d[1];
        resetRingNext = true;
      }
      wasm.setView2d(
        camera.center2d[0],
        camera.center2d[1],
        aspect / camera.zoom2d,
        1.0 / camera.zoom2d
      );
    }
  }

  function startBifurcationSweep(): void {
    wasm.beginBifurcation(BIFURC_COLS, BIFURC_SAMPLES);
    bifurcRemaining = BIFURC_COLS;
    bifurcDirty = true;
  }

  function applyConfig(resetBifurcation: boolean): void {
    wasm.setConfig(kind, params[0], params[1], params[2]);
    wasm.setTakensTau(tau);
    syncView2d();
    lastTakensLen = -1;
    clearNext = true;
    resetRingNext = true;
    panelsDirty = true;
    poincareDirty = true;
    if (resetBifurcation) {
      startBifurcationSweep();
    } else {
      bifurcDirty = true;
    }
  }

  const bifurcationPanel = new BifurcationPanel(bifCanvas, (scrubbed) => {
    const meta = ATTRACTORS[kind];
    const idx = meta.sweptIndex;
    const spec = meta.params[idx];
    const clamped = clampParam(spec, scrubbed);
    params[idx] = clamped;
    if (sliderInputs[idx]) sliderInputs[idx].value = String(clamped);
    if (sliderReadouts[idx]) sliderReadouts[idx].textContent = clamped.toFixed(spec.step < 0.05 ? 3 : 2);
    applyConfig(false);
  });

  function rebuildParameterControls(): void {
    const meta = ATTRACTORS[kind];
    equationsBox.innerHTML = meta.equations.map((eq) => `<div>${eq}</div>`).join("");
    paramSlidersRoot.innerHTML = "";
    sliderInputs.length = 0;
    sliderReadouts.length = 0;

    meta.params.forEach((spec, idx) => {
      const row = document.createElement("div");
      row.className = "slider-row";

      const label = document.createElement("label");
      label.textContent = spec.label;

      const input = document.createElement("input");
      input.type = "range";
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.value = String(params[idx]);

      const readout = document.createElement("span");
      readout.className = "mono-val";
      readout.textContent = params[idx].toFixed(spec.step < 0.05 ? 3 : 2);

      input.addEventListener("input", () => {
        const val = Number(input.value);
        params[idx] = val;
        readout.textContent = val.toFixed(spec.step < 0.05 ? 3 : 2);
        // Swept parameter keeps the cached bifurcation sweep; non-swept fixed params recompute it
        applyConfig(!spec.swept);
      });

      row.append(label, input, readout);
      paramSlidersRoot.appendChild(row);
      sliderInputs.push(input);
      sliderReadouts.push(readout);
    });

    // Update Takens tau range for this attractor
    const [tMin, tMax, tStep] = meta.tauRange;
    tauSlider.min = String(tMin);
    tauSlider.max = String(tMax);
    tauSlider.step = String(tStep);
    tauSlider.value = String(tau);
    tauReadout.textContent = `τ = ${tau.toFixed(tStep >= 1 ? 0 : 3)}`;
  }

  function updateTakensToggleUI(): void {
    btnModeToggle.textContent = takensMode ? "View: Takens Embedding" : "View: True Phase Space";
    btnModeToggle.classList.toggle("active", takensMode);
    camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
    syncView2d();
    lastTakensLen = -1;
    resetRingNext = true;
    clearNext = true;
  }

  function applyLens(lensId: StudyLensId): void {
    const lens = STUDY_LENSES.find((l) => l.id === lensId) ?? STUDY_LENSES[0];
    activeLens = lens.id;
    chkTwins.checked = lens.showTwins;
    chkFixed.checked = lens.showFixedPoints;
    chkPoincare.checked = lens.showPoincarePlane;
    if (takensMode !== lens.takensMode) {
      takensMode = lens.takensMode;
      updateTakensToggleUI();
    }
    if (lens.showTwins) {
      wasm.resetTwin(1e-6);
    }
    insightTitle.textContent = lens.headline;
    insightBody.textContent = lens.body;
    insightCard.classList.remove("collapsed");

    lensButtonsRoot.querySelectorAll<HTMLButtonElement>(".lens-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.lens === activeLens);
    });
  }

  // Render Study Lens buttons
  STUDY_LENSES.forEach((lens) => {
    const btn = document.createElement("button");
    btn.className = "lens-btn";
    btn.dataset.lens = lens.id;
    btn.textContent = lens.label;
    btn.addEventListener("click", () => applyLens(lens.id));
    lensButtonsRoot.appendChild(btn);
  });

  insightClose.addEventListener("click", () => {
    insightCard.classList.toggle("collapsed");
  });

  btnModeToggle.addEventListener("click", () => {
    takensMode = !takensMode;
    updateTakensToggleUI();
  });

  btnPause.addEventListener("click", () => {
    paused = !paused;
    btnPause.textContent = paused ? "Resume" : "Pause";
    btnPause.classList.toggle("active", paused);
  });

  btnResetView.addEventListener("click", () => {
    camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
    poincarePanel.resetView();
    syncView2d();
    clearNext = true;
  });

  btnResetParams.addEventListener("click", () => {
    params = defaultParamsFor(kind);
    tau = ATTRACTORS[kind].defaultTau;
    rebuildParameterControls();
    applyConfig(true);
  });

  btnPerturb.addEventListener("click", () => {
    chkTwins.checked = true;
    wasm.resetTwin(1e-6);
  });

  tauSlider.addEventListener("input", () => {
    const meta = ATTRACTORS[kind];
    tau = Number(tauSlider.value);
    tauReadout.textContent = `τ = ${tau.toFixed(meta.tauRange[2] >= 1 ? 0 : 3)}`;
    wasm.setTakensTau(tau);
    lastTakensLen = -1;
    panelsDirty = true;
    if (takensMode) clearNext = true;
  });

  // Attractor tabs
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.kind) as AttractorKind;
      if (next === kind) return;
      document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      kind = next;
      params = defaultParamsFor(kind);
      tau = ATTRACTORS[kind].defaultTau;
      rebuildParameterControls();
      poincarePanel.resetView();
      camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
      applyConfig(true);
    });
  });

  // Viewport camera interactions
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
    if (panMode) camera.pan(dx, dy, h);
    else camera.orbit(dx, dy, h);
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
      camera.zoom(Math.exp(e.deltaY * 0.0014), ndcX, ndcY, aspect);
      syncView2d();
      clearNext = true;
    },
    { passive: false }
  );
  viewport.addEventListener("dblclick", () => {
    camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
    syncView2d();
    clearNext = true;
  });

  function resizeAll(): void {
    const vRect = viewport.getBoundingClientRect();
    gpuRenderer.resize(vRect.width, vRect.height);
    overlay.resize(vRect.width, vRect.height);

    const bRect = bifCanvas.getBoundingClientRect();
    bifurcationPanel.resize(bRect.width, bRect.height);

    const pRect = poincareCanvas.getBoundingClientRect();
    poincarePanel.resize(pRect.width, pRect.height);

    const dRect = divCanvas.getBoundingClientRect();
    divergencePanel.resize(dRect.width, dRect.height);

    const tRect = takensCanvas.getBoundingClientRect();
    takensPanel.resize(tRect.width, tRect.height);

    syncView2d();
    clearNext = true;
    bifurcDirty = true;
  }

  rebuildParameterControls();
  wasm.setTakensTau(tau);
  applyLens("invariant");
  resizeAll();
  startBifurcationSweep();
  window.addEventListener("resize", resizeAll);

  let frameCounter = 0;

  function frame(): void {
    frameCounter++;

    // Advance incremental bifurcation sweep smoothly without blocking UI
    if (bifurcRemaining > 0) {
      bifurcRemaining = wasm.stepBifurcation(6);
      bifurcDirty = true;
    }

    const centered2d = kind === 2 && !takensMode;
    const needDensity = !paused && (clearNext || resetRingNext || !gpuRenderer.isConverged());
    let steppedBatch = false;

    if (!paused) {
      const batch = needDensity || takensMode ? (kind === 2 ? 28000 : 18000) : 0;
      const twinSubsteps = chkTwins.checked ? (kind === 2 ? 1 : 4) : 0;
      wasm.stepBatch(batch, twinSubsteps);
      steppedBatch = batch > 0;
      panelsDirty = true;
      poincareDirty = true;
    }

    const rect = viewport.getBoundingClientRect();
    const aspect = rect.width / Math.max(rect.height, 1);
    const mvp = camera.buildMatrix(aspect, centered2d);

    if (takensMode) {
      const takensPts = wasm.getTakensPoints();
      if (clearNext || resetRingNext || (!paused && takensPts.length !== lastTakensLen)) {
        gpuRenderer.render(takensPts, {
          mvp,
          paletteId: kind,
          exposure: 1.65,
          gamma: 0.92,
          densityScale: kind === 2 ? 1.8 : 1.0,
          clearAccum: true,
          resetRing: true,
          depthCue: true,
        });
        lastTakensLen = takensPts.length;
        clearNext = false;
        resetRingNext = false;
      }
    } else if (needDensity || clearNext || resetRingNext) {
      // Only upload newly stepped samples; pass EMPTY_BATCH on paused/orbit reprojection
      // so the 524k GPU ring buffer is never overwritten with duplicate batches!
      const ptsToUpload = steppedBatch ? wasm.getPointBatch() : EMPTY_BATCH;
      gpuRenderer.render(ptsToUpload, {
        mvp,
        paletteId: kind,
        exposure: 1.38,
        gamma: 0.92,
        densityScale: kind === 2 ? 1.85 : 1.05,
        clearAccum: clearNext,
        resetRing: resetRingNext,
        depthCue: !centered2d,
      });
      clearNext = false;
      resetRingNext = false;
    }

    const twins = wasm.getTwinTrails();
    const hero = wasm.getHeroTrail();
    const heroSpark = wasm.getHeroSpark();
    overlay.render({
      kind,
      mvp,
      camera,
      showTwins: chkTwins.checked,
      showFixedPoints: chkFixed.checked,
      showPoincarePlane: chkPoincare.checked,
      takensMode,
      twinA: twins.a,
      twinB: twins.b,
      twinCount: twins.count,
      fixedPoints: wasm.getFixedPoints(),
      poincarePlane: wasm.getPoincarePlane(),
      params,
      heroTrail: hero.points,
      heroCount: hero.count,
      showHero: chkPoincare.checked && !chkTwins.checked,
      heroSpark,
    });

    const tel = wasm.getTelemetry();

    if (bifurcDirty) {
      const bifData = wasm.getBifurcation();
      const progress = 1 - bifurcRemaining / BIFURC_COLS;
      bifurcationPanel.render(kind, bifData, params, progress);
      bifurcDirty = false;
    }

    if (poincareDirty && (frameCounter % 3 === 0 || paused)) {
      poincarePanel.render(kind, wasm.getPoincarePoints(), wasm.getPoincareBounds(), heroSpark);
      poincareDirty = false;
    }

    // Update secondary panels & numeric telemetry only when data changed (avoids idle redraws when paused)
    if (panelsDirty && (frameCounter % 3 === 0 || paused)) {
      divergencePanel.render(wasm.getDivergenceHistory(), tel);
      const dt = kind === 0 ? 0.005 : kind === 1 ? 0.02 : 1.0;
      takensPanel.render(wasm.getSeriesX(), tau, dt);

      const visiblePts = takensMode
        ? wasm.getTakensPoints().length / 4
        : gpuRenderer.getVisibleAccumulatedPoints();
      statPoints.textContent =
        visiblePts >= 1e6
          ? `${(visiblePts / 1e6).toFixed(2)}M pts`
          : `${Math.round(visiblePts / 1e3)}k pts`;
      statLyap.textContent = `λ₁ = ${fmtNum(tel.lambda1, 3)}`;
      statDky.textContent = `D_KY = ${fmtNum(tel.kaplanYorkeDim, 2)}`;

      mL1.textContent = fmtNum(tel.lambda1, 3);
      mL2.textContent = fmtNum(tel.lambda2, 3);
      mL3.textContent = tel.phaseDim >= 3 ? fmtNum(tel.lambda3, 3) : "—";
      mDky.textContent = fmtNum(tel.kaplanYorkeDim, 2);
      const sum =
        tel.phaseDim >= 3
          ? tel.lambda1 + tel.lambda2 + tel.lambda3
          : tel.lambda1 + tel.lambda2;
      mSum.textContent = fmtNum(sum, 2);
      mTpred.textContent = tel.tPredHorizon > 0 ? `${tel.tPredHorizon.toFixed(1)}` : "∞";

      const reg = classifyRegime(tel.lambda1, tel.escaped, tel.isStationary);
      regimeBadge.textContent = reg.label;
      regimeBadge.className = `regime-badge ${reg.tone}`;
      panelsDirty = false;
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error("Failed to initialize Strange Attractors Study:", err);
});
