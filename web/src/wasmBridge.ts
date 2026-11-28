// Typed zero-copy TypeScript bridge to attractor_wasm.wasm.
// Always re-acquires Float32Array views from `memory.buffer` after WASM calls
// so memory growth never leaves detached views.

export type AttractorKind = 0 | 1 | 2; // 0 = Lorenz, 1 = Rossler, 2 = Henon

export interface TelemetrySnapshot {
  lambda1: number;
  lambda2: number;
  lambda3: number;
  kaplanYorkeDim: number;
  twinSeparation: number;
  twinElapsedT: number;
  tPredHorizon: number;
  totalPoints: number;
  escaped: boolean;
  phaseDim: number;
  lyapTime: number;
  eps0: number;
  isStationary: boolean;
  detectedPeriod: number;
  takensUnfoldScore: number;
}

export interface HeroSpark {
  normX: number;
  normY: number;
  normZ: number;
  u: number;
  v: number;
  seq: number;
}

export interface BifurcationData {
  paramMin: number;
  paramMax: number;
  valMin: number;
  valMax: number;
  points: Float32Array;
  lyapunov: Float32Array;
}

interface WasmExports extends WebAssembly.Exports {
  memory: WebAssembly.Memory;
  study_create(kind: number): number;
  study_destroy(ptr: number): void;
  study_set_config(ptr: number, kind: number, p1: number, p2: number, p3: number): void;
  study_set_takens_tau(ptr: number, tau: number): void;
  study_reset_twin(ptr: number, eps0: number): void;
  study_set_view_2d(ptr: number, cx: number, cy: number, halfW: number, halfH: number): void;
  study_set_view_2d_split(
    ptr: number,
    originX: number,
    originY: number,
    cullCx: number,
    cullCy: number,
    halfW: number,
    halfH: number
  ): void;
  study_step_batch(ptr: number, count: number, twinSubsteps: number): number;
  study_bifurc_begin(ptr: number, cols: number, samplesPerCol: number): void;
  study_bifurc_step(ptr: number, maxCols: number): number;
  study_compute_bifurcation(ptr: number, cols: number, samplesPerCol: number): void;
  study_points_ptr(ptr: number): number;
  study_points_count(ptr: number): number;
  study_poincare_ptr(ptr: number): number;
  study_poincare_count(ptr: number): number;
  study_poincare_bounds_ptr(ptr: number): number;
  study_poincare_plane_ptr(ptr: number): number;
  study_takens_ptr(ptr: number): number;
  study_takens_count(ptr: number): number;
  study_takens_revision(ptr: number): number;
  study_series_ptr(ptr: number): number;
  study_series_len(ptr: number): number;
  study_twin_a_ptr(ptr: number): number;
  study_twin_b_ptr(ptr: number): number;
  study_twin_count(ptr: number): number;
  study_divergence_ptr(ptr: number): number;
  study_divergence_count(ptr: number): number;
  study_fixed_points_ptr(ptr: number): number;
  study_fixed_points_count(ptr: number): number;
  study_bifurc_points_ptr(ptr: number): number;
  study_bifurc_points_count(ptr: number): number;
  study_bifurc_lyap_ptr(ptr: number): number;
  study_bifurc_lyap_count(ptr: number): number;
  study_bifurc_bounds(ptr: number, idx: number): number;
  study_hero_trail_ptr(ptr: number): number;
  study_hero_trail_count(ptr: number): number;
  study_hero_spark_ptr(ptr: number): number;
  study_telemetry_ptr(ptr: number): number;
}

export class StudyWasmBridge {
  private readonly ex: WasmExports;
  private ptr: number;

  private constructor(exports: WasmExports, kind: AttractorKind) {
    this.ex = exports;
    this.ptr = exports.study_create(kind);
  }

