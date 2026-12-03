import { compactHalo, type Bounds, type Point } from './layout.js';

interface Pose extends Point { scale: number }
type Size = { width: number; height: number };
export interface MapViewport { bounds: Bounds; compactRadius: Point }

const maxZoom = 5.2;
const mapTarget = '.node, .session';
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

function centre(bounds: Bounds): Point {
  return { x: (bounds.left + bounds.right) / 2, y: (bounds.top + bounds.bottom) / 2 };
}

function fitPose(bounds: Bounds, area: Bounds, limit = maxZoom): Pose {
  const world = centre(bounds);
  const screen = centre(area);
  const scale = Math.min(limit, (area.right - area.left) / (bounds.right - bounds.left),
    (area.bottom - area.top) / (bounds.bottom - bounds.top));
  return { x: screen.x - world.x * scale, y: screen.y - world.y * scale, scale };
}

export const overviewSize = { width: 150, height: 88 };

export function overviewPose(bounds: Bounds): Pose {
  return fitPose(bounds, { left: 5, top: 5, right: overviewSize.width - 5, bottom: overviewSize.height - 5 });
}

function midpoint(a: Point, b: Point): Point {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

interface GestureEvent extends Event {
  clientX?: number;
  clientY?: number;
  scale: number;
}

type WheelInput = Pick<WheelEvent, 'ctrlKey' | 'deltaMode' | 'deltaX' | 'deltaY' | 'timeStamp'>;
type WheelMode = 'pan' | 'zoom';

export class WheelGesture {
  private last: { at: number; mode: WheelMode } | null = null;

  modeFor(event: WheelInput): WheelMode {
    if (event.ctrlKey) return 'zoom';
    // Coarse vertical steps usually come from a mouse. Decide once for
    // each burst so an accelerating trackpad scroll stays in the same mode.
    const coarse = !event.deltaX && (event.deltaMode !== 0 || Math.abs(event.deltaY) >= 45);
    const firstMode = coarse ? 'zoom' : 'pan';
    const mode = this.last && event.timeStamp - this.last.at < 150 ? this.last.mode : firstMode;
    this.last = { at: event.timeStamp, mode };
    return mode;
  }
}

export class MapCamera {
  private pose: Pose = { x: 0, y: 0, scale: 1 };
  private size: Size = { width: 1, height: 1 };
  private area!: Bounds;
  private bounds!: Bounds;
  private visible!: Bounds;
  private fitZoom = 1;
  private fitted = true;
  private frame = 0;
  private gestureScale: number | null = null;
  private readonly wheelGesture = new WheelGesture();
  private readonly pointers = new Map<number, Point>();
  private drag: { id: number; origin: Point; target: Element; threshold: number } | null = null;
  private overviewDrag: { id: number; point: Point } | null = null;
  private readonly events = new AbortController();
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly world: SVGGElement;
  private readonly mini: SVGSVGElement;
  private readonly rectangle: SVGRectElement;
  private readonly output: HTMLOutputElement;
  private readonly zoomIn: HTMLButtonElement;
  private readonly zoomOut: HTMLButtonElement;

  private dragged = false;
  private handledTap = false;

  constructor(
    private readonly map: SVGSVGElement,
    root: ShadowRoot,
    private readonly onViewport: (view: MapViewport) => void,
    private readonly onBackgroundClick: () => void,
  ) {
    this.world = map.querySelector('.world')!;
    this.mini = root.querySelector('.overview-map')!;
    this.rectangle = this.mini.querySelector('.viewport')!;
    this.output = root.querySelector('.zoom-level')!;
    this.zoomIn = root.querySelector('.zoom-in')!;
    this.zoomOut = root.querySelector('.zoom-out')!;
    const options = { signal: this.events.signal };
    map.addEventListener('wheel', this.wheel, { ...options, passive: false });
    map.addEventListener('click', this.click, { ...options, capture: true });
    map.addEventListener('dblclick', this.doubleClick, options);
    map.addEventListener('pointerdown', this.pointerDown, options);
    map.addEventListener('pointermove', this.pointerMove, options);
    map.addEventListener('pointerleave', this.pointerLeave, options);
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
      map.addEventListener(type, this.pointerUp, options);
      this.mini.addEventListener(type, this.overviewEnd, options);
    }
    map.addEventListener('gesturestart', this.gesture, options);
    map.addEventListener('gesturechange', this.gesture, options);
    map.addEventListener('gestureend', this.gesture, options);
    this.mini.addEventListener('pointerdown', this.overviewStart, options);
    this.mini.addEventListener('pointermove', this.overviewMove, options);
    this.mini.addEventListener('keydown', this.overviewKey, options);
  }

  disconnect(): void {
    this.events.abort();
    cancelAnimationFrame(this.frame);
  }

  update(size: Size, area: Bounds, bounds: Bounds, visible: Bounds): void {
    if (!size.width || !size.height) return;
    const fit = fitPose(visible, area, 1.35);
    const changed = JSON.stringify([size, area, visible]) !== JSON.stringify([this.size, this.area, this.visible]);
    this.size = size;
    this.area = area;
    this.bounds = bounds;
    this.visible = visible;
    this.fitZoom = fitPose(bounds, area, 1.35).scale;
    this.map.removeAttribute('viewBox');
    if (this.fitted && changed && !this.frame) this.pose = fit;
    this.paint();
  }

  fit(animate = true): void {
    this.move(fitPose(this.visible, this.area, 1.35), animate, true);
  }

  frameBounds(bounds: Bounds): void {
    this.move(fitPose(bounds, this.area, 2.35), true);
  }

  frameGroups(bounds: Bounds): void {
    this.move(fitPose(bounds, this.area, this.fitZoom * 1.88), true);
  }

  reveal(point: Point): void {
    const { scale, x, y } = this.pose;
    const at = { x: x + point.x * scale, y: y + point.y * scale };
    const { left, right, top, bottom } = this.area;
    if (at.x < left || at.x > right || at.y < top || at.y > bottom) {
      const target = centre(this.area);
      this.move({ x: target.x - point.x * scale, y: target.y - point.y * scale, scale }, true);
    } else if (this.frame) {
      // A glide toward the previous focus target could carry this one out of view.
      this.move(this.pose, false);
    }
  }

  zoom(factor: number): void {
    this.zoomAt(centre(this.area), factor, true);
  }

  private get minZoom(): number {
    return Math.min(0.62, this.fitZoom * 0.55);
  }

  private paint(): void {
    const { x, y, scale } = this.pose;
    this.world.setAttribute('transform', `translate(${x.toFixed(3)} ${y.toFixed(3)}) scale(${scale.toFixed(5)})`);
    // Relative to fit, so a phone and a desktop start at the same level.
    const ratio = scale / this.fitZoom;
    const detail = ratio < 0.76 ? 'compact' : ratio < 2.13 ? 'middle' : 'close';
    if (this.map.dataset.detail !== detail) this.map.dataset.detail = detail;
    const bounds = {
      left: -x / scale,
      top: -y / scale,
      right: (this.size.width - x) / scale,
      bottom: (this.size.height - y) / scale,
    };
    const compactRadius = {
      x: Math.max(compactHalo.rx, compactHalo.minRx / scale),
      y: Math.max(compactHalo.ry, compactHalo.minRy / scale),
    };
    if (detail === 'compact') {
      // Keep summary content legible even as the world under it shrinks.
      this.world.style.setProperty('--summary-content-scale', String(Math.max(1, 1 / scale)));
      this.world.style.setProperty('--summary-halo-x', String(compactRadius.x / compactHalo.rx));
      this.world.style.setProperty('--summary-halo-y', String(compactRadius.y / compactHalo.ry));
    }
    this.onViewport({ bounds, compactRadius });
    const level = `${Math.round(ratio * 100)}%`;
    if (this.output.value !== level) this.output.value = level;
    this.zoomIn.disabled = scale >= maxZoom - 0.001;
    this.zoomOut.disabled = scale <= this.minZoom + 0.001;
    const mini = overviewPose(this.bounds);
    // Clip the projected viewport so it can always be grabbed while at fit.
    const left = clamp(mini.x - x / scale * mini.scale, 1, overviewSize.width - 1);
    const top = clamp(mini.y - y / scale * mini.scale, 1, overviewSize.height - 1);
    const right = clamp(mini.x + (this.size.width - x) / scale * mini.scale, 1, overviewSize.width - 1);
    const bottom = clamp(mini.y + (this.size.height - y) / scale * mini.scale, 1, overviewSize.height - 1);
    this.rectangle.setAttribute('x', String(left));
    this.rectangle.setAttribute('y', String(top));
    this.rectangle.setAttribute('width', String(right - left));
    this.rectangle.setAttribute('height', String(bottom - top));
  }

  private move(target: Pose, animate: boolean, fitted = false): void {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.fitted = fitted;
    if (!animate || this.reduced.matches) {
      this.pose = target;
      this.paint();
      return;
    }
    const start = this.pose;
    const began = performance.now();
    const draw = (now: number) => {
      const progress = clamp((now - began) / 370, 0, 1);
      const eased = 1 - (1 - progress) ** 3;
      const mix = (a: number, b: number) => a + (b - a) * eased;
      this.pose = { x: mix(start.x, target.x), y: mix(start.y, target.y), scale: mix(start.scale, target.scale) };
      this.paint();
      this.frame = progress < 1 ? requestAnimationFrame(draw) : 0;
      if (!this.frame && this.fitted) {
        this.pose = fitPose(this.visible, this.area, 1.35);
        this.paint();
      }
    };
    this.frame = requestAnimationFrame(draw);
  }

  private zoomAt(point: Point, factor: number, animate = false, destination = point): void {
    const { scale, x, y } = this.pose;
    const zoom = clamp(scale * factor, this.minZoom, maxZoom);
    const ratio = zoom / scale;
    this.move({ x: destination.x - (point.x - x) * ratio, y: destination.y - (point.y - y) * ratio, scale: zoom }, animate);
  }

  private pan(dx: number, dy: number): void {
    const { x, y, scale } = this.pose;
    const { width, height } = this.size;
    const { left, top, right, bottom } = this.bounds;
    // Leave some of the world reachable after a long drag into empty space.
    this.move({
      x: clamp(x + dx, width * 0.12 - right * scale, width * 0.88 - left * scale),
      y: clamp(y + dy, height * 0.12 - bottom * scale, height * 0.88 - top * scale),
      scale,
    }, false);
  }

  private local(clientX: number, clientY: number): Point {
    const box = this.map.getBoundingClientRect();
    return { x: clientX - box.left, y: clientY - box.top };
  }

  private wheel = (event: WheelEvent): void => {
    event.preventDefault();
    const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? this.size.height : 1;
    if (this.wheelGesture.modeFor(event) === 'zoom') {
      if (this.gestureScale !== null || this.pointers.size > 1) return;
      const factor = Math.exp(clamp(-event.deltaY * unit * (event.ctrlKey ? 0.012 : 0.0025), -0.65, 0.65));
      this.zoomAt(this.local(event.clientX, event.clientY), factor);
    } else {
      this.pan(-event.deltaX * unit, -event.deltaY * unit);
    }
  };

  private doubleClick = (event: MouseEvent): void => {
    if (this.dragged) return;
    event.preventDefault();
    this.zoomAt(this.local(event.clientX, event.clientY), 1.45, true);
  };

  private click = (event: MouseEvent): void => {
    if ((this.dragged || this.handledTap) && event.detail > 0) {
      // Swallow compatibility clicks after a captured drag or a handled tap.
      event.stopImmediatePropagation();
      return;
    }
    if (!(event.target as Element).closest(mapTarget)) this.onBackgroundClick();
  };

  private pointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const origin = this.local(event.clientX, event.clientY);
    if (!this.pointers.size) {
      this.dragged = false;
      this.handledTap = false;
      this.drag = {
        id: event.pointerId, origin, target: event.target as Element,
        threshold: event.pointerType === 'touch' ? 8 : 4,
      };
    }
    this.pointers.set(event.pointerId, origin);
    if (this.pointers.size === 2) {
      this.dragged = true;
      this.drag = null;
      this.map.classList.remove('dragging');
      for (const id of this.pointers.keys()) this.map.setPointerCapture(id);
    }
  };

  private pointerMove = (event: PointerEvent): void => {
    const before = this.pointers.get(event.pointerId);
    if (!before) return;
    const after = this.local(event.clientX, event.clientY);
    this.pointers.set(event.pointerId, after);
    if (this.pointers.size === 2) {
      const other = [...this.pointers].find(([id]) => id !== event.pointerId)![1];
      const previous = distance(before, other);
      if (previous > 0) this.zoomAt(midpoint(before, other), distance(after, other) / previous, false, midpoint(after, other));
    } else if (this.drag?.id === event.pointerId) {
      const from = this.dragged ? before : this.drag.origin;
      if (!this.dragged) {
        if (distance(from, after) < this.drag.threshold) return;
        // Leave the original hit target alone until a tap becomes a drag.
        this.dragged = true;
        this.map.setPointerCapture(event.pointerId);
        this.map.classList.add('dragging');
      }
      this.pan(after.x - from.x, after.y - from.y);
    }
  };

  private pointerLeave = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && !this.map.hasPointerCapture(event.pointerId)) this.pointerUp(event);
  };

  private pointerUp = (event: PointerEvent): void => {
    // A touch on a node starts with implicit capture on the node. The
    // bubbled loss during transfer to the map leaves that finger active.
    if (event.type === 'lostpointercapture' && this.map.hasPointerCapture(event.pointerId)) return;
    this.pointers.delete(event.pointerId);
    const drag = this.drag;
    if (drag?.id !== event.pointerId) return;
    this.drag = null;
    this.map.classList.remove('dragging');
    // A tap can receive pointer-up without a synthesized click, especially
    // just after a swipe. Route it to the same activation as a mouse click.
    if (event.type === 'pointerup' && event.pointerType === 'touch' && !this.dragged &&
      distance(drag.origin, this.local(event.clientX, event.clientY)) < drag.threshold) {
      this.handledTap = true;
      drag.target.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: event.shiftKey }));
    }
  };

  private gesture = (raw: Event): void => {
    const event = raw as GestureEvent;
    event.preventDefault();
    if (event.type === 'gestureend') {
      this.gestureScale = null;
      return;
    }
    if (event.type === 'gesturechange' && this.gestureScale && this.pointers.size < 2) {
      const point = event.clientX === undefined || event.clientY === undefined
        ? centre(this.area) : this.local(event.clientX, event.clientY);
      this.zoomAt(point, event.scale / this.gestureScale);
    }
    this.gestureScale = event.scale || 1;
  };

  private overviewPoint(event: PointerEvent): Point {
    const matrix = this.mini.getScreenCTM()!;
    return new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
  }

  private overviewStart = (event: PointerEvent): void => {
    if (event.button !== 0) return;
    const point = this.overviewPoint(event);
    if (event.target !== this.rectangle) {
      const mini = overviewPose(this.bounds);
      const { width, height } = this.size;
      const { scale } = this.pose;
      this.move({
        x: width / 2 - (point.x - mini.x) / mini.scale * scale,
        y: height / 2 - (point.y - mini.y) / mini.scale * scale,
        scale,
      }, false);
    }
    this.overviewDrag = { id: event.pointerId, point };
    this.mini.setPointerCapture(event.pointerId);
  };

  private overviewMove = (event: PointerEvent): void => {
    const drag = this.overviewDrag;
    if (event.pointerId !== drag?.id) return;
    const point = this.overviewPoint(event);
    const ratio = this.pose.scale / overviewPose(this.bounds).scale;
    this.pan((drag.point.x - point.x) * ratio, (drag.point.y - point.y) * ratio);
    drag.point = point;
  };

  private overviewEnd = (event: PointerEvent): void => {
    if (event.pointerId === this.overviewDrag?.id) this.overviewDrag = null;
  };

  private overviewKey = (event: KeyboardEvent): void => {
    const steps: Record<string, Point> = {
      ArrowLeft: { x: 40, y: 0 }, ArrowRight: { x: -40, y: 0 },
      ArrowUp: { x: 0, y: 40 }, ArrowDown: { x: 0, y: -40 },
    };
    const step = steps[event.key];
    if (!step) return;
    event.preventDefault();
    this.pan(step.x, step.y);
  };
}
