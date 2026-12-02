import { html, isServer, svg } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { definePageData } from '@beatzball/litro';
import { LitroPage, pageReset } from '@beatzball/litro/runtime';
import { PAGE_HEAD, stateStyles, tokens } from '../components/tokens.js';
import { graphStyles } from '../graph/styles.js';
import { activity, defaultNode, edges, nodes, sessions, stateLabels } from '../graph/sample.js';
import { clusterHalo, curve, curvePath, groups, initialPositions, links, views, type View } from '../graph/layout.js';
import { GraphMotion } from '../graph/motion.js';

export const pageData = definePageData(async () => ({
  seoTitle: 'Fleet graph · boardwalk',
  seoHead: PAGE_HEAD,
}));

const stateCounts = Object.entries(stateLabels).map(([state, label]) => ({
  state, label, count: [...nodes.values()].filter((node) => node.state === state).length,
}));

function marker(state: keyof typeof stateLabels, view: View) {
  switch (state) {
    case 'working':
      return svg`<circle class="glow" r="27" fill=${`url(#working-${view})`}/>
        <circle class="dot" r="10"/><circle class="core" r="3"/>`;
    case 'needs-you':
      return svg`<circle class="glow" r="39" fill=${`url(#attention-${view})`}/>
        <circle class="attention-ring" r="19"/><path class="dot" d="M0 -14 14 0 0 14 -14 0Z"/>
        <circle class="core" r="3.6"/>`;
    case 'done':
      return svg`<rect class="dot" x="-6" y="-6" width="12" height="12" rx="3"/>`;
    case 'idle':
      return svg`<circle class="dot" r="6.5"/>`;
  }
}

@customElement('page-graph')
export class GraphPage extends LitroPage {
  static styles = [pageReset, tokens, stateStyles, graphStyles];

  @state() private selected = defaultNode;
  @state() private paused = false;
  private motion: GraphMotion | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    if (this.hasUpdated) this.requestUpdate();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.motion?.disconnect();
    this.motion = null;
  }

  protected updated(): void {
    if (isServer || !this.isConnected) return;
    this.motion ??= new GraphMotion(this.shadowRoot!);
    this.motion.setPaused(this.paused);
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

  private renderMap(view: View) {
    const positions = initialPositions[view];
    const { width, height } = views[view];
    const scale = view === 'phone' ? 0.68 : 1;
    return svg`
      <svg class="map map-${view}" viewBox=${`0 0 ${width} ${height}`} role="group" aria-label="Agents grouped by session">
        <defs>
          <radialGradient id=${`working-${view}`} class="working-gradient">
            <stop offset="0" stop-opacity=".75"/><stop offset=".48" stop-opacity=".32"/><stop offset="1" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id=${`attention-${view}`} class="attention-gradient">
            <stop offset="0" stop-opacity=".95"/><stop offset=".54" stop-opacity=".48"/><stop offset="1" stop-opacity="0"/>
          </radialGradient>
          ${groups.map(({ name }, i) => svg`
            <radialGradient id=${`session-${view}-${i}`} class="session-gradient" data-session=${name}>
              <stop offset="0" stop-opacity=".22"/><stop offset=".58" stop-opacity=".12"/><stop offset="1" stop-opacity="0"/>
            </radialGradient>`)}
        </defs>
        ${groups.map(({ name, members }, index) => {
          const halo = clusterHalo(positions, members, view);
          return svg`
            <g class="session" aria-hidden="true">
              <ellipse cx=${halo.x} cy=${halo.y} rx=${halo.rx} ry=${halo.ry} fill=${`url(#session-${view}-${index})`}/>
              <text class="session-label" text-anchor="middle" x=${halo.x} y=${halo.top}>${name}</text>
            </g>`;
        })}
        ${links.map(({ from, to, source, target, delay, kind }, index) => {
          const start = positions[source]!;
          const end = positions[target]!;
          const d = curvePath(start, curve(start, end, index), end);
          const selected = this.selected === from || this.selected === to;
          return svg`
            <g class="edge ${kind} ${delay === undefined ? 'older' : ''} ${selected ? 'related' : ''}" aria-hidden="true">
              <path class="track" d=${d}/>
              ${delay === undefined ? null : svg`
                <path class="wake" d=${d}/>
                <g class="pulse">
                  <circle class="pulse-aura" r=${8 * scale}/><circle class="pulse-head" r=${4.3 * scale}/>
                </g>`}
            </g>`;
        })}
        ${[...nodes.values()].map((node, index) => {
          const { x, y } = positions[index]!;
          const selected = this.selected === node.id;
          const label = node.showLabel && (view === 'desktop' || !['latency', 'compatibility', 'memory'].includes(node.id));
          // Keep the persistent labels clear of the busiest part of the web.
          const beside = view === 'desktop' && node.id === 'latency';
          const above = view === 'desktop' && (node.id === 'coordinator' || node.id === 'memory');
          return svg`
            <g class="node ${node.state}" transform=${`translate(${x.toFixed(2)} ${y.toFixed(2)})`} role="button" tabindex="0"
              aria-label=${`${node.name}, ${stateLabels[node.state]}, ${node.session}`} aria-pressed=${selected}
              @click=${() => this.select(node.id)} @keydown=${(event: KeyboardEvent) => this.onNodeKey(event, node.id)}>
              <g transform=${`scale(${scale})`}>
                <circle class="target" r="19"/>
                <circle class="selection" r="19"/>
                ${marker(node.state, view)}
                <text class="node-label ${label ? '' : 'secondary'}"
                  text-anchor=${beside ? 'start' : 'middle'} x=${beside ? 17 : 0}
                  y=${beside ? 4 : above ? -17 : 29}>${node.name}</text>
              </g>
            </g>`;
        })}
      </svg>`;
  }

  private renderSelection() {
    const node = nodes.get(this.selected)!;
    const connections = edges.filter((edge) => edge.from === node.id || edge.to === node.id);
    return html`
      <section class="surface panel selection-panel" aria-labelledby="selected-heading">
        <p class="eyebrow">Selected agent</p>
        <div class="agent-heading">
          <h2 id="selected-heading">${node.name}</h2>
          <span class="chip" data-chip=${node.state}>${stateLabels[node.state]}</span>
        </div>
        <p class="agent-session">${node.session} session</p>
        ${node.id === defaultNode ? html`
          <p class="attention-note">Waiting for the owner to approve the release.</p>
        ` : null}
        <div class="connections">
          <h3>Connections <span>${connections.length}</span></h3>
          ${connections.length ? html`
            <ul>
              ${connections.map((edge) => {
                const outgoing = edge.from === node.id;
                const peer = nodes.get(outgoing ? edge.to : edge.from)!;
                const relation = edge.kind === 'fanout'
                  ? (outgoing ? 'Fan-out worker' : 'Fan-out lead')
                  : (outgoing ? 'Sent to' : 'Sent by');
                return html`
                  <li>
                    <button type="button" @click=${() => this.select(peer.id)}>
                      <span>${relation}</span><strong>${peer.name}</strong>
                    </button>
                  </li>`;
              })}
            </ul>
          ` : html`<p>No recorded connections.</p>`}
        </div>
      </section>
    `;
  }

  render() {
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
            <p>${nodes.size} agents across ${sessions.length} tmux sessions <span class="sample-label">Sample data</span></p>
          </div>
          <dl class="status-counts" aria-label="Agent states">
            ${stateCounts.map(({ state, label, count }) => html`
              <div class=${state}>
                <dt>${label}</dt><dd><span class="state-mark"></span>${count}</dd>
              </div>`)}
          </dl>
        </div>
        <div class="workspace">
          <section class="surface map-panel" aria-labelledby="map-heading">
            <div class="map-header">
              <h2 id="map-heading">Session map</h2>
              <button class="motion" type="button"
                @click=${() => { this.paused = !this.paused; }}>
                <span aria-hidden="true">${this.paused ? '▶' : 'Ⅱ'}</span> ${this.paused ? 'Resume motion' : 'Pause motion'}
              </button>
            </div>
            <div class="map-field ${this.paused ? 'paused' : ''}">
              ${this.renderMap('desktop')}
              ${this.renderMap('phone')}
            </div>
            <div class="map-footer">
              <span><i class="line-key"></i> Prompt</span>
              <span><i class="line-key fanout-key"></i> Fan-out</span>
              <span><i class="line-key older-key"></i> Older link</span>
              <span class="map-hint">Select an agent to inspect it</span>
            </div>
          </section>
          <aside aria-label="Fleet details">
            ${this.renderSelection()}
            <section class="surface panel" aria-labelledby="activity-heading">
              <h2 id="activity-heading">Recent activity</h2>
              <ol class="activity">
                ${activity.map(({ time, node, action, kind, detail }) => html`
                  <li class=${kind}>
                    <button type="button" @click=${() => this.select(node)}>
                      <time datetime=${time}>${time}</time>
                      <span><strong>${nodes.get(node)!.name}</strong> ${action}</span>
                      <small>${detail}</small>
                    </button>
                  </li>`)}
              </ol>
            </section>
          </aside>
        </div>
      </main>
    `;
  }
}

export default GraphPage;