  static async fromUrl(url: string, kind: AttractorKind = 0): Promise<StudyWasmBridge> {
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new Error(`Failed to fetch WASM module from ${url}: ${resp.status}`);
    }
    const bytes = await resp.arrayBuffer();
    return StudyWasmBridge.fromBytes(bytes, kind);
  }

  static async fromBytes(bytes: BufferSource, kind: AttractorKind = 0): Promise<StudyWasmBridge> {
    const { instance } = await WebAssembly.instantiate(bytes, {});
    return new StudyWasmBridge(instance.exports as unknown as WasmExports, kind);
  }

  dispose(): void {
    if (this.ptr !== 0) {
      this.ex.study_destroy(this.ptr);
      this.ptr = 0;
    }
  }

  setConfig(kind: AttractorKind, p1: number, p2: number, p3: number): void {
    this.ex.study_set_config(this.ptr, kind, p1, p2, p3);
  }

  setTakensTau(tau: number): void {
    this.ex.study_set_takens_tau(this.ptr, tau);
  }

  resetTwin(eps0: number): void {
    this.ex.study_reset_twin(this.ptr, eps0);
  }

  setView2d(cx: number, cy: number, halfW: number, halfH: number): void {
    this.ex.study_set_view_2d(this.ptr, cx, cy, halfW, halfH);
  }

  setView2dSplit(
    originX: number,
    originY: number,
    cullCx: number,
    cullCy: number,
    halfW: number,
    halfH: number
  ): void {
    this.ex.study_set_view_2d_split(this.ptr, originX, originY, cullCx, cullCy, halfW, halfH);
  }

  stepBatch(count: number, twinSubsteps: number): number {
    return this.ex.study_step_batch(this.ptr, count, twinSubsteps);
  }

  beginBifurcation(cols: number, samplesPerCol: number): void {
    this.ex.study_bifurc_begin(this.ptr, cols, samplesPerCol);
  }

  stepBifurcation(maxCols: number): number {
    return this.ex.study_bifurc_step(this.ptr, maxCols);
  }

  computeBifurcation(cols: number, samplesPerCol: number): void {
    this.ex.study_compute_bifurcation(this.ptr, cols, samplesPerCol);
  }

  private f32View(byteOffset: number, len: number): Float32Array {
    if (byteOffset === 0 || len === 0) return new Float32Array(0);
    return new Float32Array(this.ex.memory.buffer, byteOffset, len);
  }

  getPointBatch(): Float32Array {
    const count = this.ex.study_points_count(this.ptr);
    const ptr = this.ex.study_points_ptr(this.ptr);
    return this.f32View(ptr, count * 4);
  }

  getPoincarePoints(): Float32Array {
    const count = this.ex.study_poincare_count(this.ptr);
    const ptr = this.ex.study_poincare_ptr(this.ptr);
    return this.f32View(ptr, count * 3);
  }

  getPoincareBounds(): [number, number, number, number] {
    const ptr = this.ex.study_poincare_bounds_ptr(this.ptr);
    const v = this.f32View(ptr, 4);
    return [v[0], v[1], v[2], v[3]];
  }

  getPoincarePlane(): Float32Array {
    const ptr = this.ex.study_poincare_plane_ptr(this.ptr);
    return this.f32View(ptr, 12);
  }

  getTakensPoints(): Float32Array {
    const count = this.ex.study_takens_count(this.ptr);
    const ptr = this.ex.study_takens_ptr(this.ptr);
    return this.f32View(ptr, count * 4);
  }

  getTakensRevision(): number {
    return this.ex.study_takens_revision(this.ptr);
  }

  getSeriesX(): Float32Array {
    const len = this.ex.study_series_len(this.ptr);
    const ptr = this.ex.study_series_ptr(this.ptr);
    return this.f32View(ptr, len);
  }

  getTwinTrails(): { a: Float32Array; b: Float32Array; count: number } {
    const count = this.ex.study_twin_count(this.ptr);
    const a = this.f32View(this.ex.study_twin_a_ptr(this.ptr), count * 4);
    const b = this.f32View(this.ex.study_twin_b_ptr(this.ptr), count * 4);
    return { a, b, count };
  }

  getDivergenceHistory(): Float32Array {
    const count = this.ex.study_divergence_count(this.ptr);
    const ptr = this.ex.study_divergence_ptr(this.ptr);
    return this.f32View(ptr, count * 2);
  }

  getFixedPoints(): Float32Array {
    const count = this.ex.study_fixed_points_count(this.ptr);
    const ptr = this.ex.study_fixed_points_ptr(this.ptr);
    return this.f32View(ptr, count * 4);
  }

  getBifurcation(): BifurcationData {
    const pCount = this.ex.study_bifurc_points_count(this.ptr);
    const lCount = this.ex.study_bifurc_lyap_count(this.ptr);
    return {
      paramMin: this.ex.study_bifurc_bounds(this.ptr, 0),
      paramMax: this.ex.study_bifurc_bounds(this.ptr, 1),
      valMin: this.ex.study_bifurc_bounds(this.ptr, 2),
      valMax: this.ex.study_bifurc_bounds(this.ptr, 3),
      points: this.f32View(this.ex.study_bifurc_points_ptr(this.ptr), pCount * 2),
      lyapunov: this.f32View(this.ex.study_bifurc_lyap_ptr(this.ptr), lCount * 2),
    };
  }

  getHeroTrail(): { points: Float32Array; count: number } {
    const count = this.ex.study_hero_trail_count(this.ptr);
    const ptr = this.ex.study_hero_trail_ptr(this.ptr);
    return { points: this.f32View(ptr, count * 4), count };
  }

  getHeroSpark(): HeroSpark {
    const v = this.f32View(this.ex.study_hero_spark_ptr(this.ptr), 6);
    return {
      normX: v[0] ?? 0,
      normY: v[1] ?? 0,
      normZ: v[2] ?? 0,
      u: v[3] ?? 0,
      v: v[4] ?? 0,
      seq: Math.round(v[5] ?? 0),
    };
  }

  getTelemetry(): TelemetrySnapshot {
    const v = this.f32View(this.ex.study_telemetry_ptr(this.ptr), 15);
    return {
      lambda1: v[0],
      lambda2: v[1],
      lambda3: v[2],
      kaplanYorkeDim: v[3],
      twinSeparation: v[4],
      twinElapsedT: v[5],
      tPredHorizon: v[6],
      totalPoints: v[7],
      escaped: v[8] > 0.5,
      phaseDim: Math.round(v[9]),
      lyapTime: v[10],
      eps0: v[11],
      isStationary: v[12] > 0.5,
      detectedPeriod: Math.round(v[13]),
      takensUnfoldScore: v[14],
    };
  }
}
