import type { GraphEdge } from './data.js';
import type { MapViewport } from './camera.js';
import { ForceLayout, alongCurve, clusterHalo, curve, curvePath, labelWidth, type Point, type Scene } from './layout.js';

export type Positions = ReadonlyMap<string, Point>;
const flight = 2_400;
const decay = 1_150;
const stepTime = 1_000 / 60;

function transform(x: number, y: number): string {
  return `translate(${x.toFixed(2)} ${y.toFixed(2)})`;
}

class MapDrawing {
  private readonly layout: ForceLayout;
  private readonly nodes: SVGGElement[];
  private readonly halos: { ellipse: SVGEllipseElement; label: SVGGElement; summary: SVGGElement }[];
  private geometry: ReturnType<typeof clusterHalo>[];
  private viewport: MapViewport | null = null;
  private readonly edges: { track: SVGPathElement; wake: SVGPathElement; pulse: SVGGElement }[];
  private readonly fired = new Map<string, string>();
  private stepsLeft = 95;
  private lag = 0;

  constructor(private readonly svg: SVGSVGElement, private readonly scene: Scene, initial: ReadonlyMap<string, Point>) {
    this.layout = new ForceLayout(scene, initial);
    this.nodes = [...svg.querySelectorAll<SVGGElement>('.node')];
    this.halos = [...svg.querySelectorAll('.session')].map((group) => ({
      ellipse: group.querySelector('ellipse')!,
      label: group.querySelector<SVGGElement>('.session-label')!,
      summary: group.querySelector<SVGGElement>('.compact-summary')!,
    }));
    this.geometry = scene.groups.map(({ members }) => clusterHalo(this.layout.points, members));
    this.edges = [...svg.querySelectorAll('.edge')].map((group) => ({
      track: group.querySelector<SVGPathElement>('.track')!,
      wake: group.querySelector<SVGPathElement>('.wake')!,
      pulse: group.querySelector<SVGGElement>('.pulse')!,
    }));
  }

  positions(): Map<string, Point> {
    return new Map(this.layout.points.map(({ x, y }, index) => [this.scene.keys[index]!, { x, y }]));
  }

  cull(viewport: MapViewport): void {
    this.viewport = viewport;
    const { bounds: view, compactRadius } = viewport;
    // These tests use world coordinates only. Camera movement does not
    // measure each SVG element or remove keyboard targets from the scene.
    const outside = (x: number, y: number, rx: number, ry: number) =>
      x + rx < view.left || x - rx > view.right || y + ry < view.top || y - ry > view.bottom;
    this.nodes.forEach((node, index) => {
      const { x, y } = this.layout.points[index]!;
      node.toggleAttribute('data-offscreen', outside(x, y, 42, 42));
      node.toggleAttribute('data-label-offscreen', outside(x, y + 34, 100, 18));
    });
    this.halos.forEach(({ label, summary }, index) => {
      const { x, y, ry } = this.geometry[index]!;
      label.toggleAttribute('data-offscreen', outside(x, y - ry, labelWidth(this.scene.groups[index]!.name) / 2, 14));
      summary.toggleAttribute('data-offscreen', outside(x, y, compactRadius.x + 1, compactRadius.y + 1));
    });
  }

