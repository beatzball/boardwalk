import { edges, nodes, sessions } from './sample.js';

export interface Point { x: number; y: number }

export const views = {
  desktop: { width: 960, height: 540, scale: 1 },
  phone: { width: 360, height: 464, scale: 0.62 },
} as const;

export type View = keyof typeof views;

// These anchors give the sessions room to grow. Only their centres are
// prescribed. The forces decide the positions of the individual agents.
const anchors = {
  desktop: [[477, 268], [200, 142], [748, 135], [219, 411], [749, 410]],
  phone: [[179, 229], [87, 81], [273, 81], [87, 380], [273, 380]],
} as const;

const nodeIndexes = new Map([...nodes.keys()].map((id, index) => [id, index]));
export const groups = sessions.map(({ name, nodes }) => ({
  name, members: nodes.map(([id]) => nodeIndexes.get(id)!),
}));
export const links = edges.map((edge) => ({
  ...edge,
  source: nodeIndexes.get(edge.from)!,
  target: nodeIndexes.get(edge.to)!,
}));

interface Particle extends Point {
  vx: number;
  vy: number;
  fx: number;
  fy: number;
  group: number;
}

export class ForceLayout {
  readonly points: Particle[];
  private readonly springs: { source: Particle; target: Particle; length: number; strength: number }[];

  constructor(private readonly view: View, initial?: readonly Point[]) {
    const { scale } = views[view];
    this.points = groups.flatMap(({ members }, group) => {
      const [cx, cy] = anchors[view][group]!;
      return members.map((index, member) => {
        // A deterministic spiral avoids coincident seeds and keeps server
        // rendering and hydration on the same geometry.
        const angle = member * 2.39996 + group;
        const radius = Math.sqrt(member) * 24 * scale;
        const { x, y } = initial?.[index] ?? {
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
        };
        return { x, y, vx: 0, vy: 0, fx: 0, fy: 0, group };
      });
    });
    this.springs = links.map(({ source, target, delay }) => {
      const a = this.points[source]!;
      const b = this.points[target]!;
      const [ax, ay] = anchors[view][a.group]!;
      const [bx, by] = anchors[view][b.group]!;
      const local = a.group === b.group;
      return {
        source: a, target: b,
        length: local ? 48 * scale : Math.hypot(bx - ax, by - ay) * 0.66,
        strength: local ? 0.012 : delay === undefined ? 0.0015 : 0.0035,
      };
    });
  }

  /** Nudge both endpoints as a pulse leaves, with damping to settle the web again. */
  stir(source: number, target: number): void {
    const a = this.points[source]!;
    const b = this.points[target]!;
    const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const impulse = 1.7 * views[this.view].scale / distance;
    const x = (b.x - a.x) * impulse;
    const y = (b.y - a.y) * impulse;
    a.vx += x;
    a.vy += y;
    b.vx -= x;
    b.vy -= y;
  }

  step(): void {
    const { width, height, scale } = views[this.view];
    for (const point of this.points) {
      const [x, y] = anchors[this.view][point.group]!;
      point.fx = (x - point.x) * 0.018;
      point.fy = (y - point.y) * 0.018;
    }

    // At 70 nodes this is 2,415 pairs. Cap the range, then apply an extra
    // collision force at picking distance so nodes remain individually usable.
    const reach = (160 * scale) ** 2;
    const softening = (19 * scale) ** 2;
    const clearance = 41 * scale;
    for (const [i, a] of this.points.entries()) {
      for (let j = i + 1; j < this.points.length; j++) {
        const b = this.points[j]!;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const squared = dx * dx + dy * dy;
        if (squared >= reach) continue;
        const distance = Math.sqrt(squared) || 1;
        const repel = 1180 * scale ** 3 / (squared + softening) * (1 - squared / reach);
        const push = (repel + Math.max(0, clearance - distance) * 0.22) / distance;
        a.fx += dx * push;
        a.fy += dy * push;
        b.fx -= dx * push;
        b.fy -= dy * push;
      }
    }

    for (const { source: a, target: b, length, strength } of this.springs) {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distance = Math.hypot(dx, dy) || 1;
      const pull = (distance - length) * strength / distance;
      a.fx += dx * pull;
      a.fy += dy * pull;
      b.fx -= dx * pull;
      b.fy -= dy * pull;
    }

    const margin = 24 * scale;
    for (const point of this.points) {
      point.vx = (point.vx + point.fx) * 0.86;
      point.vy = (point.vy + point.fy) * 0.86;
      point.x = Math.min(width - margin, Math.max(margin, point.x + point.vx));
      point.y = Math.min(height - margin, Math.max(margin, point.y + point.vy));
    }
  }
}

function equilibrium(view: View): readonly Point[] {
  const layout = new ForceLayout(view);
  for (let i = 0; i < 145; i++) layout.step();
  return layout.points.map(({ x, y }) => ({ x, y }));
}

export const initialPositions = { desktop: equilibrium('desktop'), phone: equilibrium('phone') };

export function clusterHalo(points: readonly Point[], members: readonly number[], view: View) {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const index of members) {
    const { x, y } = points[index]!;
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const pad = 47 * views[view].scale;
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,
    top: Math.max(16, top - 24 * views[view].scale),
    rx: (right - left) * 0.56 + pad,
    ry: (bottom - top) * 0.62 + pad,
  };
}

export function curve(from: Point, to: Point, index: number): Point {
  const bend = index % 2 === 0 ? 0.19 : -0.16;
  return {
    x: (from.x + to.x) / 2 - (to.y - from.y) * bend,
    y: (from.y + to.y) / 2 + (to.x - from.x) * bend,
  };
}

export function curvePath(from: Point, control: Point, to: Point): string {
  return `M${from.x.toFixed(2)} ${from.y.toFixed(2)} Q${control.x.toFixed(2)} ${control.y.toFixed(2)} ${to.x.toFixed(2)} ${to.y.toFixed(2)}`;
}

export function alongCurve(from: Point, control: Point, to: Point, progress: number): Point {
  const rest = 1 - progress;
  const a = rest * rest;
  const b = 2 * rest * progress;
  const c = progress * progress;
  return { x: a * from.x + b * control.x + c * to.x, y: a * from.y + b * control.y + c * to.y };
}
