// Shared pointer-ownership, multi-touch pinch/pan, and normalized wheel gesture
// controller used across the main 3D/2D viewport, Poincare plot, and Bifurcation track.
//
// Guarantees:
// - Single primary pointer ID ownership (a second pointer never hijacks coordinates).
// - Two-finger touch gestures smoothly pan by centroid & zoom by separation, rebasing
//   cleanly when transitioning between 1 and 2 contacts.
// - Idempotent cleanup on pointerup, pointercancel, lostpointercapture, window blur,
//   visibilitychange, and mouse pointermove with e.buttons === 0.
// - Distinguishes confirmed taps (travel <= 6px on primary button) from drags so
//   clickable targets (like the Hénon Cantor reticle) NEVER hijack a pan/drag start!

export interface DragMoveInfo {
  dx: number;
  dy: number;
  clientX: number;
  clientY: number;
  panMode: boolean;
  dtSec: number;
}

export interface WheelGestureInfo {
  /** Normalized pixel deltas (accounting for deltaMode LINE / PAGE / PIXEL). */
  deltaX: number;
  deltaY: number;
  /** True when macOS trackpad pinch (ctrlKey) or explicit zoom intent. */
  isPinch: boolean;
  clientX: number;
  clientY: number;
}

export interface GestureHandlers {
  shouldIgnoreTarget?: (target: EventTarget | null) => boolean;
  onStart?: (clientX: number, clientY: number, panMode: boolean) => void;
  onDrag?: (info: DragMoveInfo) => void;
  onPinchPan?: (centroidDx: number, centroidDy: number, scaleFactor: number, cx: number, cy: number) => void;
  onTap?: (clientX: number, clientY: number) => void;
  /** Called when all pointers lift or cancel. `idleSec` is time elapsed since last movement. */
  onEnd?: (idleSec: number) => void;
  onWheel?: (info: WheelGestureInfo) => void;
  onDoubleClick?: (clientX: number, clientY: number) => void;
}

interface TrackedPointer {
  id: number;
  x: number;
  y: number;
  startX: number;
  startY: number;
  lastMs: number;
  button: number;
  pointerType: string;
  panMode: boolean;
  maxTravel: number;
}

export function normalizeWheelDeltas(
  deltaX: number,
  deltaY: number,
  deltaMode: number,
  viewportHeight = 720
): [number, number] {
  if (deltaMode === 1) {
    // DOM_DELTA_LINE
    return [deltaX * 16, deltaY * 16];
  }
  if (deltaMode === 2) {
    // DOM_DELTA_PAGE
    return [deltaX * viewportHeight * 0.85, deltaY * viewportHeight * 0.85];
  }
  return [deltaX, deltaY];
}

export class SurfaceGestureController {
  private readonly el: HTMLElement;
  private readonly handlers: GestureHandlers;
  private readonly pointers = new Map<number, TrackedPointer>();
  private primaryId: number | null = null;
  private gestureHadMultiTouch = false;
  private lastPinchDist = 0;
  private lastPinchCx = 0;
  private lastPinchCy = 0;

  constructor(el: HTMLElement, handlers: GestureHandlers) {
    this.el = el;
    this.handlers = handlers;
    this.bind();
  }

  isDragging(): boolean {
    return this.pointers.size > 0;
  }

  private setGrabbingClass(active: boolean): void {
    this.el.classList.toggle("is-grabbing", active);
  }

  private finishPointer(pointerId: number, allowTap: boolean): void {
    const p = this.pointers.get(pointerId);
    if (!p) return;
    const idleSec = Math.max(0, (performance.now() - p.lastMs) / 1000);
    this.pointers.delete(pointerId);
    try {
      if (this.el.hasPointerCapture?.(pointerId)) {
        this.el.releasePointerCapture(pointerId);
      }
    } catch {
      // ignore release errors on synthetic or detached pointers
    }

    const wasSingleTap =
      allowTap &&
      !this.gestureHadMultiTouch &&
      this.pointers.size === 0 &&
      pointerId === this.primaryId &&
      p.button === 0 &&
      !p.panMode &&
      p.maxTravel <= 6;

    if (this.pointers.size === 1) {
      // Rebase cleanly to remaining contact so 2->1 finger lift never causes a jump
      const [remaining] = this.pointers.values();
      this.primaryId = remaining.id;
      remaining.lastMs = performance.now();
    } else if (this.pointers.size === 0) {
      this.primaryId = null;
      this.gestureHadMultiTouch = false;
      this.setGrabbingClass(false);
      this.handlers.onEnd?.(idleSec);
    }

    if (wasSingleTap) {
      this.handlers.onTap?.(p.x, p.y);
    }
  }

