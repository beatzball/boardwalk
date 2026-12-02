import { html, isServer, svg } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { definePageData } from '@beatzball/litro';
import { LitroPage, pageReset } from '@beatzball/litro/runtime';
import { PAGE_HEAD, badgeStyles, harnessBadge, harnessMark, stateStyles, tokens } from '../components/tokens.js';
import { harnessText } from '../board/display.js';
import { graphStyles } from '../graph/styles.js';
import { repeat } from 'lit/directives/repeat.js';
import { emptyGraph, stateLabels, type GraphNode, type GraphSnapshot } from '../graph/data.js';
import { decodeGraph, loadGraph, parseGraph } from '../graph/page-data.js';
import { clusterHalo, curve, curvePath, equilibrium, freshness, makeScene, pointsOf, type View } from '../graph/layout.js';
import { GraphMotion, type Positions } from '../graph/motion.js';

export const pageData = definePageData(async (event) => ({
  ...(await loadGraph(event)),
  seoTitle: 'Fleet graph · boardwalk',
  seoHead: PAGE_HEAD,
}));

const EMPTY = emptyGraph();
const counts = ['working', 'needs-you', 'done', 'idle'] as const;

function marker(state: GraphNode['chip'], view: View) {
  switch (state) {
    case 'background':
    case 'working':
      return svg`<circle class="glow" r="27" fill=${`url(#working-${view})`}/>
        <circle class="dot" r="10"/><circle class="core" r="3"/>`;
    case 'failed':
    case 'needs-you':
      return svg`<circle class="glow" r="39" fill=${`url(#${state}-${view})`}/>
        <circle class="attention-ring" r="19"/><path class="dot" d="M0 -14 14 0 0 14 -14 0Z"/>
        <circle class="core" r="3.6"/>`;
    case 'done':
      return svg`<rect class="dot" x="-6" y="-6" width="12" height="12" rx="3"/>`;
    default:
      return svg`<circle class="dot" r="6.5"/>`;
  }
}

/**
 * Where a node's harness badge sits (issue #89): on the top right edge of
 * its marker, touching it, so on a crowded map each badge reads as its own
 * node's. Markers differ in size, so the place does too. The badge shows
 * when the node's name does: on a big map, a badge on every node covered
 * the names that matter (the selected node's, one that needs you).
 */
function badgeAt(state: GraphNode['chip']): string {
  switch (state) {
    case 'background':
    case 'working':
      return 'translate(11 -10) scale(0.85)';
    case 'failed':
    case 'needs-you':
      return 'translate(16 -15) scale(0.85)';
    default:
      return 'translate(8 -8) scale(0.85)';
  }
}

@customElement('page-graph')
export class GraphPage extends LitroPage {
  static styles = [pageReset, tokens, stateStyles, badgeStyles, graphStyles];

  @state() private selected: string | null = null;
  @state() private paused = false;
  @state() private live: GraphSnapshot | null = null;
  @state() private dropped = false;
  private seed: GraphSnapshot | null = null;
  private stream: EventSource | null = null;
  private motion: GraphMotion | null = null;
  private receivedAt = 0;
  private signature: string | null = null;
  private scene = makeScene([], []);
  private initial: Positions = { desktop: new Map(), phone: new Map() };

  connectedCallback(): void {
    super.connectedCallback();
    if (isServer) return;
    this.seed = decodeGraph(this.serverData);
    this.receivedAt = performance.now();
    document.addEventListener('visibilitychange', this.connect);
    this.connect();
    if (this.hasUpdated) this.requestUpdate();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (isServer) return;
    document.removeEventListener('visibilitychange', this.connect);
    this.stream?.close();
    this.stream = null;
    this.motion?.disconnect();
    this.motion = null;
  }

  private connect = (): void => {
    if (document.hidden) {
      this.stream?.close();
      this.stream = null;
      return;
    }
    if (this.stream) return;
    const stream = new EventSource('/api/graph');
    this.stream = stream;
    stream.onmessage = (event) => {
      if (this.stream !== stream) return;
      try {
        const graph = parseGraph(event.data);
        if (!graph) throw new Error('Unknown graph stream version');
        this.receivedAt = performance.now();
        this.live = graph;
        this.dropped = false;
      } catch {
        this.dropped = true;
      }
    };
    stream.onerror = () => { if (this.stream === stream) this.dropped = true; };
  };

  private graph(): GraphSnapshot {
    return this.live ?? (this.seed ??= decodeGraph(this.serverData) ?? EMPTY);
  }

  protected updated(): void {
    if (isServer || !this.isConnected) return;
    this.motion ??= new GraphMotion(this.shadowRoot!);
    const graph = this.graph();
    this.motion.update(this.scene, this.initial, new Map(graph.edges.map((edge) => [edge.id, edge])),
      this.paused || this.dropped, graph.at + performance.now() - this.receivedAt);
  }

  private prepare(graph: GraphSnapshot): void {
    const signature = JSON.stringify([
      graph.nodes.map(({ key, session }) => [key, session]),
      graph.edges.filter(({ from }) => from !== null).map(({ id, from, to }) => [id, from, to]),
    ]);
    if (signature === this.signature) return;
    this.signature = signature;
    const scene = makeScene(graph.nodes, graph.edges);
    const sameNodes = JSON.stringify(scene.keys) === JSON.stringify(this.scene.keys) &&
      JSON.stringify(scene.groups) === JSON.stringify(this.scene.groups);
    this.scene = scene;
    // A new connection should pull on the current web. When agents enter
    // or leave, use a settled layout so the next frame has no overlapping seeds.
    this.initial = {
      desktop: (sameNodes && this.motion?.positions('desktop')) || equilibrium(scene, 'desktop'),
      phone: (sameNodes && this.motion?.positions('phone')) || equilibrium(scene, 'phone'),
    };
  }

  private select(id: string): void {
    this.selected = id;
  }

  private onNodeKey(event: KeyboardEvent, id: string): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.select(id);
    }
  }

  private renderMap(view: View, graph: GraphSnapshot, selected: string | null) {
    const positions = pointsOf(this.scene, this.initial[view]);
    const { width, height } = this.scene.frames[view];
    const scale = view === 'phone' ? 0.68 : 1;
    const edges = new Map(graph.edges.map((edge) => [edge.id, edge]));
    const byKey = new Map(graph.nodes.map((node) => [node.key, node]));
    return svg`
      <svg class="map map-${view}" viewBox=${`0 0 ${width} ${height}`} role="group" aria-label="Agents grouped by session">
        <defs>
          <radialGradient id=${`working-${view}`} class="working-gradient">
            <stop offset="0" stop-opacity=".75"/><stop offset=".48" stop-opacity=".32"/><stop offset="1" stop-opacity="0"/>
          </radialGradient>
          ${['needs-you', 'failed'].map((chip) => svg`
            <radialGradient id=${`${chip}-${view}`} class=${`${chip}-gradient`}>
              <stop offset="0" stop-opacity=".95"/><stop offset=".54" stop-opacity=".48"/><stop offset="1" stop-opacity="0"/>
            </radialGradient>`)}
          ${this.scene.groups.map(({ name }, i) => svg`
            <radialGradient id=${`session-${view}-${i}`} class=${`session-gradient shade-${i % 5}`}>
              <stop offset="0" stop-opacity=".22"/><stop offset=".58" stop-opacity=".12"/><stop offset="1" stop-opacity="0"/>
            </radialGradient>`)}
        </defs>
        ${this.scene.groups.map(({ name, members }, index) => {
          const halo = clusterHalo(positions, members, view);
          return svg`
            <g class="session">
              <ellipse cx=${halo.x} cy=${halo.y} rx=${halo.rx} ry=${halo.ry} fill=${`url(#session-${view}-${index})`}/>
              <text class="session-label" text-anchor="middle" x=${halo.x} y=${halo.top}>${name}</text>
            </g>`;
        })}
        ${repeat(this.scene.links, ({ id }) => id, ({ id, source, target }, index) => {
          const edge = edges.get(id)!;
          const start = positions[source]!;
          const end = positions[target]!;
          const d = curvePath(start, curve(start, end, index), end);
          const related = selected === edge.from || selected === edge.to;
          return svg`
            <g class="edge ${edge.kind} ${related ? 'related' : ''}" style=${`--freshness:${freshness(edge, graph.at)}`}
               role="img" aria-label=${`${byKey.get(edge.from!)!.name} to ${byKey.get(edge.to)!.name}, ${edge.kind === 'send' ? 'prompt' : 'fan-out'}`}>
              <path class="track" d=${d}/>
              <path class="wake" d=${d}/>
              <g class="pulse"><circle class="pulse-aura" r=${8 * scale}/><circle class="pulse-head" r=${4.3 * scale}/></g>
            </g>`;
        })}
        ${repeat(graph.nodes, ({ key }) => key, (node, index) => {
          const { x, y } = positions[index]!;
          const label = node.name.length > 24 ? `${node.name.slice(0, 23)}…` : node.name;
          const showLabel = graph.nodes.length <= 10 || node.key === selected || node.chip === 'needs-you' || node.chip === 'failed';
          return svg`
            <g class="node ${node.chip}" transform=${`translate(${x.toFixed(2)} ${y.toFixed(2)})`} role="button" tabindex="0"
              aria-label=${`${node.name}, ${stateLabels[node.chip]}, ${node.session}, ${harnessText(node.harness ?? null)}`} aria-pressed=${node.key === selected}
              @click=${() => this.select(node.key)} @keydown=${(event: KeyboardEvent) => this.onNodeKey(event, node.key)}>
              <g transform=${`scale(${scale})`}>
                <circle class="target" r="19"/>
                <circle class="selection" r="19"/>
                ${marker(node.chip, view)}
                <g class="node-badge ${showLabel ? '' : 'secondary'}" transform=${badgeAt(node.chip)}>${harnessMark(node.harness ?? null)}</g>
                <text class="node-label ${showLabel ? '' : 'secondary'}" text-anchor="middle" y="29">${label}</text>
              </g>
            </g>`;
        })}
      </svg>`;
  }

  private renderSelection(graph: GraphSnapshot, node: GraphNode | undefined, byKey: Map<string, GraphNode>) {
    if (!node) return null;
    const connections = graph.edges.filter((edge) => edge.from === node.key || edge.to === node.key);
    return html`
      <section class="surface panel selection-panel" aria-labelledby="selected-heading">
        <p class="eyebrow">Selected agent</p>
        <div class="agent-heading">
          ${harnessBadge(node.harness ?? null)}
          <h2 id="selected-heading">${node.name}</h2>
          <span class="chip" data-chip=${node.chip}>${stateLabels[node.chip]}</span>
        </div>
        <p class="agent-session">${node.session}</p>
        ${node.reason ? html`<p class="attention-note sensitive" data-chip=${node.chip}>${node.reason}</p>` : null}
        <a class="agent-link" href=${`/card/${encodeURIComponent(node.key)}`}>Open card detail</a>
        <div class="connections">
          <h3>Connections <span>${connections.length}</span></h3>
          ${connections.length ? html`
            <ul>
              ${connections.map((edge) => {
                const outgoing = edge.from === node.key;
                const peer = byKey.get(outgoing ? edge.to : edge.from ?? '');
                const relation = edge.kind === 'fanout'
                  ? (outgoing ? 'Fan-out worker' : 'Fan-out lead')
                  : (outgoing ? 'Sent to' : 'Sent by');
                return html`<li>${peer ? html`
                  <button type="button" @click=${() => this.select(peer.key)}>
                    <span>${relation}</span><strong>${peer.name}</strong>
                  </button>` : html`
                  <p class="external-sender"><span>${relation}</span><strong class="sensitive">${edge.label}</strong></p>
                `}</li>`;
              })}
            </ul>` : html`<p>No recent connections.</p>`}
        </div>
      </section>`;
  }

  render() {
    const graph = this.graph();
    this.prepare(graph);
    const byKey = new Map(graph.nodes.map((node) => [node.key, node]));
    const selected = byKey.get(this.selected ?? '') ??
      graph.nodes.find(({ chip }) => chip === 'needs-you' || chip === 'failed') ?? graph.nodes[0];
    const sessions = new Set(graph.nodes.map(({ session }) => session));
    return html`
      <header class="masthead">
        <div class="masthead-inner">
          <a class="brand" href="/">boardwalk</a>
          <nav aria-label="Views">
            <a href="/">Board</a>
            <a href="/graph" aria-current="page">Fleet graph</a>
          </nav>
        </div>
      </header>
      <main>
        <div class="intro">
          <div>
            <h1>Fleet graph</h1>
            <p>${graph.nodes.length} ${graph.nodes.length === 1 ? 'agent' : 'agents'} · ${sessions.size}
              ${sessions.size === 1 ? 'group' : 'groups'}</p>
          </div>
          <dl class="status-counts" aria-label="Agent states">
            ${counts.map((chip) => html`
              <div class=${chip}>
                <dt>${stateLabels[chip]}</dt><dd><span class="state-mark"></span>
                  ${graph.nodes.filter((node) => node.chip === chip || (chip === 'working' && node.chip === 'background')).length}
                </dd>
              </div>`)}
          </dl>
        </div>
        ${this.dropped ? html`<p class="graph-warning" role="status">Live graph updates stopped. Reconnecting…</p>` : null}
        ${graph.warnings.length ? html`<ul class="graph-warning sensitive" aria-label="Warnings">
          ${graph.warnings.map(({ text }) => html`<li>${text}</li>`)}
        </ul>` : null}
        <div class="workspace">
          <section class="surface map-panel" aria-labelledby="map-heading">
            <div class="map-header">
              <h2 id="map-heading">Session map</h2>
              <button class="motion" type="button"
                @click=${() => { this.paused = !this.paused; }}>
                <span aria-hidden="true">${this.paused ? '▶' : 'Ⅱ'}</span> ${this.paused ? 'Resume motion' : 'Pause motion'}
              </button>
            </div>
            <div class="map-field ${this.paused || this.dropped ? 'paused' : ''}">
              ${this.renderMap('desktop', graph, selected?.key ?? null)}
              ${this.renderMap('phone', graph, selected?.key ?? null)}
              ${graph.nodes.length ? null : html`<p class="empty-map">No agents to show.</p>`}
            </div>
            <div class="map-footer">
              <span><i class="line-key"></i> Prompt</span>
              <span><i class="line-key fanout-key"></i> Fan-out</span>
              <span><i class="line-key older-key"></i> Older link</span>
              <span class="map-hint">Select an agent to inspect it</span>
            </div>
          </section>
          <aside aria-label="Fleet details">
            ${this.renderSelection(graph, selected, byKey)}
            <section class="surface panel" aria-labelledby="activity-heading">
              <h2 id="activity-heading">Recent activity</h2>
              ${graph.activity.length ? html`
                <ol class="activity">
                  ${graph.activity.map(({ at, node, text, detail }) => {
                    const agent = node === null ? undefined : byKey.get(node);
                    const date = new Date(at).toISOString();
                    const event = html`
                      <time datetime=${date} title=${date}>${date.slice(11, 19)}</time>
                      <span>${agent ? html`<strong>${agent.name}</strong> ` : null}${text}</span>
                      ${detail ? html`<small class="sensitive">${detail}</small>` : null}`;
                    return html`<li>${agent ? html`
                      <button type="button" @click=${() => this.select(agent.key)}>${event}</button>
                    ` : html`<div class="event">${event}</div>`}</li>`;
                  })}
                </ol>` : html`<p class="agent-session">No recent activity.</p>`}
            </section>
          </aside>
        </div>
      </main>
    `;
  }
}

export default GraphPage;
