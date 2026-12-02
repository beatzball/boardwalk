import { html, svg } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { definePageData } from '@beatzball/litro';
import { LitroPage, pageReset } from '@beatzball/litro/runtime';
import { tokens } from '../components/tokens.js';
import { graphStyles } from '../graph/styles.js';
import { activity, defaultNode, edges, mapLayout, nodes, sessions, stateLabels } from '../graph/sample.js';

export const pageData = definePageData(async () => ({
  seoTitle: 'Fleet graph · boardwalk',
  seoHead: '<meta name="color-scheme" content="light dark" />' +
    '<style>html,body{margin:0;background:#e7ecea}' +
    '@media (prefers-color-scheme:dark){html,body{background:#11191c}}</style>',
}));

const layouts = { desktop: mapLayout('desktop'), phone: mapLayout('phone') };
const stateCounts = Object.entries(stateLabels).map(([state, label]) => ({
  state, label, count: [...nodes.values()].filter((node) => node.state === state).length,
}));

function marker(state: keyof typeof stateLabels) {
  switch (state) {
    case 'working':
      return svg`<circle class="halo" r="14"/><circle class="dot" r="6.5"/><circle class="core" r="2"/>`;
    case 'needs-you':
      return svg`<circle class="attention-ring" r="14"/><path class="dot" d="M0 -8 8 0 0 8 -8 0Z"/><circle class="core" r="1.8"/>`;
    case 'done':
      return svg`<rect class="dot" x="-4.5" y="-4.5" width="9" height="9" rx="2"/>`;
    case 'idle':
      return svg`<circle class="dot" r="5"/>`;
  }
}

@customElement('page-graph')
export class GraphPage extends LitroPage {
  static styles = [pageReset, tokens, graphStyles];

  @state() private selected = defaultNode;
  @state() private paused = false;

  private select(id: string): void {
    this.selected = id;
  }

  private onNodeKey(event: KeyboardEvent, id: string): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.select(id);
    }
  }

  private renderMap(view: keyof typeof layouts) {
    const layout = layouts[view];
    const positions = new Map(layout.sessions.flatMap(({ nodes }) => nodes.map((p) => [p.node.id, p] as const)));
    return svg`
      <svg class="map map-${view}" viewBox=${layout.viewBox} role="group" aria-label="Agents grouped by session">
        ${layout.sessions.map((session) => svg`
          <g class="session">
            <rect class="zone" x=${session.x} y=${session.y} width=${layout.width} height=${layout.height} rx="10"/>
            <text class="zone-name" x=${session.x + 13} y=${session.y + (view === 'phone' ? 18 : 23)}>${session.name}</text>
            <text class="zone-count" text-anchor="end" x=${session.x + layout.width - 13}
              y=${session.y + (view === 'phone' ? 18 : 23)}>${session.nodes.length} agents</text>
          </g>`)}
        ${edges.map((edge) => {
          const from = positions.get(edge.from)!;
          const to = positions.get(edge.to)!;
          const selected = this.selected === edge.from || this.selected === edge.to;
          const dx = to.x - from.x;
          const dy = to.y - from.y;
          // Ease out of the origin and into the destination. On the phone,
          // lean sideways only when the two nodes are in separate zones.
          const d = edge.kind === 'fanout' || Math.abs(dx) < 12
            ? `M ${from.x} ${from.y} L ${to.x} ${to.y}`
            : view === 'phone' && !('older' in edge)
              ? `M ${from.x} ${from.y} C ${(from.x + to.x) / 2} ${from.y + dy * 0.15}, ${(from.x + to.x) / 2} ${to.y}, ${to.x} ${to.y}`
              : `M ${from.x} ${from.y} C ${from.x + dx * 0.66} ${from.y}, ${to.x - dx * 0.4} ${to.y}, ${to.x} ${to.y}`;
          return svg`
            <g class="edge ${edge.kind} ${'older' in edge ? 'older' : ''} ${selected ? 'related' : ''}" aria-hidden="true">
              <path class="track" d=${d}/>
              ${'older' in edge ? null : svg`
                <path class="pulse" pathLength="100" d=${d} style=${`animation-delay:${edge.delay}s`}/>
                ${'reply' in edge ? svg`
                  <path class="pulse return" pathLength="100" d=${d} style=${`animation-delay:${edge.delay + 3}s`}/>
                ` : null}
              `}
            </g>`;
        })}
        ${layout.sessions.flatMap((session) => session.nodes.map(({ node, x, y }) => {
          const selected = this.selected === node.id;
          const label = node.showLabel;
          return svg`
            <g class="node ${node.state}" transform=${`translate(${x} ${y})`} role="button" tabindex="0"
              aria-label=${`${node.name}, ${stateLabels[node.state]}, ${node.session}`} aria-pressed=${selected}
              @click=${() => this.select(node.id)} @keydown=${(event: KeyboardEvent) => this.onNodeKey(event, node.id)}>
              <circle class="target" r="13"/>
              <circle class="selection" r="13"/>
              ${marker(node.state)}
              <text class="node-label ${label ? '' : 'secondary'}" text-anchor="middle" y=${node.id === 'survey' ? -10 : view === 'phone' ? 16 : 20}>${node.name}</text>
            </g>`;
        }))}
      </svg>
    `;
  }

  private renderSelection() {
    const node = nodes.get(this.selected)!;
    const connections = edges.filter((edge) => edge.from === node.id || edge.to === node.id);
    return html`
      <section class="surface panel selection-panel" aria-labelledby="selected-heading">
        <p class="eyebrow">Selected agent</p>
        <div class="agent-heading">
          <h2 id="selected-heading">${node.name}</h2>
          <span class="badge ${node.state}">${stateLabels[node.state]}</span>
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