  frame(at: number, elapsed: number, edges: ReadonlyMap<string, GraphEdge>): boolean {
    // Hold picking targets still under the pointer and during keyboard
    // navigation. Prompt and reply signals can still follow the curves.
    const held = this.svg.matches('.dragging') ||
      this.svg.querySelector('.node:hover, .node:focus-visible, .session:focus-visible') !== null;
    const signals = this.scene.links.map(({ id, source, target }) => {
      const edge = edges.get(id)!;
      const returning = edge.returnedAt !== null;
      const timestamp = edge.returnedAt ?? edge.sentAt;
      const age = Math.max(0, at - timestamp);
      if (age >= flight + decay) return null;
      const signal = `${returning ? 'reply' : 'send'}:${timestamp}`;
      if (!held && this.fired.get(id) !== signal) {
        this.fired.set(id, signal);
        this.layout.stir(source, target);
        this.stepsLeft = 95;
      }
      return { age, returning };
    });

    this.lag += elapsed;
    const available = Math.floor(this.lag / stepTime);
    this.lag -= available * stepTime;
    const steps = held ? 0 : Math.min(available, this.stepsLeft);
    for (let i = 0; i < steps; i++) this.layout.step();
    this.stepsLeft -= steps;
    const moved = steps > 0;

    const { points } = this.layout;
    if (moved) {
      this.nodes.forEach((node, index) => {
        const { x, y } = points[index]!;
        node.setAttribute('transform', transform(x, y));
      });
      this.halos.forEach(({ ellipse, label, summary }, index) => {
        const halo = clusterHalo(points, this.scene.groups[index]!.members);
        this.geometry[index] = halo;
        ellipse.setAttribute('cx', halo.x.toFixed(2));
        ellipse.setAttribute('cy', halo.y.toFixed(2));
        ellipse.setAttribute('rx', halo.rx.toFixed(2));
        ellipse.setAttribute('ry', halo.ry.toFixed(2));
        label.setAttribute('transform', transform(halo.x, halo.y - halo.ry));
        summary.setAttribute('transform', transform(halo.x, halo.y));
      });
      if (this.viewport) this.cull(this.viewport);
    }

    this.scene.links.forEach(({ source, target }, index) => {
      const { track, wake, pulse } = this.edges[index]!;
      const signal = signals[index];
      if (!moved && !signal && !pulse.style.opacity && !wake.style.opacity) return;
      const from = points[source]!;
      const to = points[target]!;
      const control = curve(from, to, index);
      if (moved) {
        const path = curvePath(from, control, to);
        track.setAttribute('d', path);
        wake.setAttribute('d', path);
      }
      if (!signal) {
        wake.style.removeProperty('opacity');
        pulse.style.removeProperty('opacity');
        pulse.removeAttribute('data-direction');
        return;
      }
      const { age, returning } = signal;
      const energy = Math.max(0, 1 - (age - flight) / decay) * Math.min(1, age / 130);
      wake.style.opacity = Math.min(1, energy).toFixed(2);
      pulse.style.opacity = age < flight ? Math.max(0, Math.min(1, age / 70, (flight - age) / 170)).toFixed(2) : '0';
      if (age < flight) {
        const direction = returning ? 'reply' : 'send';
        if (pulse.getAttribute('data-direction') !== direction) pulse.setAttribute('data-direction', direction);
        const progress = age / flight;
        const point = alongCurve(from, control, to, returning ? 1 - progress : progress);
        pulse.setAttribute('transform', transform(point.x, point.y));
      }
    });

    return this.stepsLeft > 0 && !held || signals.some(Boolean);
  }
}

export class GraphMotion {
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private drawing: MapDrawing | null = null;
  private raf = 0;
  private before: number | null = null;
  private offset = 0;
  private paused = false;
  private scene: Scene | null = null;
  private edges: ReadonlyMap<string, GraphEdge> = new Map();

  constructor(private readonly root: ShadowRoot) {
    this.reduced.addEventListener('change', this.sync);
    document.addEventListener('visibilitychange', this.sync);
    root.addEventListener('focusout', this.sync);
    root.addEventListener('pointerout', this.sync);
  }

  positions(): Map<string, Point> | undefined {
    return this.drawing?.positions();
  }

  cull(viewport: MapViewport): void {
    this.drawing?.cull(viewport);
  }

  update(scene: Scene, initial: Positions, edges: ReadonlyMap<string, GraphEdge>, paused: boolean, at: number): void {
    this.offset = at - performance.now();
    if (this.scene !== scene || !this.drawing) {
      this.drawing = new MapDrawing(this.root.querySelector<SVGSVGElement>('.map')!, scene, initial);
    }
    this.scene = scene;
    this.edges = edges;
    this.paused = paused;
    this.sync();
  }

  disconnect(): void {
    this.reduced.removeEventListener('change', this.sync);
    document.removeEventListener('visibilitychange', this.sync);
    this.root.removeEventListener('focusout', this.sync);
    this.root.removeEventListener('pointerout', this.sync);
    this.stop();
  }

  private stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.before = null;
  }

  private sync = (): void => {
    if (this.paused || this.reduced.matches || document.hidden) this.stop();
    else if (this.scene && !this.raf) this.raf = requestAnimationFrame(this.frame);
  };

  private frame = (now: number): void => {
    const elapsed = this.before === null ? 0 : Math.min(now - this.before, 50);
    this.before = now;
    const drawing = this.drawing!;
    if (drawing.frame(now + this.offset, elapsed, this.edges)) this.raf = requestAnimationFrame(this.frame);
    else this.stop();
  };
}
