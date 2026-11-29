// Strange Attractors Visual Story & Mastery Workbench.
// Pairs zero-flicker 60 FPS WebGPU HDR animations with diegetic affordances,
// progressive per-level panel disclosure, and 15 real-telemetry mastery stars.

import "./style.css";
import { StudyCamera, ViewPreset } from "./camera";
import { SurfaceGestureController } from "./gestureController";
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
  const viewPresetsBar = document.getElementById("view-presets") as HTMLDivElement;
  const btnBifSweep = document.getElementById("btn-bif-sweep") as HTMLButtonElement;
  const btnPoincareFit = document.getElementById("btn-poincare-fit") as HTMLButtonElement;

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

  let wasmReady: StudyWasmBridge | null = null;
  const gpuRenderer = new WebGpuAttractorRenderer(gpuCanvas, (b) => {
    backendBadge.textContent = b === "webgpu" ? "WebGPU HDR" : "Canvas2D";
    if (b === "canvas2d" && wasmReady) {
      // Recover immediately from runtime GPU loss even while paused (no blank fallback canvas!)
      clearNext = true;
      lastTakensRev = -1;
      if (paused && !takensMode) {
        wasmReady.stepBatch(kind === 2 ? 48000 : 32000, 0);
        sweptResetFrames = 1;
      }
    }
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
  // Persistent f64 ring origin for Hénon 2D so panning NEVER erases the 524k GPU ring!
  let ringOrigin2d: [number, number] = [0, 0];
  let bifurcRemaining = 0;
  let bifurcDirty = true;
  let panelsDirty = true;
  let lastTakensRev = -1;
  let lastAppliedSwept = NaN;
  let lastAppliedTau = NaN;
  let pendingScrubParam: number | null = null;
  let pendingScrubFromUser = false;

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
  let activePanDepth: number | null = null;
  wasmReady = wasm;

  const sliderInputs: HTMLInputElement[] = [];
  const sliderReadouts: HTMLSpanElement[] = [];

  /**
   * Synchronize Hénon 2D f64 culling bounds with WASM while keeping `ringOrigin2d` decoupled
   * from `camera.center2d` so panning (even 560+ px at 500× zoom) NEVER wipes the 524k GPU ring!
   * Only re-anchors `ringOrigin2d` at extreme off-origin deep zoom (>2048× viewport half-width)
   * or when an explicit reset moves the origin, repopulating immediately if paused.
   */
  function syncView2d(
    allowReanchor = false,
    forceResetOrigin = false,
    fromApplyConfig = false
  ): void {
    if (kind !== 2 || takensMode) return;
    const rect = viewport.getBoundingClientRect();
    const aspect = rect.width / Math.max(rect.height, 1);
    const halfW = aspect / camera.zoom2d;
    const halfH = 1.0 / camera.zoom2d;

    const driftX = Math.abs(camera.center2d[0] - ringOrigin2d[0]);
    const driftY = Math.abs(camera.center2d[1] - ringOrigin2d[1]);
    const originMoved = driftX > 1e-9 || driftY > 1e-9;

    if (forceResetOrigin && (fromApplyConfig || originMoved)) {
      ringOrigin2d = [camera.center2d[0], camera.center2d[1]];
      resetRingNext = true;
      wasm.setView2dSplit(
        ringOrigin2d[0],
        ringOrigin2d[1],
        camera.center2d[0],
        camera.center2d[1],
        halfW,
        halfH
      );
      if (paused && !fromApplyConfig) {
        // Keep paused viewport densely populated when Reset View jumps back from deep zoom
        wasm.stepBatch(48000, 0);
        sweptResetFrames = 1;
      }
      return;
    }

    if (allowReanchor && !paused && (driftX > halfW * 2048 || driftY > halfH * 2048)) {
      ringOrigin2d = [camera.center2d[0], camera.center2d[1]];
      resetRingNext = true;
      sweptResetFrames = 2;
    }

    // Cull tightly around live camera.center2d while packing relative to persistent ringOrigin2d!
    wasm.setView2dSplit(
      ringOrigin2d[0],
      ringOrigin2d[1],
      camera.center2d[0],
      camera.center2d[1],
      halfW,
      halfH
    );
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
    lastAppliedSwept = params[ATTRACTORS[kind].sweptIndex];
    syncView2d(false, true, true);
    lastTakensRev = -1;
    clearNext = true;
    resetRingNext = true;
    panelsDirty = true;
    poincareDirty = true;
    if (paused) {
      // Keep viewport populated when scrubbing parameters while paused
      wasm.stepBatch(kind === 2 ? 48000 : 32000, 0);
      sweptResetFrames = 1;
    }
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
    if (fromUser) {
      // Compare directly against live parameter value so inspector slider edits never leave stale dedup state
      if (Math.abs(clamped - params[idx]) < 1e-4) return;
    } else if (Number.isFinite(lastAppliedSwept) && Math.abs(clamped - lastAppliedSwept) < 0.035) {
      return;
    }
    lastAppliedSwept = clamped;
    params[idx] = clamped;
    if (sliderInputs[idx]) sliderInputs[idx].value = String(clamped);
    if (sliderReadouts[idx]) sliderReadouts[idx].textContent = clamped.toFixed(spec.step < 0.05 ? 3 : 2);
    sweptResetFrames = 2;
    applyConfig(false);
  }

  const bifurcationPanel = new BifurcationPanel(bifCanvas, (scrubbed) => {
    // Coalesce rapid pointer drags to at most 1 WASM config apply per animation frame!
    choreographer.cancel();
    pendingScrubParam = scrubbed;
    pendingScrubFromUser = true;
    bifurcDirty = true;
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
    lastTakensRev = -1;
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
      input.id = `attractor-parameter-${idx}`;
      label.htmlFor = input.id;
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
    btnModeToggle.textContent = takensMode ? "Takens 3D" : kind === 2 ? "Phase 2D" : "Phase 3D";
    btnModeToggle.setAttribute("aria-pressed", String(takensMode));
    document.querySelectorAll<HTMLButtonElement>(".tab").forEach((b) => {
      const selected = Number(b.dataset.kind) === kind;
      b.classList.toggle("active", selected);
      b.setAttribute("aria-pressed", String(selected));
    });
    const showDive = kind === 2 && !takensMode && (activeLevelId === "slice" || activeLevelId === "lab");
    btnCantorDive.classList.toggle("hidden", !showDive);
    // Show 3D orientation quick-views (Home / Top / Edge) whenever camera is in 3D mode
    viewPresetsBar.classList.toggle("hidden", kind === 2 && !takensMode);
  }

  function updateTakensToggleUI(): void {
    btnModeToggle.classList.toggle("active", takensMode);
    camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
    syncView2d(false, true);
    lastTakensRev = -1;
    resetRingNext = true;
    clearNext = true;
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
      btn.setAttribute("aria-pressed", String(id === activeLevelId));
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
    poincarePanel.resetView();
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

  function startCantorDive(): void {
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
  }

  btnCantorDive.addEventListener("click", startCantorDive);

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
    syncView2d(false, true);
    clearNext = true;
  });

  btnPoincareFit.addEventListener("click", () => {
    poincarePanel.fitView();
  });

  document.querySelectorAll<HTMLButtonElement>(".preset-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      choreographer.cancel();
      const preset = btn.dataset.preset as ViewPreset;
      camera.setPreset(preset);
      clearNext = true;
    });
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

  function samplePanDepth(clientX: number, clientY: number): number {
    if (camera.mode !== "3d") return camera.distance;
    const rect = viewport.getBoundingClientRect();
    const lx = clientX - rect.left;
    const ly = clientY - rect.top;
    const probe = gpuRenderer.getProbeSamples();
    return camera.pickPanDepth(
      lx,
      ly,
      rect.width || 1280,
      rect.height || 720,
      wasm.getFixedPoints(),
      probe.data,
      probe.count
    );
  }

  viewport.addEventListener("keydown", (event) => {
    if (event.target !== viewport || event.altKey || event.ctrlKey || event.metaKey) return;
    const w = viewport.clientWidth;
    const h = viewport.clientHeight;
    const step = Math.min(w, h) / 15;
    let dx = 0;
    let dy = 0;
    let zoom = 1;
    switch (event.key) {
      case "ArrowLeft": dx = -step; break;
      case "ArrowRight": dx = step; break;
      case "ArrowUp": dy = -step; break;
      case "ArrowDown": dy = step; break;
      case "+":
      case "=": zoom = 1 / 1.2; break;
      case "-": zoom = 1.2; break;
      case "Home":
        event.preventDefault();
        btnResetView.click();
        return;
      default: return;
    }
    event.preventDefault();
    choreographer.cancel();
    if (zoom !== 1) {
      camera.zoom(zoom);
      if (kind === 2 && !takensMode && camera.zoom2d > 4) userZoomedHenon = true;
    } else if (event.shiftKey || camera.mode === "2d") {
      camera.pan(dx, dy, h);
    } else {
      userOrbitRadians += camera.orbit(dx, dy, w, h);
      hasDraggedOnce = true;
    }
    camera.stopInertia();
    syncView2d(true, false);
    clearNext = true;
  });

  // Unified viewport gesture controller (quaternion trackball, depth-locked screen-basis pan,
  // multi-touch pinch/pan, macOS trackpad wheel normalization, tap-only reticle dive)
  const viewportGesture = new SurfaceGestureController(viewport, {
    shouldIgnoreTarget: (target) =>
      Boolean((target as HTMLElement | null)?.closest("button, input, .view-presets")),
    onStart: (clientX, clientY, panMode) => {
      choreographer.cancel();
      camera.stopInertia();
      activePanDepth = panMode ? samplePanDepth(clientX, clientY) : null;
    },
    onDrag: ({ dx, dy, clientX, clientY, panMode, dtSec }) => {
      if (Math.hypot(dx, dy) > 0.5) hasDraggedOnce = true;
      const w = viewport.clientWidth || 1280;
      const h = viewport.clientHeight || 720;
      if (panMode) {
        if (activePanDepth === null) {
          activePanDepth = samplePanDepth(clientX, clientY);
        }
        camera.pan(dx, dy, h, activePanDepth);
      } else {
        activePanDepth = null;
        const rotatedRad = camera.orbit(dx, dy, w, h, dtSec);
        userOrbitRadians += rotatedRad;
      }
      // Never reset ringOrigin2d during active drag so Hénon 524k ring glides smoothly!
      syncView2d(false, false);
      clearNext = true;
    },
    onPinchPan: (cdx, cdy, scale, cx, cy) => {
      choreographer.cancel();
      hasDraggedOnce = true;
      const rect = viewport.getBoundingClientRect();
      const ndcX = ((cx - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      const ndcY = 1 - ((cy - rect.top) / Math.max(rect.height, 1)) * 2;
      const aspect = rect.width / Math.max(rect.height, 1);
      if (activePanDepth === null && camera.mode === "3d") {
        activePanDepth = samplePanDepth(cx, cy);
      }
      camera.pan(cdx, cdy, rect.height || 720, activePanDepth ?? undefined);
      const prevDist = camera.distance;
      camera.zoom(scale, ndcX, ndcY, aspect);
      if (activePanDepth !== null && prevDist > 1e-6) {
        activePanDepth = Math.max(0.12, activePanDepth * (camera.distance / prevDist));
      }
      if (kind === 2 && !takensMode && camera.zoom2d > 4) userZoomedHenon = true;
      syncView2d(false, false);
      clearNext = true;
    },
    onTap: (clientX, clientY) => {
      const rect = viewport.getBoundingClientRect();
      const lx = clientX - rect.left;
      const ly = clientY - rect.top;
      if (overlay.hitTestCantorReticle(lx, ly)) {
        startCantorDive();
      }
    },
    onEnd: (idleSec) => {
      activePanDepth = null;
      camera.decayDragVelocity(idleSec);
      syncView2d(true, false);
    },
    onWheel: ({ deltaX, deltaY, isPinch, clientX, clientY }) => {
      choreographer.cancel();
      camera.stopInertia();
      const rect = viewport.getBoundingClientRect();
      const ndcX = ((clientX - rect.left) / Math.max(rect.width, 1)) * 2 - 1;
      const ndcY = 1 - ((clientY - rect.top) / Math.max(rect.height, 1)) * 2;
      const aspect = rect.width / Math.max(rect.height, 1);

      if (kind === 2 && !takensMode && !isPinch && Math.abs(deltaX) > Math.abs(deltaY) * 1.15) {
        // Horizontal two-finger trackpad scroll pans 2D Hénon cleanly
        camera.pan(-deltaX, -deltaY, rect.height || 720);
        syncView2d(true, false);
        clearNext = true;
        return;
      }
      if (camera.mode === "3d" && !isPinch && Math.abs(deltaX) > Math.abs(deltaY) * 1.4) {
        // Horizontal two-finger trackpad swipe gently turns the 3D attractor instead of no-op
        const rotatedRad = camera.orbit(-deltaX * 0.75, 0, rect.width || 1280, rect.height || 720);
        userOrbitRadians += rotatedRad;
        clearNext = true;
        return;
      }
      const gain = isPinch ? 0.0085 : 0.0014;
      camera.zoom(Math.exp(deltaY * gain), ndcX, ndcY, aspect);
      if (kind === 2 && !takensMode && camera.zoom2d > 4) {
        userZoomedHenon = true;
      }
      syncView2d(true, false);
      clearNext = true;
    },
    onDoubleClick: () => {
      choreographer.cancel();
      camera.reset(kind === 2 && !takensMode ? "2d" : "3d");
      syncView2d(false, true);
      clearNext = true;
    },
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

    // 0. Apply any coalesced bifurcation scrub request (at most 1 WASM rebuild per frame!)
    if (pendingScrubParam !== null) {
      const targetVal = pendingScrubParam;
      const fromUser = pendingScrubFromUser;
      pendingScrubParam = null;
      setSweptParamLive(targetVal, fromUser);
    }

    // 1. Tick Story Choreographer OR smooth inertial camera damping
    const choreo = paused
      ? { active: false, demo: null, progress: 1, caption: "", densityGain: 1, twinSpeed: 1 }
      : choreographer.tick(dtSec);

    if (choreo.active) {
      storyPill.classList.add("playing");
      storyCaption.textContent = choreo.caption;
      storyProgressBar.style.width = `${(choreo.progress * 100).toFixed(1)}%`;

      if (choreo.yaw !== undefined || choreo.pitch !== undefined || choreo.distance !== undefined) {
        camera.setSphericalPose(
          choreo.yaw ?? 0.68,
          choreo.pitch ?? 0.34,
          choreo.distance
        );
        clearNext = true;
      }
      if (choreo.center2d !== undefined || choreo.zoom2d !== undefined) {
        if (choreo.center2d !== undefined) {
          camera.center2d = [choreo.center2d[0], choreo.center2d[1]];
        }
        if (choreo.zoom2d !== undefined) {
          camera.zoom2d = choreo.zoom2d;
        }
        syncView2d(true, false);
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
      if (camera.stepDamping(dtSec, viewportGesture.isDragging())) {
        clearNext = true;
      }
    }

    // Highlight diegetic affordance cards & bottom tau dock gently
    btnPerturb.classList.toggle("glowing", choreo.highlightAffordance === "split_btn");
    const highlightTau = choreo.highlightAffordance === "tau_slider";
    cardTakens.classList.toggle("highlight-glow", highlightTau);
    tauDock.classList.toggle("highlight-glow", highlightTau);

    // 2. Incremental non-blocking bifurcation sweep (only run when bifurcation panel is visible!)
    if (!bifBox.classList.contains("hidden") && bifurcRemaining > 0) {
      bifurcRemaining = wasm.stepBifurcation(4);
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
    const mvp = camera.buildMatrix(aspect, centered2d, ringOrigin2d);

    if (takensMode) {
      const takensRev = wasm.getTakensRevision();
      if (clearNext || resetRingNext || (!paused && takensRev !== lastTakensRev)) {
        const takensPts = wasm.getTakensPoints();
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
        lastTakensRev = takensRev;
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
      ringOrigin2d,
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

    // Redraw Poincare immediately on next frame whenever user pans/zooms or sparks fire
    if (!poincareBox.classList.contains("hidden") && poincareDirty) {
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
        pitch: camera.elevationRad(),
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