  private cancelAll(): void {
    if (this.pointers.size === 0) return;
    for (const id of [...this.pointers.keys()]) {
      this.finishPointer(id, false);
    }
  }

  private bind(): void {
    this.el.addEventListener("contextmenu", (e) => e.preventDefault());

    this.el.addEventListener("pointerdown", (e) => {
      if (this.handlers.shouldIgnoreTarget?.(e.target)) return;
      // Accept primary (0), middle (1), or secondary (2) mouse buttons and touch/pen
      if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1 && e.button !== 2) {
        return;
      }
      // Surfaces without a pinch handler are strictly single-pointer so a second touch
      // never freezes or hijacks a 1D scrubber (e.g. BifurcationPanel).
      const maxPointers = this.handlers.onPinchPan ? 2 : 1;
      if (this.pointers.size >= maxPointers) return;

      const panMode = e.button === 1 || e.button === 2 || e.shiftKey;
      const now = performance.now();
      const tracked: TrackedPointer = {
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
        lastMs: now,
        button: e.button,
        pointerType: e.pointerType,
        panMode,
        maxTravel: 0,
      };
      this.pointers.set(e.pointerId, tracked);
      try {
        this.el.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore if unsupported in synthetic test DOM
      }

      if (this.pointers.size === 1) {
        this.primaryId = e.pointerId;
        this.gestureHadMultiTouch = false;
        this.setGrabbingClass(true);
        this.handlers.onStart?.(e.clientX, e.clientY, panMode);
      } else if (this.pointers.size === 2) {
        this.gestureHadMultiTouch = true;
        const [a, b] = [...this.pointers.values()];
        this.lastPinchDist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        this.lastPinchCx = (a.x + b.x) * 0.5;
        this.lastPinchCy = (a.y + b.y) * 0.5;
      }
    });

    this.el.addEventListener("pointermove", (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;

      // Guard against missed pointerup outside window: mouse moving with buttons === 0 ends gesture!
      if (p.pointerType === "mouse" && e.buttons === 0) {
        this.finishPointer(e.pointerId, false);
        return;
      }

      const now = performance.now();
      const dx = e.clientX - p.x;
      const dy = e.clientY - p.y;
      const dtSec = Math.max(0.004, Math.min(0.08, (now - p.lastMs) / 1000));
      p.x = e.clientX;
      p.y = e.clientY;
      p.lastMs = now;
      p.maxTravel = Math.max(p.maxTravel, Math.hypot(p.x - p.startX, p.y - p.startY));

      if (this.pointers.size === 2) {
        const [a, b] = [...this.pointers.values()];
        const cx = (a.x + b.x) * 0.5;
        const cy = (a.y + b.y) * 0.5;
        const dist = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
        const cdx = cx - this.lastPinchCx;
        const cdy = cy - this.lastPinchCy;
        const scale = this.lastPinchDist / dist; // >1 zooms out, <1 zooms in
        this.lastPinchCx = cx;
        this.lastPinchCy = cy;
        this.lastPinchDist = dist;
        this.handlers.onPinchPan?.(cdx, cdy, scale, cx, cy);
        return;
      }

      if (e.pointerId === this.primaryId) {
        this.handlers.onDrag?.({
          dx,
          dy,
          clientX: e.clientX,
          clientY: e.clientY,
          panMode: p.panMode || e.shiftKey,
          dtSec,
        });
      }
    });

    this.el.addEventListener("pointerup", (e) => this.finishPointer(e.pointerId, true));
    this.el.addEventListener("pointercancel", (e) => this.finishPointer(e.pointerId, false));
    this.el.addEventListener("lostpointercapture", (e) => this.finishPointer(e.pointerId, false));
    window.addEventListener("blur", () => this.cancelAll());
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) this.cancelAll();
    });

    this.el.addEventListener(
      "wheel",
      (e) => {
        if (this.handlers.shouldIgnoreTarget?.(e.target)) return;
        e.preventDefault();
        const h = this.el.clientHeight || 720;
        const [deltaX, deltaY] = normalizeWheelDeltas(e.deltaX, e.deltaY, e.deltaMode, h);
        if (Math.abs(deltaX) < 1e-4 && Math.abs(deltaY) < 1e-4) return;
        this.handlers.onWheel?.({
          deltaX,
          deltaY,
          isPinch: e.ctrlKey,
          clientX: e.clientX,
          clientY: e.clientY,
        });
      },
      { passive: false }
    );

    this.el.addEventListener("dblclick", (e) => {
      if (this.handlers.shouldIgnoreTarget?.(e.target)) return;
      this.handlers.onDoubleClick?.(e.clientX, e.clientY);
    });
  }
}
