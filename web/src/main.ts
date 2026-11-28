// Strange Attractors Visual Story & Mastery Workbench.
// Pairs zero-flicker 60 FPS WebGPU HDR animations with diegetic affordances,
// progressive per-level panel disclosure, and 15 real-telemetry mastery stars.

import "./style.css";
import { StudyCamera } from "./camera";
import { OverlayRenderer } from "./overlayRenderer";
import { BifurcationPanel } from "./panels/bifurcationPanel";
import { DivergencePanel } from "./panels/divergencePanel";
import { PoincarePanel } from "./panels/poincarePanel";
import { TakensPanel } from "./panels/takensPanel";
import { StoryChoreographer } from "./story/choreographer";
import { MasteryGameState } from "./story/gameState";
import { LEVELS, LevelId, getLevelDef } from "./story/levels";
import { ATTRACTORS, clampParam, classifyRegime, defaultParamsFor } from "./studyConfig";
import { AttractorKind, StudyWasmBridge } from "./wasmBridge";
import { WebGpuAttractorRenderer } from "./webgpuRenderer";

const BIFURC_COLS = 360;
const BIFURC_SAMPLES = 28;
const EMPTY_BATCH = new Float32Array(0);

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
  const takensBottomCanvas = document.getElementById("takens-bottom-canvas") as HTMLCanvasElement;

  const bottomStrip = document.getElementById("bottom-strip") as HTMLElement;
  const bifBox = document.getElementById("bif-box") as HTMLDivElement;
  const poincareBox = document.getElementById("poincare-box") as HTMLDivElement;
  const takensBottomBox = document.getElementById("takens-bottom-box") as HTMLDivElement;
  const inspector = document.getElementById("inspector") as HTMLElement;

  const cardParams = document.getElementById("card-params") as HTMLElement;
  const cardLyap = document.getElementById("card-lyap") as HTMLElement;
  const cardSplit = document.getElementById("card-split") as HTMLElement;
  const cardTakens = document.getElementById("card-takens") as HTMLElement;

  const backendBadge = document.getElementById("backend-badge") as HTMLSpanElement;
  const statPoints = document.getElementById("stat-points") as HTMLSpanElement;
  const statLyap = document.getElementById("stat-lyap") as HTMLSpanElement;
  const statDky = document.getElementById("stat-dky") as HTMLSpanElement;
  const starCounter = document.getElementById("star-counter") as HTMLSpanElement;

  const levelButtonsRoot = document.getElementById("level-buttons") as HTMLDivElement;
  const storyPill = document.getElementById("story-pill") as HTMLDivElement;
  const storyCaption = document.getElementById("story-caption") as HTMLSpanElement;
  const storyProgressBar = document.getElementById("story-progress-bar") as HTMLSpanElement;
  const goalsHud = document.getElementById("goals-hud") as HTMLDivElement;
  const unlockToast = document.getElementById("unlock-toast") as HTMLDivElement;
  const btnCantorDive = document.getElementById("btn-cantor-dive") as HTMLButtonElement;
  const btnBifSweep = document.getElementById("btn-bif-sweep") as HTMLButtonElement;

  const btnReplay = document.getElementById("btn-replay") as HTMLButtonElement;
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
  const unfoldPct = document.getElementById("unfold-pct") as HTMLSpanElement;
  const tauBottomSlider = document.getElementById("tau-bottom-slider") as HTMLInputElement;
  const tauBottomVal = document.getElementById("tau-bottom-val") as HTMLSpanElement;
  const tauDock = document.getElementById("tau-dock") as HTMLDivElement;

  const regimeBadge = document.getElementById("regime-badge") as HTMLSpanElement;
  const mL1 = document.getElementById("m-l1") as HTMLSpanElement;
  const mL2 = document.getElementById("m-l2") as HTMLSpanElement;
  const mL3 = document.getElementById("m-l3") as HTMLSpanElement;
  const mDky = document.getElementById("m-dky") as HTMLSpanElement;
  const mSum = document.getElementById("m-sum") as HTMLSpanElement;
  const mTpred = document.getElementById("m-tpred") as HTMLSpanElement;

  const gpuRenderer = new WebGpuAttractorRenderer(gpuCanvas, (b) => {
    backendBadge.textContent = b === "webgpu" ? "WebGPU HDR" : "Canvas2D";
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
  const takensBottomPanel = new TakensPanel(takensBottomCanvas);
  const camera = new StudyCamera();
  const choreographer = new StoryChoreographer();
  const game = new MasteryGameState();

  let activeLevelId: LevelId = "shape";
  let kind: AttractorKind = 0;
  let params: [number, number, number] = defaultParamsFor(0);
  let tau = ATTRACTORS[0].defaultTau;
  let eps0 = 1e-6;
  let takensMode = false;
  let showHero = true;
  let paused = false;
  let clearNext = true;
  let resetRingNext = true;
  let lastView2dCx = 0;
  let lastView2dCy = 0;
  let bifurcRemaining = 0;
  let bifurcDirty = true;
  let panelsDirty = true;
  let lastTakensLen = -1;
  let lastAppliedSwept = NaN;
  let lastAppliedTau = NaN;

  // Real user engagement tracking for Mastery Game stars
  let userOrbitRadians = 0;
  let userZoomedHenon = false;
  let userScrubbedParam = false;
  let userAdjustedTauKind: AttractorKind | null = null;
  let hasDraggedOnce = false;
  const visitedKinds = new Set<AttractorKind>([0]);
  let sparkCount = 0;
  let lastObservedSparkSeq = 0;
  let toastTimer = 0;
  // Wall-clock step accumulator so Level II crosses t_pred identically at 30 Hz, 60 Hz, & 120 Hz
  let twinStepAccum = 0;
  let sweptResetFrames = 0;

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
    wasm.resetTwin(eps0);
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

  function setSweptParamLive(value: number, fromUser: boolean): void {
    if (fromUser) {
      choreographer.cancel();
      userScrubbedParam = true;
    }
    const meta = ATTRACTORS[kind];
    const idx = meta.sweptIndex;
    const spec = meta.params[idx];
    const clamped = clampParam(spec, value);
    // Avoid churning 157 full resets per sweep; quantize scripted updates to 0.035 steps
    const quantTol = fromUser ? 0.002 : 0.035;
    if (!fromUser && Math.abs(clamped - lastAppliedSwept) < quantTol) return;
    lastAppliedSwept = clamped;
    params[idx] = clamped;
    if (sliderInputs[idx]) sliderInputs[idx].value = String(clamped);
    if (sliderReadouts[idx]) sliderReadouts[idx].textContent = clamped.toFixed(spec.step < 0.05 ? 3 : 2);
    sweptResetFrames = 2; // immediately seed 65k dense points so picture never flickers sparse!
    applyConfig(false);
  }

  const bifurcationPanel = new BifurcationPanel(bifCanvas, (scrubbed) => {
    setSweptParamLive(scrubbed, true);
  });

  function syncTauControls(): void {
    const meta = ATTRACTORS[kind];
    const [tMin, tMax, tStep] = meta.tauRange;
    const formatted = tau.toFixed(tStep >= 1 ? 0 : 3);
    for (const sl of [tauSlider, tauBottomSlider]) {
      sl.min = String(tMin);
      sl.max = String(tMax);
      sl.step = String(tStep);
      sl.value = String(tau);
    }
    tauReadout.textContent = `τ = ${formatted}`;
    tauBottomVal.textContent = formatted;
  }

  function setTauLive(nextTau: number, fromUser: boolean): void {
    if (fromUser) {
      choreographer.cancel();
      userAdjustedTauKind = kind;
    }
    const meta = ATTRACTORS[kind];
    const clamped = Math.max(meta.tauRange[0], Math.min(meta.tauRange[1], nextTau));
    if (!fromUser && Math.abs(clamped - lastAppliedTau) < 0.001) return;
    lastAppliedTau = clamped;
    tau = clamped;
    syncTauControls();
    wasm.setTakensTau(tau);
    lastTakensLen = -1;
    panelsDirty = true;
    if (takensMode) {
      clearNext = true;
      resetRingNext = true;
    }
  }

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
        choreographer.cancel();
        userScrubbedParam = true;
        const val = Number(input.value);
        params[idx] = val;
        readout.textContent = val.toFixed(spec.step < 0.05 ? 3 : 2);
        sweptResetFrames = 2;
        applyConfig(!spec.swept);
      });

      row.append(label, input, readout);
      paramSlidersRoot.appendChild(row);
      sliderInputs.push(input);
      sliderReadouts.push(readout);
    });

    syncTauControls();
  }

  function updateAttractorTabsUI(): void {
    document.querySelectorAll<HTMLButtonElement>(".tab").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.kind) === kind);
    });
    const showDive = kind === 2 && !takensMode && (activeLevelId === "slice" || activeLevelId === "lab");
    btnCantorDive.classList.toggle("hidden", !showDive);
  }

  function updateTakensToggleUI(): void {
    btnModeToggle.textContent = takensMode ? "Takens 3D" : "Phase 3D";
    btnModeToggle.classList.toggle("active", takensMode);
    camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
    syncView2d();
    lastTakensLen = -1;
    resetRingNext = true;
    clearNext = true;
    // If switching back to Phase 3D while paused, seed one immediate batch so viewport never blanks!
    if (paused && !takensMode) {
      wasm.stepBatch(kind === 2 ? 48000 : 32000, 0);
      sweptResetFrames = 1;
    }
    updateAttractorTabsUI();
  }

  function updateLevelButtonsUI(): void {
    starCounter.textContent = `★ ${game.totalStars()}/${game.maxStars()}`;
    levelButtonsRoot.querySelectorAll<HTMLButtonElement>(".level-btn").forEach((btn) => {
      const id = btn.dataset.level as LevelId;
      btn.classList.toggle("active", id === activeLevelId);
      const starsSpan = btn.querySelector(".level-stars");
      if (starsSpan) {
        const s = game.levelStars(id);
        starsSpan.textContent = s.total > 0 ? "★".repeat(s.earned) + "☆".repeat(s.total - s.earned) : "";
      }
    });
  }

  function renderGoalsHud(): void {
    const def = getLevelDef(activeLevelId);
    goalsHud.innerHTML = "";
    if (def.goals.length === 0) return;
    for (const g of def.goals) {
      const done = game.isUnlocked(g.id);
      const chip = document.createElement("div");
      chip.className = `goal-chip${done ? " done" : ""}`;
      chip.innerHTML = `<span class="goal-star">${done ? "★" : "☆"}</span><span>${g.label}</span><span class="goal-hint">· ${g.hint}</span>`;
      goalsHud.appendChild(chip);
    }
  }

  function applyProgressiveLayout(levelId: LevelId): void {
    const def = getLevelDef(levelId);
    const showBottom = def.showBifurcation || def.showPoincarePanel || def.takensMode;
    bottomStrip.classList.toggle("hidden", !showBottom);
    bifBox.classList.toggle("hidden", !def.showBifurcation);
    poincareBox.classList.toggle("hidden", !def.showPoincarePanel);
    takensBottomBox.classList.toggle("hidden", !(def.takensMode && !def.showBifurcation));

    inspector.classList.toggle("hidden", !def.showInspector);
    const f = def.inspectorFocus;
    cardParams.classList.toggle("hidden", f === "none" || f === "shadow");
    cardLyap.classList.toggle("hidden", f === "none");
    cardSplit.classList.toggle("hidden", !(f === "split" || f === "all"));
    // Level V uses the full-width bottom 1D Wire + τ dock; keep the sidebar Takens card for Lab only
    cardTakens.classList.toggle("hidden", f !== "all");

    updateAttractorTabsUI();
    resizeAll();
  }

  function setEps0UI(nextEps: number): void {
    eps0 = nextEps;
    document.querySelectorAll<HTMLButtonElement>(".eps-chip").forEach((c) => {
      c.classList.toggle("active", Math.abs(Number(c.dataset.eps) - eps0) < eps0 * 0.1);
    });
  }

  function enterLevel(levelId: LevelId, playIntro = true): void {
    const def = getLevelDef(levelId);
    activeLevelId = def.id;
    kind = def.defaultKind;
    visitedKinds.add(kind);
    params = def.defaultParams ? [...def.defaultParams] : defaultParamsFor(kind);
    tau = def.defaultTau ?? ATTRACTORS[kind].defaultTau;
    lastAppliedSwept = NaN;
    lastAppliedTau = NaN;
    userAdjustedTauKind = null;
    twinStepAccum = 0;

    // Entering or replaying a story level unpauses playback and restores canonical ε₀ = 10⁻⁶ on Split
    if (playIntro) {
      paused = false;
      btnPause.textContent = "Pause";
      btnPause.classList.remove("active");
      if (def.id === "split") {
        setEps0UI(1e-6);
      }
    }

    chkTwins.checked = def.showTwins;
    chkFixed.checked = def.showFixedPoints;
    chkPoincare.checked = def.showPoincarePlane;
    showHero = def.showHero;
    takensMode = def.takensMode;

    rebuildParameterControls();
    updateTakensToggleUI();
    applyConfig(true);
    applyProgressiveLayout(def.id);
    updateLevelButtonsUI();
    renderGoalsHud();

    storyCaption.textContent = def.whisper;
    if (playIntro && def.id !== "lab") {
      const meta = ATTRACTORS[kind];
      const sp = meta.params[meta.sweptIndex];
      choreographer.start(def.id, kind, [sp.min, sp.max]);
    } else {
      choreographer.cancel();
    }
  }

  // Build compact non-clipping Level Rail buttons
  LEVELS.forEach((lvl) => {
    const btn = document.createElement("button");
    btn.className = "level-btn";
    btn.dataset.level = lvl.id;
    btn.innerHTML = `<span class="level-num">${lvl.numeral}</span><span>${lvl.shortTitle}</span><span class="level-stars"></span>`;
    btn.addEventListener("click", () => enterLevel(lvl.id, true));
    levelButtonsRoot.appendChild(btn);
  });

  // Top Attractor Switcher
  document.querySelectorAll<HTMLButtonElement>(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      choreographer.cancel();
      const next = Number(btn.dataset.kind) as AttractorKind;
      if (next === kind) return;
      kind = next;
      visitedKinds.add(kind);
      params = defaultParamsFor(kind);
      tau = ATTRACTORS[kind].defaultTau;
      lastAppliedSwept = NaN;
      lastAppliedTau = NaN;
      userAdjustedTauKind = null;
      rebuildParameterControls();
      poincarePanel.resetView();
      camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
      updateAttractorTabsUI();
      applyConfig(true);
    });
  });

  // Action buttons
  btnReplay.addEventListener("click", () => {
    if (activeLevelId === "lab") {
      enterLevel("shape", true);
    } else {
      enterLevel(activeLevelId, true);
    }
  });

  btnCantorDive.addEventListener("click", () => {
    paused = false;
    btnPause.textContent = "Pause";
    btnPause.classList.remove("active");
    // Always restore canonical Hénon (1.4, 0.3) so saddle H+ is guaranteed richly occupied!
    kind = 2;
    visitedKinds.add(2);
    params = defaultParamsFor(2);
    takensMode = false;
    rebuildParameterControls();
    camera.reset("2d");
    updateAttractorTabsUI();
    applyConfig(true);
    choreographer.start("henon_dive", 2);
  });

  btnBifSweep.addEventListener("click", () => {
    if (choreographer.currentDemo() === "bifurc_sweep" || choreographer.currentDemo() === "cascade") {
      choreographer.cancel();
      btnBifSweep.textContent = "▶ Sweep";
      return;
    }
    paused = false;
    btnPause.textContent = "Pause";
    btnPause.classList.remove("active");
    const meta = ATTRACTORS[kind];
    const sp = meta.params[meta.sweptIndex];
    choreographer.start(kind === 1 ? "cascade" : "bifurc_sweep", kind, [sp.min, sp.max]);
  });

  btnModeToggle.addEventListener("click", () => {
    choreographer.cancel();
    takensMode = !takensMode;
    updateTakensToggleUI();
  });

  btnPause.addEventListener("click", () => {
    paused = !paused;
    // Freeze choreography clock on Pause instead of destroying the active story demo!
    btnPause.textContent = paused ? "Resume" : "Pause";
    btnPause.classList.toggle("active", paused);
  });

  btnResetView.addEventListener("click", () => {
    choreographer.cancel();
    camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
    poincarePanel.resetView();
    syncView2d();
    clearNext = true;
  });

  btnResetParams.addEventListener("click", () => {
    choreographer.cancel();
    params = defaultParamsFor(kind);
    tau = ATTRACTORS[kind].defaultTau;
    rebuildParameterControls();
    applyConfig(true);
  });

  btnPerturb.addEventListener("click", () => {
    choreographer.cancel();
    chkTwins.checked = true;
    wasm.resetTwin(eps0);
    panelsDirty = true;
  });

  document.querySelectorAll<HTMLButtonElement>(".eps-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      choreographer.cancel();
      document.querySelectorAll(".eps-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      eps0 = Number(chip.dataset.eps) || 1e-6;
      chkTwins.checked = true;
      wasm.resetTwin(eps0);
      panelsDirty = true;
    });
  });

  tauSlider.addEventListener("input", () => setTauLive(Number(tauSlider.value), true));
  tauBottomSlider.addEventListener("input", () => setTauLive(Number(tauBottomSlider.value), true));

  // Viewport pointer interactions (immediately yields choreography to user!)
  let dragging = false;
  let panMode = false;
  let lastX = 0;
  let lastY = 0;
  let pointerDownX = 0;
  let pointerDownY = 0;

  viewport.addEventListener("contextmenu", (e) => e.preventDefault());
  viewport.addEventListener("pointerdown", (e) => {
    // Never capture pointer clicks meant for floating buttons or HUD controls inside viewport!
    if ((e.target as HTMLElement | null)?.closest("button, input, .goals-hud, .story-pill")) {
      return;
    }
    const rect = viewport.getBoundingClientRect();
    const lx = e.clientX - rect.left;
    const ly = e.clientY - rect.top;

    // Clicking directly on the pulsing Hénon Cantor reticle triggers the 60fps fractal dive!
    const reticle = overlay.getCantorReticleScreen();
    if (reticle && Math.hypot(lx - reticle[0], ly - reticle[1]) <= 34) {
      paused = false;
      btnPause.textContent = "Pause";
      btnPause.classList.remove("active");
      choreographer.start("henon_dive", 2);
      return;
    }

    choreographer.cancel();
    dragging = true;
    panMode = e.button === 2 || e.shiftKey;
    lastX = e.clientX;
    lastY = e.clientY;
    pointerDownX = e.clientX;
    pointerDownY = e.clientY;
    viewport.setPointerCapture(e.pointerId);
  });
  viewport.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    lastX = e.clientX;
    lastY = e.clientY;
    if (Math.hypot(e.clientX - pointerDownX, e.clientY - pointerDownY) > 4) {
      hasDraggedOnce = true;
    }
    const h = viewport.clientHeight || 720;
    if (panMode) {
      camera.pan(dx, dy, h);
    } else {
      camera.orbit(dx, dy, h);
      if (camera.mode === "3d") {
        userOrbitRadians += Math.hypot(dx, dy) * 0.0065;
      }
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
      choreographer.cancel();
      const rect = viewport.getBoundingClientRect();
      const ndcX = ((e.clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      const ndcY = 1 - ((e.clientY - rect.top) / Math.max(rect.height, 1)) * 2;
      const aspect = rect.width / Math.max(rect.height, 1);
      camera.zoom(Math.exp(e.deltaY * 0.0014), ndcX, ndcY, aspect);
      if (kind === 2 && !takensMode && camera.zoom2d > 4) {
        userZoomedHenon = true;
      }
      syncView2d();
      clearNext = true;
    },
    { passive: false }
  );
  viewport.addEventListener("dblclick", () => {
    choreographer.cancel();
    camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
    syncView2d();
    clearNext = true;
  });

  function resizeAll(): void {
    const vRect = viewport.getBoundingClientRect();
    gpuRenderer.resize(vRect.width, vRect.height);
    overlay.resize(vRect.width, vRect.height);

    const bRect = bifCanvas.getBoundingClientRect();
    if (bRect.width > 10 && bRect.height > 10) bifurcationPanel.resize(bRect.width, bRect.height);

    const pRect = poincareCanvas.getBoundingClientRect();
    if (pRect.width > 10 && pRect.height > 10) poincarePanel.resize(pRect.width, pRect.height);

    const dRect = divCanvas.getBoundingClientRect();
    if (dRect.width > 10 && dRect.height > 10) divergencePanel.resize(dRect.width, dRect.height);

    const tRect = takensCanvas.getBoundingClientRect();
    if (tRect.width > 10 && tRect.height > 10) takensPanel.resize(tRect.width, tRect.height);

    const tbRect = takensBottomCanvas.getBoundingClientRect();
    if (tbRect.width > 10 && tbRect.height > 10) takensBottomPanel.resize(tbRect.width, tbRect.height);

    syncView2d();
    clearNext = true;
    bifurcDirty = true;
    poincareDirty = true;
    panelsDirty = true;
  }

  window.addEventListener("resize", resizeAll);
  // Start on Level I with the single-path -> HDR butterfly cinematic reveal!
  enterLevel("shape", true);

  let frameCounter = 0;
  let lastFrameMs = performance.now();

  function frame(nowMs: number): void {
    frameCounter++;
    const dtSec = Math.min(0.05, Math.max(0.001, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;
    const pulsePhase = nowMs * 0.001;

    // 1. Tick Story Choreographer (zero-flicker camera flights, parameter sweeps, tau unfold, Henon dive)
    const choreo = paused
      ? { active: false, demo: null, progress: 1, caption: "", densityGain: 1, twinSpeed: 1 }
      : choreographer.tick(dtSec);

    if (choreo.active) {
      storyPill.classList.add("playing");
      storyCaption.textContent = choreo.caption;
      storyProgressBar.style.width = `${(choreo.progress * 100).toFixed(1)}%`;

      if (choreo.yaw !== undefined) {
        camera.yaw = choreo.yaw;
        clearNext = true;
      }
      if (choreo.pitch !== undefined) {
        camera.pitch = choreo.pitch;
        clearNext = true;
      }
      if (choreo.distance !== undefined) {
        camera.distance = choreo.distance;
        clearNext = true;
      }
      if (choreo.center2d !== undefined) {
        camera.center2d = [choreo.center2d[0], choreo.center2d[1]];
      }
      if (choreo.zoom2d !== undefined) {
        camera.zoom2d = choreo.zoom2d;
        syncView2d();
        clearNext = true;
      }
      if (choreo.sweptParam !== undefined) {
        setSweptParamLive(choreo.sweptParam, false);
      }
      if (choreo.takensTau !== undefined) {
        setTauLive(choreo.takensTau, false);
      }
      btnBifSweep.textContent =
        choreo.demo === "cascade" || choreo.demo === "bifurc_sweep" ? "■ Stop" : "▶ Sweep";
    } else {
      storyPill.classList.remove("playing");
      storyProgressBar.style.width = "0%";
      btnBifSweep.textContent = "▶ Sweep";
    }

    // Highlight diegetic affordance cards & bottom tau dock gently
    btnPerturb.classList.toggle("glowing", choreo.highlightAffordance === "split_btn");
    const highlightTau = choreo.highlightAffordance === "tau_slider";
    cardTakens.classList.toggle("highlight-glow", highlightTau);
    tauDock.classList.toggle("highlight-glow", highlightTau);

    // 2. Incremental non-blocking bifurcation sweep
    if (bifurcRemaining > 0) {
      bifurcRemaining = wasm.stepBifurcation(6);
      bifurcDirty = true;
    }

    // 3. Step WASM engine with wall-clock time-accumulated twin stepping (identical timing at 30/60/120 Hz!)
    const centered2d = kind === 2 && !takensMode;
    const densityGain = choreo.densityGain;
    const needDensity =
      !paused && densityGain > 0.01 && (clearNext || resetRingNext || !gpuRenderer.isConverged());
    let steppedBatch = false;

    if (!paused) {
      // On parameter sweep resets, burst a rich 64k sample batch so transitions stay silky-dense
      const baseBatch = sweptResetFrames > 0 ? 64000 : kind === 2 ? 32000 : 20000;
      if (sweptResetFrames > 0) sweptResetFrames--;
      const batch =
        densityGain <= 0.01
          ? 0
          : needDensity || takensMode
            ? Math.max(1000, Math.round(baseBatch * densityGain))
            : 0;
      let twinSubsteps = 0;
      if (chkTwins.checked) {
        const stepsPerSec = kind === 2 ? 45 : 240; // Lorenz dt=0.005 -> 240*2.2*0.005 = 2.64 t/s -> crosses t_pred=15.2 at ~5.8s at ANY fps!
        twinStepAccum += dtSec * stepsPerSec * choreo.twinSpeed;
        twinSubsteps = Math.min(64, Math.floor(twinStepAccum));
        twinStepAccum -= twinSubsteps;
      }
      wasm.stepBatch(batch, twinSubsteps);
      steppedBatch = batch > 0;
      panelsDirty = true;
      poincareDirty = true;
    } else if (sweptResetFrames > 0) {
      steppedBatch = true;
      sweptResetFrames = 0;
    }

    // 4. Render WebGPU HDR density field (or zero-flicker 524k ring reprojection)
    const rect = viewport.getBoundingClientRect();
    const aspect = rect.width / Math.max(rect.height, 1);
    const mvp = camera.buildMatrix(aspect, centered2d);

    if (takensMode) {
      const takensPts = wasm.getTakensPoints();
      if (clearNext || resetRingNext || (!paused && takensPts.length !== lastTakensLen)) {
        gpuRenderer.render(takensPts, {
          mvp,
          paletteId: kind,
          exposure: 2.35,
          gamma: 0.88,
          densityScale: kind === 2 ? 2.5 : 2.3,
          clearAccum: true,
          resetRing: true,
          depthCue: true,
          bloomStrength: 0.42,
        });
        lastTakensLen = takensPts.length;
        clearNext = false;
        resetRingNext = false;
      }
    } else if (densityGain <= 0.01 && resetRingNext) {
      gpuRenderer.render(EMPTY_BATCH, {
        mvp,
        paletteId: kind,
        exposure: 1.38,
        gamma: 0.92,
        densityScale: 1.05,
        clearAccum: true,
        resetRing: true,
        depthCue: !centered2d,
      });
      clearNext = false;
      resetRingNext = false;
    } else if (needDensity || clearNext || resetRingNext) {
      const ptsToUpload = steppedBatch ? wasm.getPointBatch() : EMPTY_BATCH;
      gpuRenderer.render(ptsToUpload, {
        mvp,
        paletteId: kind,
        exposure: 1.4,
        gamma: 0.92,
        densityScale: kind === 2 ? 1.9 : 1.08,
        clearAccum: clearNext,
        resetRing: resetRingNext,
        depthCue: !centered2d,
      });
      clearNext = false;
      resetRingNext = false;
    }

    // 5. Render Vector Overlay + Diegetic Affordances
    const twins = wasm.getTwinTrails();
    const hero = wasm.getHeroTrail();
    const heroSpark = wasm.getHeroSpark();
    // Only count visible 3D continuous-flow piercings toward the Slice goal (never Hénon iterates!)
    if (heroSpark.seq > lastObservedSparkSeq) {
      const delta = heroSpark.seq - lastObservedSparkSeq;
      lastObservedSparkSeq = heroSpark.seq;
      if (kind !== 2 && chkPoincare.checked && !poincareBox.classList.contains("hidden")) {
        sparkCount += delta;
      }
    }

    const tel = wasm.getTelemetry();

    // Sync Level II Split narration directly to live telemetry so caption never contradicts twins
    if (choreo.active && choreo.demo === "split") {
      if (tel.tPredHorizon > 0 && tel.twinElapsedT >= tel.tPredHorizon && tel.twinSeparation >= 1.5) {
        storyCaption.textContent = "Past t_pred — chaos tears them onto opposite wings";
      } else if (tel.twinSeparation > 1e-2) {
        storyCaption.textContent = "Exponential growth e^(λ₁·t) approaching horizon t_pred...";
      } else {
        storyCaption.textContent = `Cyan & Coral start ${eps0.toExponential(0)} apart — indistinguishable...`;
      }
    }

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
      showHero: showHero && !chkTwins.checked,
      heroSpark,
      pulsePhase,
      showOrbitHint: activeLevelId === "shape" && !hasDraggedOnce && !choreo.active,
      showCantorReticle: kind === 2 && !takensMode && (activeLevelId === "slice" || activeLevelId === "lab"),
    });

    // 6. Render Visible Secondary Panels
    if (!bifBox.classList.contains("hidden") && (bifurcDirty || frameCounter % 3 === 0)) {
      const bifData = wasm.getBifurcation();
      const progress = 1 - bifurcRemaining / BIFURC_COLS;
      bifurcationPanel.render(
        kind,
        bifData,
        params,
        progress,
        tel.detectedPeriod,
        pulsePhase,
        choreo.highlightAffordance === "bifurc_handle" || activeLevelId === "cascade"
      );
      bifurcDirty = false;
    }

    if (!poincareBox.classList.contains("hidden") && poincareDirty && (frameCounter % 2 === 0 || paused)) {
      poincarePanel.render(kind, wasm.getPoincarePoints(), wasm.getPoincareBounds(), heroSpark);
      poincareDirty = false;
    }

    // 7. Telemetry + Mastery Game Star Evaluation (~20 Hz)
    if (panelsDirty && (frameCounter % 3 === 0 || paused)) {
      if (!cardSplit.classList.contains("hidden")) {
        divergencePanel.render(wasm.getDivergenceHistory(), tel);
      }
      const dt = kind === 0 ? 0.005 : kind === 1 ? 0.02 : 1.0;
      const series = wasm.getSeriesX();
      if (!cardTakens.classList.contains("hidden")) {
        takensPanel.render(series, tau, dt, tel.takensUnfoldScore);
      }
      if (!takensBottomBox.classList.contains("hidden")) {
        takensBottomPanel.render(series, tau, dt, tel.takensUnfoldScore);
      }

      const visiblePts = takensMode
        ? wasm.getTakensPoints().length / 4
        : gpuRenderer.getVisibleAccumulatedPoints();
      statPoints.textContent =
        visiblePts >= 1e6
          ? `${(visiblePts / 1e6).toFixed(2)}M`
          : `${Math.round(visiblePts / 1e3)}k`;
      statLyap.textContent = `λ₁ ${fmtNum(tel.lambda1, 2)}`;
      statDky.textContent = `D ${fmtNum(tel.kaplanYorkeDim, 2)}`;
      unfoldPct.textContent = `${Math.round(tel.takensUnfoldScore * 100)}%`;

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
      regimeBadge.textContent =
        tel.detectedPeriod >= 2 ? `Period ${tel.detectedPeriod}` : reg.label;
      regimeBadge.className = `regime-badge ${tel.detectedPeriod >= 2 ? "periodic" : reg.tone}`;

      // Evaluate 15 Mastery Stars against live WASM telemetry!
      const unlocked = game.evaluate({
        levelId: activeLevelId,
        kind,
        params,
        takensMode,
        takensTau: tau,
        zoom2d: camera.zoom2d,
        pitch: camera.pitch,
        visiblePoints: visiblePts,
        telemetry: tel,
        sparkCount,
        demoActive: choreo.active,
        userOrbitRadians,
        userZoomedHenon,
        userScrubbedParam,
        userAdjustedTauKind,
        visitedKinds,
      });
      if (unlocked.length > 0) {
        updateLevelButtonsUI();
        renderGoalsHud();
        unlockToast.textContent = `Unlocked: ${game.lastUnlockedLabel}`;
        unlockToast.classList.remove("hidden");
        toastTimer = 3.2;
      }
      panelsDirty = false;
    }

    if (toastTimer > 0) {
      toastTimer -= dtSec;
      if (toastTimer <= 0) {
        unlockToast.classList.add("hidden");
      }
    }

    requestAnimationFrame(frame);
  }

  requestAnimationFrame(frame);
}

boot().catch((err) => {
  console.error("Failed to initialize Strange Attractors:", err);
});
