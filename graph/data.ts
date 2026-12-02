import type { Chip, Warning } from '../board/card.js';

export const EDGE_LIFETIME_MS = 15 * 60_000;

export const stateLabels: Record<Chip, string> = {
  'needs-you': 'Needs you',
  failed: 'Failed',
  working: 'Working',
  background: 'Background work',
  waiting: 'Waiting',
  done: 'Done',
  idle: 'Idle',
  interrupted: 'Interrupted',
  unknown: 'Unknown',
  outside: 'Outside roost',
};

export interface GraphNode {
  key: string;
  name: string;
  session: string;
  chip: Chip;
  reason: string | null;
  /** The harness that runs the agent, for its badge (issue #89); null or absent when not known. */
  harness?: string | null;
}

export interface GraphEdge {
  id: string;
  from: string | null;
  /** The sender's recorded label, including labels with no matching node. */
  label: string;
  to: string;
  kind: 'send' | 'fanout';
  sentAt: number;
  returnedAt: number | null;
}

export interface GraphActivity {
  id: string;
  at: number;
  node: string | null;
  text: string;
  detail: string | null;
}

export interface GraphSnapshot {
  v: 1;
  at: number;
  nodes: GraphNode[];
  edges: GraphEdge[];
  activity: GraphActivity[];
  warnings: Warning[];
}

export function emptyGraph(at = 0): GraphSnapshot {
  return { v: 1, at, nodes: [], edges: [], activity: [], warnings: [] };
}
