import type { H3Event } from 'h3';
import { emptyGraph, type GraphSnapshot } from './data.js';

type GraphLoader = (event: H3Event) => Promise<GraphSnapshot>;
let loader: GraphLoader | null = null;

export function setGraphLoader(next: GraphLoader): void {
  loader = next;
}

export async function loadGraph(event: H3Event): Promise<{ graph: string }> {
  const graph = await loader?.(event) ?? emptyGraph();
  // The page data is in a script element. A pane name must never reach the
  // HTML parser as markup, even though the script only carries JSON.
  return { graph: JSON.stringify(graph).replace(/</g, '\\u003c') };
}

export function decodeGraph(value: unknown): GraphSnapshot | null {
  const raw = (value as { graph?: unknown } | null)?.graph;
  if (typeof raw !== 'string') return null;
  try {
    return parseGraph(raw);
  } catch {
    return null;
  }
}

export function parseGraph(raw: string): GraphSnapshot | null {
  const data = JSON.parse(raw) as Partial<GraphSnapshot> | null;
  return data?.v === 1 && Number.isFinite(data.at) &&
    Array.isArray(data.nodes) && Array.isArray(data.edges) &&
    Array.isArray(data.activity) && Array.isArray(data.warnings) ? data as GraphSnapshot : null;
}
