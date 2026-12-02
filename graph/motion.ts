import { ForceLayout, alongCurve, clusterHalo, curve, curvePath, groups, initialPositions, links, type View } from './layout.js';

const cycle = 8_600;
const flight = 1_500;
const decay = 1_150;
const stepTime = 1_000 / 60;

function transform(x: number, y: number): string {
  return `translate(${x.toFixed(2)} ${y.toFixed(2)})`;
}

class MapDrawing {
  private readonly layout: ForceLayout;
  private readonly nodes: SVGGElement[];
  private readonly halos: { ellipse: SVGEllipseElement; label: SVGTextElement }[];
  private readonly edges: { track: SVGPathElement; wake: SVGPathElement | null; pulse: SVGGElement | null }[];
  private stepsLeft = 0;
  private lag = 0;

  constructor(private readonly svg: SVGSVGElement, private readonly view: View) {
    this.layout = new ForceLayout(view, initialPositions[view]);
    this.nodes = [...svg.querySelectorAll<SVGGElement>('.node')];
    this.halos = [...svg.querySelectorAll('.session')].map((group) => ({
      ellipse: group.querySelector('ellipse')!,
      label: group.querySelector('text')!,
    }));
    this.edges = [...svg.querySelectorAll('.edge')].map((group) => ({
      track: group.querySelector<SVGPathElement>('.track')!,
      wake: group.querySelector<SVGPathElement>('.wake'),
      pulse: group.querySelector<SVGGElement>('.pulse'),
    }));
  }

  frame(time: number, elapsed: number): void {
    // Keep targets still while someone moves the pointer between them or
    // tabs through them. Link activity can continue independently.
    const held = this.svg.matches(':hover, :focus-within');
    const signals = links.map(({ delay, reply, source, target }) => {
      if (delay === undefined) return null;
      const send = (time + cycle - (400 + delay * 1_000)) % cycle;
      const back = reply ? (time + cycle - (3_700 + delay * 900)) % cycle : cycle;
      const age = Math.min(send, back);
      if (age < elapsed && !held) {
        this.layout.stir(source, target);
        this.stepsLeft = 95;
      }
      return { age, returning: back < send };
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
        const halo = clusterHalo(points, groups[index]!.members, this.view);
        ellipse.setAttribute('cx', halo.x.toFixed(2));
        ellipse.setAttribute('cy', halo.y.toFixed(2));
        ellipse.setAttribute('rx', halo.rx.toFixed(2));
        ellipse.setAttribute('ry', halo.ry.toFixed(2));
        label.setAttribute('x', halo.x.toFixed(2));
        label.setAttribute('y', halo.top.toFixed(2));
      });
    }

    links.forEach(({ source, target }, index) => {
      const { track, wake, pulse } = this.edges[index]!;
      const signal = signals[index];
      if (!moved && !signal) return;
      const from = points[source]!;
      const to = points[target]!;
      const control = curve(from, to, index);
      if (moved) {
        const path = curvePath(from, control, to);
        track.setAttribute('d', path);
        wake?.setAttribute('d', path);
      }
      if (signal && wake && pulse) {
        const { age, returning } = signal;
        const energy = Math.max(0, 1 - (age - flight) / decay) * Math.min(1, age / 170);
        wake.style.opacity = Math.min(1, energy).toFixed(2);
        pulse.style.opacity = age < flight ? Math.max(0, Math.min(1, age / 100, (flight - age) / 160)).toFixed(2) : '0';
        if (age < flight) {
          const progress = age / flight;
          const point = alongCurve(from, control, to, returning ? 1 - progress : progress);
          pulse.setAttribute('transform', transform(point.x, point.y));
        }
      }
    });
  }
}

export class GraphMotion {
  private readonly phone = matchMedia('(max-width: 650px)');
  private readonly reduced = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly drawings: Partial<Record<View, MapDrawing>> = {};
  private raf = 0;
  private before: number | null = null;
  private time = 0;
  private paused = false;

  constructor(private readonly root: ShadowRoot) {
    this.reduced.addEventListener('change', this.sync);
    document.addEventListener('visibilitychange', this.sync);
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.sync();
  }

  disconnect(): void {
    this.reduced.removeEventListener('change', this.sync);
    document.removeEventListener('visibilitychange', this.sync);
    this.stop();
  }

  private stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.before = null;
  }

  private sync = (): void => {
    if (this.paused || this.reduced.matches || document.hidden) this.stop();
    else if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  };

  private frame = (now: number): void => {
    const elapsed = this.before === null ? 0 : Math.min(now - this.before, 50);
    this.before = now;
    this.time += elapsed;
    const view = this.phone.matches ? 'phone' : 'desktop';
    const drawing = this.drawings[view] ??= new MapDrawing(this.root.querySelector<SVGSVGElement>(`.map-${view}`)!, view);
    drawing.frame(this.time, elapsed);
    this.raf = requestAnimationFrame(this.frame);
  };
}
