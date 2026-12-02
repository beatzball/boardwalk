import type { GraphEdge } from './data.js';
import { ForceLayout, alongCurve, clusterHalo, curve, curvePath, type Point, type Scene, type View } from './layout.js';

export type Positions = Record<View, ReadonlyMap<string, Point>>;
const flight = 2_400;
const decay = 1_150;
const stepTime = 1_000 / 60;

function transform(x: number, y: number): string {
  return `translate(${x.toFixed(2)} ${y.toFixed(2)})`;
}

class MapDrawing {
  private readonly layout: ForceLayout;
  private readonly nodes: SVGGElement[];
  private readonly halos: { ellipse: SVGEllipseElement; label: SVGTextElement }[];
  private readonly edges: { track: SVGPathElement; wake: SVGPathElement; pulse: SVGGElement }[];
  private readonly fired = new Map<string, string>();
  private stepsLeft = 95;
  private lag = 0;

  constructor(private readonly svg: SVGSVGElement, private readonly view: View, private readonly scene: Scene, initial: ReadonlyMap<string, Point>) {
    this.layout = new ForceLayout(scene, view, initial);
    this.nodes = [...svg.querySelectorAll<SVGGElement>('.node')];
    this.halos = [...svg.querySelectorAll('.session')].map((group) => ({
      ellipse: group.querySelector('ellipse')!,
      label: group.querySelector('text')!,
    }));
    this.edges = [...svg.querySelectorAll('.edge')].map((group) => ({
      track: group.querySelector<SVGPathElement>('.track')!,
      wake: group.querySelector<SVGPathElement>('.wake')!,
      pulse: group.querySelector<SVGGElement>('.pulse')!,
    }));
  }

  positions(): Map<string, Point> {
    return new Map(this.layout.points.map(({ x, y }, index) => [this.scene.keys[index]!, { x, y }]));
  }

  frame(at: number, elapsed: number, edges: ReadonlyMap<string, GraphEdge>): boolean {
    // Hold picking targets still under the pointer and during keyboard
    // navigation. Prompt and reply signals can still follow the curves.
    const held = this.svg.matches(':hover, :focus-within');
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
      this.halos.forEach(({ ellipse, label }, index) => {
        const halo = clusterHalo(points, this.scene.groups[index]!.members, this.view);
        ellipse.setAttribute('cx', halo.x.toFixed(2));
        ellipse.setAttribute('cy', halo.y.toFixed(2));
        ellipse.setAttribute('rx', halo.rx.toFixed(2));
        ellipse.setAttribute('ry', halo.ry.toFixed(2));
        label.setAttribute('x', halo.x.toFixed(2));
        label.setAttribute('y', halo.top.toFixed(2));
      });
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
  private readonly phone = matchMedia('(max-width: 650px)');
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private drawings: Partial<Record<View, MapDrawing>> = {};
  private raf = 0;
  private before: number | null = null;
  private offset = 0;
  private paused = false;
  private scene: Scene | null = null;
  private initial: Positions | null = null;
  private edges: ReadonlyMap<string, GraphEdge> = new Map();

  constructor(private readonly root: ShadowRoot) {
    this.reduced.addEventListener('change', this.sync);
    this.phone.addEventListener('change', this.sync);
    document.addEventListener('visibilitychange', this.sync);
    root.addEventListener('focusout', this.sync);
    root.addEventListener('pointerout', this.sync);
  }

  positions(view: View): Map<string, Point> | undefined {
    return this.drawings[view]?.positions();
  }

  update(scene: Scene, initial: Positions, edges: ReadonlyMap<string, GraphEdge>, paused: boolean, at: number): void {
    this.offset = at - performance.now();
    if (this.scene !== scene) this.drawings = {};
    this.scene = scene;
    this.initial = initial;
    this.edges = edges;
    this.paused = paused;
    this.sync();
  }

  disconnect(): void {
    this.reduced.removeEventListener('change', this.sync);
    this.phone.removeEventListener('change', this.sync);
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
    const view = this.phone.matches ? 'phone' : 'desktop';
    const drawing = this.drawings[view] ??= new MapDrawing(
      this.root.querySelector<SVGSVGElement>(`.map-${view}`)!, view, this.scene!, this.initial![view],
    );
    if (drawing.frame(now + this.offset, elapsed, this.edges)) this.raf = requestAnimationFrame(this.frame);
    else this.stop();
  };
}
