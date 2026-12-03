import { EDGE_LIFETIME_MS, type GraphEdge, type GraphNode } from './data.js';

export interface Point { x: number; y: number }
export interface Bounds { left: number; top: number; right: number; bottom: number }

export const compactHalo = { rx: 119, ry: 75, minRx: 42, minRy: 23 } as const;

const firstSlots: readonly Point[] = [
  { x: 0, y: 0 }, { x: -385, y: -178 }, { x: 385, y: -178 },
  { x: -385, y: 178 }, { x: 385, y: 178 },
];

function groupCentre(slot: number): Point {
  return firstSlots[slot] ?? {
    x: ((slot - 5) % 3 - 1) * 385,
    y: 450 + Math.floor((slot - 5) / 3) * 285,
  };
}

export interface Scene {
  keys: string[];
  groups: { name: string; members: number[]; slot: number; centre: Point }[];
  links: { id: string; source: number; target: number }[];
}

/** Surviving groups keep their slot when the feed changes its order or membership. */
export function makeScene(nodes: readonly GraphNode[], edges: readonly GraphEdge[], previous?: Scene): Scene {
  const grouped = new Map<string, number[]>();
  const indexes = new Map<string, number>();
  nodes.forEach(({ key, session }, index) => {
    indexes.set(key, index);
    if (!grouped.has(session)) grouped.set(session, []);
    grouped.get(session)!.push(index);
  });
  const existing = new Map(previous?.groups.map(({ name, slot }) => [name, slot]));
  const occupied = new Set([...grouped.keys()].flatMap((name) => existing.has(name) ? [existing.get(name)!] : []));
  let nextSlot = 0;
  const groups = [...grouped].map(([name, members]) => {
    let slot = existing.get(name);
    if (slot === undefined) {
      while (occupied.has(nextSlot)) nextSlot++;
      slot = nextSlot++;
    }
    return { name, members, slot, centre: groupCentre(slot) };
  });
  const links = edges.flatMap(({ id, from, to }) => {
    const source = from === null ? undefined : indexes.get(from);
    const target = indexes.get(to);
    return source === undefined || target === undefined || source === target ? [] : [{ id, source, target }];
  });
  return { keys: nodes.map(({ key }) => key), groups, links };
}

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

  constructor(private readonly scene: Scene, initial?: ReadonlyMap<string, Point>) {
    const points: Particle[] = [];
    scene.groups.forEach(({ members, centre: { x: cx, y: cy } }, group) => {
      members.forEach((index, member) => {
        // A deterministic spiral avoids coincident seeds and keeps server
        // rendering and hydration on the same geometry.
        const angle = member * 2.39996 + group;
        const radius = Math.sqrt(member) * 28;
        const { x, y } = initial?.get(scene.keys[index]!) ?? {
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius,
        };
        points[index] = { x, y, vx: 0, vy: 0, fx: 0, fy: 0, group };
      });
    });
    this.points = points;
    this.springs = scene.links.map(({ source, target }) => {
      const a = this.points[source]!;
      const b = this.points[target]!;
      const { x: ax, y: ay } = scene.groups[a.group]!.centre;
      const { x: bx, y: by } = scene.groups[b.group]!.centre;
      const local = a.group === b.group;
      return {
        source: a, target: b,
        length: local ? 54 : Math.hypot(bx - ax, by - ay) * 0.66,
        strength: local ? 0.012 : 0.0035,
      };
    });
  }

  /** Nudge both endpoints as a pulse leaves, with damping to settle the web again. */
  stir(source: number, target: number): void {
    const a = this.points[source]!;
    const b = this.points[target]!;
    const distance = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const impulse = 1.7 / distance;
    const x = (b.x - a.x) * impulse;
    const y = (b.y - a.y) * impulse;
    a.vx += x;
    a.vy += y;
    b.vx -= x;
    b.vy -= y;
  }

  step(fixed?: ReadonlySet<Particle>): void {
    for (const point of this.points) {
      const { x, y } = this.scene.groups[point.group]!.centre;
      point.fx = (x - point.x) * 0.018;
      point.fy = (y - point.y) * 0.018;
    }

    // At 70 nodes this is 2,415 pairs. Cap the range, then apply an extra
    // collision force at picking distance so nodes remain individually usable.
    const reach = 160 ** 2;
    const softening = 19 ** 2;
    const clearance = 44;
    for (const [i, a] of this.points.entries()) {
      for (let j = i + 1; j < this.points.length; j++) {
        const b = this.points[j]!;
        const dx = a.x - b.x;
        const dy = a.y - b.y;
        const squared = dx * dx + dy * dy;
        if (squared >= reach) continue;
        const distance = Math.sqrt(squared) || 1;
        const repel = 1180 / (squared + softening) * (1 - squared / reach);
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

    for (const point of this.points) {
      if (fixed?.has(point)) continue;
      point.vx = (point.vx + point.fx) * 0.86;
      point.vy = (point.vy + point.fy) * 0.86;
      point.x += point.vx;
      point.y += point.vy;
    }
  }
}

export function equilibrium(scene: Scene, initial?: ReadonlyMap<string, Point>): ReadonlyMap<string, Point> {
  const layout = new ForceLayout(scene, initial);
  // Settle new picking targets around the surviving ones. A state-only or
  // link-only update need not move any target before the next animation.
  const fixed = new Set(layout.points.filter((_, index) => initial?.has(scene.keys[index]!)));
  if (fixed.size < layout.points.length) {
    for (let i = 0; i < 105; i++) layout.step(fixed);
  }
  return new Map(layout.points.map(({ x, y }, index) => [scene.keys[index]!, { x, y }]));
}

export function pointsOf(scene: Scene, positions: ReadonlyMap<string, Point>): Point[] {
  return scene.keys.map((key) => positions.get(key)!);
}

export function freshness(edge: GraphEdge, at: number): number {
  return Math.min(1, Math.max(0, 1 - (at - (edge.returnedAt ?? edge.sentAt)) / EDGE_LIFETIME_MS));
}

export function clusterHalo(points: readonly Point[], members: readonly number[]) {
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
  const pad = 40;
  return {
    x: (left + right) / 2,
    y: (top + bottom) / 2,

    rx: (right - left) * 0.55 + pad,
    ry: (bottom - top) * 0.55 + pad,
  };
}

export type Halo = ReturnType<typeof clusterHalo>;

export function haloBounds({ x, y, rx, ry }: Halo, name: string): Bounds {
  const halfWidth = Math.max(rx, labelWidth(name) / 2);
  return { left: x - halfWidth, right: x + halfWidth, top: y - ry - 18, bottom: y + ry };
}

export function labelWidth(name: string): number {
  return 48 + Math.min(name.length, 24) * 8;
}

export function unionBounds(bounds: readonly Bounds[]): Bounds {
  if (!bounds.length) return { left: -80, top: -70, right: 80, bottom: 70 };
  return bounds.reduce((a, b) => ({
    left: Math.min(a.left, b.left), right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom),
  }));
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
