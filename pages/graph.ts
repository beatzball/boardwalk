import { html, isServer, svg } from 'lit';
import { customElement, state } from 'lit/decorators.js';
import { definePageData } from '@beatzball/litro';
import { LitroPage, pageReset } from '@beatzball/litro/runtime';
import { PAGE_HEAD, badgeStyles, harnessBadge, harnessMark, stateStyles, tokens } from '../components/tokens.js';
import { harnessText } from '../board/display.js';
import { NO_FILTER, sessionSelected, sessionShown, toggled } from '../board/sessions.js';
import type { Chip } from '../board/card.js';
import { graphStyles } from '../graph/styles.js';
import { repeat } from 'lit/directives/repeat.js';
import { emptyGraph, stateLabels, type GraphNode, type GraphSnapshot } from '../graph/data.js';
import { decodeGraph, loadGraph, parseGraph } from '../graph/page-data.js';
import { clusterHalo, compactHalo, curve, curvePath, equilibrium, freshness, haloBounds, labelWidth, makeScene, pointsOf, unionBounds } from '../graph/layout.js';
import { MapCamera, overviewPose, overviewSize } from '../graph/camera.js';
import { GraphMotion, type Positions } from '../graph/motion.js';

export const pageData = definePageData(async (event) => ({
  ...(await loadGraph(event)),
  seoTitle: 'Fleet graph · boardwalk',
  seoHead: PAGE_HEAD,
}));

const EMPTY = emptyGraph();
const primaryStates: readonly Chip[] = ['working', 'needs-you', 'done', 'idle'];
const layoutKey = 'boardwalk:fleet-map:group-layout';
type MapGroup = ReturnType<typeof makeScene>['groups'][number];

function tally(nodes: readonly GraphNode[]) {
  const counts = new Map(primaryStates.map((chip) => [chip, 0]));
  for (const node of nodes) {
    const chip = node.chip === 'background' ? 'working' : node.chip;
    counts.set(chip, (counts.get(chip) ?? 0) + 1);
  }
  return counts;
}

function abbreviated(name: string, limit = 24): string {
  return name.length > limit ? `${name.slice(0, limit - 1)}…` : name;
}

function attentionRank({ chip }: GraphNode): number {
  return chip === 'needs-you' || chip === 'waiting' || chip === 'failed' ? 0 : 1;
}

function marker(state: GraphNode['chip']) {
  switch (state) {
    case 'background':
    case 'working':
      return svg`<circle class="glow" r="27" fill="url(#working-glow)"/>
        <circle class="dot" r="8"/><circle class="core" r="2.7"/>`;
    case 'failed':
    case 'needs-you':
      return svg`<circle class="glow" r="39" fill=${`url(#${state}-glow)`}/>
        <circle class="attention-ring" r="17"/><path class="dot" d="M0 -12 12 0 0 12 -12 0Z"/>
        <circle class="core" r="3.6"/>`;
    case 'done':
      return svg`<rect class="dot" x="-5" y="-5" width="10" height="10" rx="3"/>`;
    default:
      return svg`<circle class="dot" r="5.5"/>`;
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
      return 'translate(9 -9) scale(0.85)';
    case 'failed':
    case 'needs-you':
      return 'translate(14 -13) scale(0.85)';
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
  private initial: Positions = new Map();
  private camera: MapCamera | null = null;
  private resize: ResizeObserver | null = null;
  private observedInspector: Element | null = null;
  private pendingFrame: { group: string } | { groups: string[] } | { agent: string; zoom: boolean } | { fit: true } | null = null;
  @state() private selectedGroups: string[] = [];
  @state() private filter = NO_FILTER;
  @state() private vertical = false;
  @state() private collapsed = false;
  @state() private query = '';

  private lastLayout: boolean | null = null;

  connectedCallback(): void {
    super.connectedCallback();
    if (isServer) return;
    this.seed = decodeGraph(this.serverData);
    this.receivedAt = performance.now();
    try {
      this.vertical = localStorage.getItem(layoutKey) === 'vertical';
    } catch {
      // The current visit can still use either layout with storage disabled.
    }
    document.addEventListener('keydown', this.keys);
    document.addEventListener('visibilitychange', this.connect);
    this.connect();
    if (this.hasUpdated) this.requestUpdate();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    if (isServer) return;
    document.removeEventListener('keydown', this.keys);
    document.removeEventListener('visibilitychange', this.connect);
    this.stream?.close();
    this.stream = null;
    this.motion?.disconnect();
    this.motion = null;
    this.camera?.disconnect();
    this.camera = null;
    this.resize?.disconnect();
    this.resize = null;
    this.observedInspector = null;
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
    const root = this.shadowRoot!;
    if (!this.camera) {
      this.camera = new MapCamera(root.querySelector('.map')!, root,
        (view) => this.motion?.cull(view), () => this.closeInspector());
      this.resize = new ResizeObserver(this.measure);
      for (const selector of ['main', '.group-card', '.top-controls', '.status-counts']) {
        this.resize.observe(root.querySelector(selector)!);
      }
    }
    const inspector = root.querySelector('.selection-panel');
    if (inspector !== this.observedInspector) {
      if (this.observedInspector) this.resize?.unobserve(this.observedInspector);
      if (inspector) this.resize?.observe(inspector);
      this.observedInspector = inspector;
    }
    this.motion ??= new GraphMotion(root);
    const graph = this.graph();
    this.motion.update(this.scene, this.initial, new Map(graph.edges.map((edge) => [edge.id, edge])),
      this.paused || this.dropped, graph.at + performance.now() - this.receivedAt);
    this.measure();

    const frame = this.pendingFrame;
    this.pendingFrame = null;
    if (frame) {
      if ('fit' in frame) this.camera.fit();
      else if ('group' in frame) {
        const group = this.scene.groups.find(({ name }) => name === frame.group);
        if (group) this.camera.frameBounds(haloBounds(clusterHalo(this.positions(), group.members), group.name));
      } else if ('groups' in frame) {
        const points = this.positions();
        const bounds = this.scene.groups.filter(({ name }) => frame.groups.includes(name))
          .map(({ name, members }) => haloBounds(clusterHalo(points, members), name));
        if (bounds.length) this.camera.frameGroups(unionBounds(bounds));
      } else {
        const point = (this.motion.positions() ?? this.initial).get(frame.agent);
        if (point && frame.zoom) {
          this.camera.frameBounds({ left: point.x - 95, right: point.x + 95, top: point.y - 75, bottom: point.y + 95 });
        } else if (point) this.camera.reveal(point);
      }
    }
    if (this.lastLayout !== null && this.lastLayout !== this.vertical) {
      root.querySelector<HTMLElement>(this.vertical ? '.group-card .layout-toggle' : '.group-chips .layout-toggle')
        ?.focus({ preventScroll: true });
    }
    this.lastLayout = this.vertical;
  }

  private positions() {
    return pointsOf(this.scene, this.motion?.positions() ?? this.initial);
  }

  private revealFocusedNode(event: FocusEvent, key: string): void {
    if (!(event.currentTarget as Element).matches(':focus-visible')) return;
    const point = (this.motion?.positions() ?? this.initial).get(key);
    if (point) this.camera?.reveal(point);
  }

  private measure = (): void => {
    if (!this.camera) return;
    const root = this.shadowRoot!;
    const main = root.querySelector('main')!;
    const box = main.getBoundingClientRect();
    const { width, height } = box;
    const card = root.querySelector<HTMLElement>('.group-card')!;
    const topControls = root.querySelector('.top-controls')!.getBoundingClientRect();
    const status = root.querySelector('.status-counts')!.getBoundingClientRect();
    const inspector = root.querySelector('.selection-panel')?.getBoundingClientRect();
    const phone = width <= 700;
    const sheet = phone ? inspector?.height ?? 0 : 0;
    main.style.setProperty('--sheet-height', `${sheet}px`);
    const left = card.offsetWidth && !this.collapsed ? card.offsetWidth + 35 : phone ? 15 : 30;
    const top = (phone || !card.offsetWidth ? Math.max(topControls.bottom, status.bottom) - box.top : 65) + 14;
    const overviewSpace = card.offsetWidth && !this.collapsed && width >= 1000 ? 190 : 54;
    const right = inspector && !phone ? inspector.left - box.left - 17 : width - (phone ? 15 : overviewSpace);
    const bottom = height - (phone ? sheet + 75 : 70);
    // On a short viewport the floating UI can occupy most of the frame.
    // Leave a positive fitting area so zoom and pan can still reach the map.
    const area = { left, top, right: Math.max(left + 40, right), bottom: Math.max(top + 45, bottom) };
    const all = this.groupBounds();
    const visible = all.filter(({ name }) => sessionShown(this.filter, name));
    this.camera.update({ width, height }, area, unionBounds(all.map(({ bounds }) => bounds)),
      unionBounds(visible.map(({ bounds }) => bounds)));
  };

  private groupBounds() {
    const points = pointsOf(this.scene, this.initial);
    return this.scene.groups.map(({ name, members, slot }) => {
      const halo = clusterHalo(points, members);
      return { name, halo, slot, bounds: haloBounds(halo, name) };
    });
  }

  private prepare(graph: GraphSnapshot): void {
    const signature = JSON.stringify([
      graph.nodes.map(({ key, session }) => [key, session]),
      graph.edges.filter(({ from }) => from !== null).map(({ id, from, to }) => [id, from, to]),
    ]);
    if (signature === this.signature) return;
    this.signature = signature;
    const previous = this.scene;
    const positions = new Map(this.motion?.positions() ?? this.initial);
    const previousSessions = new Map(previous.groups.flatMap(({ name, members }) =>
      members.map((index) => [previous.keys[index]!, name] as const)));
    for (const node of graph.nodes) {
      if (previousSessions.get(node.key) !== node.session) positions.delete(node.key);
    }
    this.scene = makeScene(graph.nodes, graph.edges, previous);
    this.initial = equilibrium(this.scene, positions);
  }

  private select(id: string, zoom = false): void {
    const agent = this.graph().nodes.find(({ key }) => key === id);
    if (!agent) return;
    if (!sessionShown(this.filter, agent.session)) this.filter = NO_FILTER;
    this.pendingFrame = { agent: id, zoom };
    this.selectedGroups = [];
    this.selected = id;
    this.requestUpdate();
  }

  private closeInspector(): void {
    this.pendingFrame = null;
    this.selected = null;
    if (this.selectedGroups.length) this.selectedGroups = [];
  }

  private selectGroup(name: string, add: boolean): void {
    const names = add ? this.selectedGroups.filter((group) => this.scene.groups.some(({ name }) => name === group)) : [];
    if (!names.includes(name)) names.push(name);
    if (!sessionShown(this.filter, name)) this.filter = NO_FILTER;
    this.selected = null;
    this.selectedGroups = names;
    this.pendingFrame = { groups: names };
  }

  private setFilter(name?: string): void {
    this.filter = name === undefined ? NO_FILTER : toggled(this.filter, name);
    const selected = this.graph().nodes.find(({ key }) => key === this.selected);
    if (selected && !sessionShown(this.filter, selected.session)) this.closeInspector();
    this.selectedGroups = this.selectedGroups.filter((group) => sessionShown(this.filter, group));
    this.pendingFrame = { fit: true };
  }

  private fitAll(): void {
    if (this.selectedGroups.length) {
      this.closeInspector();
      this.setFilter();
    } else if (this.filter.only) this.setFilter();
    else this.camera?.fit();
  }

  private setLayout(vertical: boolean): void {
    this.vertical = vertical;
    try {
      localStorage.setItem(layoutKey, vertical ? 'vertical' : 'horizontal');
    } catch {
      // The preference still applies for the current visit.
    }
  }

  private searchMatches() {
    const query = this.query.trim().toLowerCase();
    if (!query) return [];
    const groups = this.scene.groups.filter(({ name }) => name.toLowerCase().includes(query))
      .map(({ name }) => ({ name, label: 'Group', group: name } as const));
    const agents = this.graph().nodes.filter(({ name, session }) => `${name} ${session}`.toLowerCase().includes(query))
      .map(({ key, name, session }) => ({ name, label: session, agent: key } as const));
    return [...groups, ...agents].slice(0, 8);
  }

  private chooseMatch(match: ReturnType<GraphPage['searchMatches']>[number]): void {
    this.query = '';
    if ('agent' in match) this.select(match.agent, true);
    else {
      this.closeInspector();
      if (!sessionShown(this.filter, match.group)) this.filter = NO_FILTER;
      this.pendingFrame = { group: match.group };
    }
  }

  private keys = (event: KeyboardEvent): void => {
    const root = this.shadowRoot!;
    const input = root.querySelector<HTMLInputElement>('.search input')!;
    const editing = event.composedPath().some((node) => node instanceof HTMLElement &&
      (node.isContentEditable || node.matches('input, textarea, select')));
    if (event.key === 'Escape' && (this.query || this.selected || this.selectedGroups.length)) {
      event.preventDefault();
      if (this.query) this.query = '';
      else this.closeInspector();
    }
    if (editing || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === '/') {
      event.preventDefault();
      input.focus();
    } else if (event.key === '+' || event.key === '=') this.camera?.zoom(1.28);
    else if (event.key === '-') this.camera?.zoom(1 / 1.28);
    else if (event.key === '0') this.fitAll();
  };

  private searchKey(event: KeyboardEvent, matches: ReturnType<GraphPage['searchMatches']>): void {
    if (!matches.length) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      this.chooseMatch(matches[0]!);
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.shadowRoot!.querySelector<HTMLButtonElement>('.search-results button')?.focus();
    }
  }

  private onNodeKey(event: KeyboardEvent, id: string): void {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.select(id);
    }
  }

  private renderGroupSummary(group: MapGroup, graph: GraphSnapshot, x: number, y: number) {
    const counts = [...tally(group.members.map((index) => graph.nodes[index]!))];
    const firstRow = 10 - (Math.ceil(counts.length / 4) - 1) * 6;
    return svg`
      <g class=${`compact-summary shade-${group.slot % 5}`} transform=${`translate(${x} ${y})`}>
        <ellipse class="halo compact-halo" rx=${compactHalo.rx} ry=${compactHalo.ry}/>
        <g class="compact-content">
          <text class="compact-name" text-anchor="middle" y=${firstRow - 12}>${abbreviated(group.name, 13)}</text>
          ${counts.map(([chip, count], i) => svg`
            <g class=${`compact-count ${chip}`} aria-label=${`${count} ${stateLabels[chip]}`}
              transform=${`translate(${(i % 4 - 1.5) * 17} ${Math.floor(i / 4) * 11 + firstRow})`}>
              ${chip === 'needs-you' || chip === 'failed' ? svg`<path d="M-4 -7 -1.5 -4.5 -4 -2 -6.5 -4.5Z"/>`
                : chip === 'done' ? svg`<rect x="-6" y="-6.5" width="4" height="4" rx=".6"/>`
                : svg`<circle class="compact-dot" cx="-4" cy="-4.5" r="2"/>`}
              <text x="1">${count}</text>
            </g>`)}
        </g>
      </g>`;
  }

  private renderMap(graph: GraphSnapshot, selected: string | null, picked: ReadonlySet<string>) {
    const positions = pointsOf(this.scene, this.initial);
    const bounds = unionBounds(this.groupBounds().map((group) => group.bounds));
    // The server centers a padded viewBox. Once measured, the camera uses
    // screen pixels and transforms the same world element.
    const viewBox = [bounds.left - 45, bounds.top - 110, bounds.right - bounds.left + 90,
      bounds.bottom - bounds.top + 220].join(' ');
    const edges = new Map(graph.edges.map((edge) => [edge.id, edge]));
    const byKey = new Map(graph.nodes.map((node) => [node.key, node]));
    return svg`
      <svg class="map ${this.paused || this.dropped ? 'paused' : ''}" viewBox=${viewBox}
        role="group" aria-label="Agents grouped by session">
        <defs>
          <radialGradient id="working-glow" class="working-gradient">
            <stop offset="0" stop-opacity=".75"/><stop offset=".48" stop-opacity=".32"/><stop offset="1" stop-opacity="0"/>
          </radialGradient>
          ${['needs-you', 'failed'].map((chip) => svg`
            <radialGradient id=${`${chip}-glow`} class=${`${chip}-gradient`}>
              <stop offset="0" stop-opacity=".95"/><stop offset=".54" stop-opacity=".48"/><stop offset="1" stop-opacity="0"/>
            </radialGradient>`)}
        </defs>
        <g class="world">
          ${repeat(this.scene.groups, ({ name }) => name, (group) => {
            const { name, members, slot } = group;
            const halo = clusterHalo(positions, members);
            const width = labelWidth(name);
            return svg`
              <g class="session shade-${slot % 5} ${sessionShown(this.filter, name) ? '' : 'filtered'}"
                role="button" tabindex="0" aria-label=${`${name} group`} aria-pressed=${picked.has(name)}
                ?data-dimmed=${picked.size > 0 && !picked.has(name)}
                @click=${(event: MouseEvent) => this.selectGroup(name, event.shiftKey)}
                @keydown=${(event: KeyboardEvent) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    this.selectGroup(name, event.shiftKey);
                  }
                }}
                @focus=${(event: FocusEvent) => {
                  if (!(event.currentTarget as Element).matches(':focus-visible')) return;
                  const current = clusterHalo(this.positions(), members);
                  this.camera?.reveal({ x: current.x, y: current.y });
                }}>
                <ellipse class="halo session-halo" cx=${halo.x} cy=${halo.y} rx=${halo.rx} ry=${halo.ry}/>
                <g class="session-label" transform=${`translate(${halo.x} ${halo.y - halo.ry})`}>
                  <rect class="session-tag" x=${-width / 2} y="-13" width=${width} height="26" rx="5"/>
                  <circle class="session-mark" cx=${-width / 2 + 11} r="3"/>
                  <text class="session-name" x=${-width / 2 + 21} y="4">${abbreviated(name)}</text>
                  <text class="session-total" x=${width / 2 - 9} y="4" text-anchor="end">${members.length}</text>
                </g>
                ${this.renderGroupSummary(group, graph, halo.x, halo.y)}
              </g>`;
          })}
          ${repeat(this.scene.links, ({ id }) => id, ({ id, source, target }, index) => {
            const edge = edges.get(id)!;
            const start = positions[source]!;
            const end = positions[target]!;
            const d = curvePath(start, curve(start, end, index), end);
            const sender = byKey.get(edge.from!)!;
            const receiver = byKey.get(edge.to)!;
            const related = selected === edge.from || selected === edge.to || picked.has(sender.session) || picked.has(receiver.session);
            const visible = sessionShown(this.filter, sender.session) && sessionShown(this.filter, receiver.session);
            return svg`
              <g class="edge ${edge.kind} ${related ? 'related' : ''} ${visible ? '' : 'filtered'}"
                style=${`--freshness:${freshness(edge, graph.at)}`}
                role="img" aria-label=${`${sender.name} to ${receiver.name}, ${edge.kind === 'send' ? 'prompt' : 'fan-out'}`}>
                <path class="track" d=${d}/>
                <path class="wake" d=${d}/>
                <g class="pulse"><circle class="pulse-aura" r="8"/><circle class="pulse-head" r="4.3"/></g>
              </g>`;
          })}
          ${repeat(graph.nodes, ({ key }) => key, (node, index) => {
            const { x, y } = positions[index]!;
            const showLabel = graph.nodes.length <= 10 || node.key === selected || node.chip === 'needs-you' || node.chip === 'failed';
            return svg`
              <g class="node ${node.chip} ${sessionShown(this.filter, node.session) ? '' : 'filtered'}"
                transform=${`translate(${x.toFixed(2)} ${y.toFixed(2)})`} role="button" tabindex="0"
                aria-label=${`${node.name}, ${stateLabels[node.chip]}, ${node.session}, ${harnessText(node.harness ?? null)}`}
                aria-pressed=${node.key === selected}
                ?data-dimmed=${picked.size > 0 && !picked.has(node.session)}
                @focus=${(event: FocusEvent) => this.revealFocusedNode(event, node.key)}
                @click=${() => this.select(node.key)} @keydown=${(event: KeyboardEvent) => this.onNodeKey(event, node.key)}>
                <circle class="target" r="19"/>
                <circle class="selection" r="19"/>
                ${marker(node.chip)}
                <g class="node-badge ${showLabel ? '' : 'secondary'}" transform=${badgeAt(node.chip)}>${harnessMark(node.harness ?? null)}</g>
                <text class="node-label ${showLabel ? '' : 'secondary'}" text-anchor="middle" y="29">${abbreviated(node.name)}</text>
                <text class="node-state" text-anchor="middle" y="44">${stateLabels[node.chip]}</text>
              </g>`;
          })}
        </g>
      </svg>`;
  }

  private renderOverview(graph: GraphSnapshot) {
    const groups = this.groupBounds();
    const pose = overviewPose(unionBounds(groups.map(({ bounds }) => bounds)));
    const points = pointsOf(this.scene, this.initial);
    return html`
      <figure class="overview surface">
        <figcaption>Overview</figcaption>
        <svg class="overview-map" viewBox="0 0 ${overviewSize.width} ${overviewSize.height}" role="img" tabindex="0"
          aria-label="Overview map. Drag the viewport rectangle or use the arrow keys to pan.">
          <g class="overview-world" transform="translate(${pose.x} ${pose.y}) scale(${pose.scale})">
            ${groups.map(({ name, halo, slot }) => sessionShown(this.filter, name) ? svg`
              <ellipse class="halo shade-${slot % 5}" cx=${halo.x} cy=${halo.y} rx=${halo.rx} ry=${halo.ry}/>` : null)}
            ${graph.nodes.map(({ chip, session }, i) => sessionShown(this.filter, session) ? svg`
              <circle class="mini-node ${chip}" cx=${points[i]!.x} cy=${points[i]!.y} r=${1.1 / pose.scale}/>` : null)}
          </g>
          <rect class="viewport" x="1" y="1" width="148" height="86" rx="2"/>
        </svg>
      </figure>`;
  }

  private renderSelection(graph: GraphSnapshot, node: GraphNode | undefined, byKey: Map<string, GraphNode>) {
    if (!node) return null;
    const connections = graph.edges.filter((edge) => edge.from === node.key || edge.to === node.key);
    return html`
      <section class="surface panel selection-panel" aria-labelledby="selected-heading">
        <div class="inspector-header">
          <span class="eyebrow">Selected agent</span>
          <button class="icon-button" type="button" aria-label="Close inspector" title="Close inspector (Esc)"
            @click=${this.closeInspector}>×</button>
        </div>
        <div class="inspector-body">
          <div class="agent-heading">
            ${harnessBadge(node.harness ?? null)}
            <h2 id="selected-heading">${node.name}</h2>
            <span class="chip" data-chip=${node.chip}>${stateLabels[node.chip]}</span>
          </div>
          <p class="agent-session">${node.session}</p>
          ${node.reason ? html`<p class="attention-note sensitive" data-chip=${node.chip}>${node.reason}</p>` : null}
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
          <a class="agent-link" href=${`/card/${encodeURIComponent(node.key)}`}>Open card detail</a>
        </div>
      </section>`;
  }

  private renderGroupSelection(graph: GraphSnapshot, groups: readonly MapGroup[], byKey: Map<string, GraphNode>) {
    if (!groups.length) return null;
    return html`
      <section class="surface panel selection-panel" aria-labelledby="selected-heading">
        <div class="inspector-header">
          <span class="eyebrow">${groups.length === 1 ? 'Selected group' : 'Selected groups'}</span>
          <button class="icon-button" type="button" aria-label="Close inspector" title="Close inspector (Esc)"
            @click=${this.closeInspector}>×</button>
        </div>
        <div class="inspector-body group-inspector">
          ${groups.length > 1 ? html`<h2 id="selected-heading">${groups.length} groups selected</h2>` : null}
          ${groups.map(({ name, members, slot }) => {
            const nodes = members.map((index) => graph.nodes[index]!);
            const peers = new Map<string, number>();
            for (const edge of graph.edges) {
              const from = edge.from === null ? undefined : byKey.get(edge.from)?.session;
              const to = byKey.get(edge.to)?.session;
              const peer = from === name ? to : to === name ? from : undefined;
              if (peer !== undefined && peer !== name) peers.set(peer, (peers.get(peer) ?? 0) + 1);
            }
            return html`
              <section class="inspector-group shade-${slot % 5}">
                <div class="agent-heading">
                  ${groups.length === 1 ? html`<h2 id="selected-heading">${name}</h2>` : html`<h3>${name}</h3>`}
                  <span class="group-pill"><i class="group-mark"></i>${nodes.length} ${nodes.length === 1 ? 'agent' : 'agents'}</span>
                </div>
                <dl class="detail-counts" aria-label="Agent states">
                  ${[...tally(nodes)].map(([chip, count]) => html`
                    <div class=${chip}><dt>${stateLabels[chip]}</dt><dd><i class="state-mark"></i>${count}</dd></div>`)}
                </dl>
                <div class="connections">
                  <h3>Connected groups <span>${peers.size}</span></h3>
                  ${peers.size ? html`<ul aria-label="Connected groups">
                    ${[...peers].sort((a, b) => b[1] - a[1]).map(([peer, count]) => html`
                      <li><button type="button" @click=${(event: MouseEvent) => this.selectGroup(peer, event.shiftKey)}>
                        <strong>${peer}</strong><span>${count} ${count === 1 ? 'link' : 'links'}</span>
                      </button></li>`)}
                  </ul>` : html`<p>No connected groups.</p>`}
                </div>
                <div class="connections">
                  <h3>Agents <span>${nodes.length}</span></h3>
                  <ul class="group-agents" aria-label="Agents" tabindex="0">
                    ${nodes.sort((a, b) => attentionRank(a) - attentionRank(b)).map((node) => html`
                      <li><button type="button" class=${node.chip} @click=${() => this.select(node.key, true)}>
                        <strong><i class="state-mark"></i>${node.name}</strong><span>${stateLabels[node.chip]}</span>
                      </button></li>`)}
                  </ul>
                </div>
              </section>`;
          })}
        </div>
      </section>`;
  }

  private renderGroups(graph: GraphSnapshot) {
    const groupButton = (name?: string, vertical = false) => {
      const group = this.scene.groups.find((group) => group.name === name);
      const nodes = group ? group.members.map((index) => graph.nodes[index]!) : graph.nodes;
      return html`
        <button type="button" class="group-chip ${group ? `shade-${group.slot % 5}` : ''}"
          aria-pressed=${name === undefined ? !this.filter.only && (!vertical || !this.selectedGroups.length)
            : vertical ? this.selectedGroups.includes(name) : sessionSelected(this.filter, name)}
          @click=${(event: MouseEvent) => {
            if (!vertical) this.setFilter(name);
            else if (name === undefined) this.fitAll();
            else this.selectGroup(name, event.shiftKey);
          }}>
          <span class="group-row">${group ? html`<i class="group-mark"></i>` : null}<strong>${name ?? 'All groups'}</strong>
            <span class="group-total">${nodes.length}</span>
          </span>
          ${vertical && group ? html`<span class="group-states">
            ${[...tally(nodes)].map(([chip, count]) => html`<span class=${chip} title=${stateLabels[chip]}>
              <i class="state-mark"></i><span class="sr-only">${stateLabels[chip]} </span>${count}</span>`)}
          </span>` : null}
        </button>`;
    };
    return html`
      <div class="group-chips surface" role="group" aria-label="Filter groups">
        <div class="chip-scroll">${groupButton()}${this.scene.groups.map(({ name }) => groupButton(name))}</div>
        <button class="icon-button layout-toggle" type="button" aria-label="Show groups vertically"
          title="Show groups vertically" @click=${() => this.setLayout(true)}>▤</button>
      </div>
      <section class="group-card surface" aria-labelledby="group-heading">
        <header>
          <h2 id="group-heading">Groups</h2>
          <button class="icon-button layout-toggle" type="button" aria-label="Show groups horizontally"
            title="Show groups horizontally" @click=${() => this.setLayout(false)}>▥</button>
          <button class="icon-button collapse" type="button" aria-controls="group-list" aria-expanded=${!this.collapsed}
            aria-label=${this.collapsed ? 'Expand groups' : 'Collapse groups'}
            @click=${() => { this.collapsed = !this.collapsed; }}>${this.collapsed ? '⌄' : '⌃'}</button>
        </header>
        <ul id="group-list" ?hidden=${this.collapsed}>
          <li>${groupButton(undefined, true)}</li>
          ${this.scene.groups.map(({ name }) => html`<li>${groupButton(name, true)}</li>`)}
        </ul>
      </section>`;
  }

  private renderActivity(graph: GraphSnapshot, byKey: Map<string, GraphNode>) {
    return html`
      <details class="activity-drawer surface">
        <summary><span aria-hidden="true">⌁</span> Recent activity</summary>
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
                <button type="button" @click=${() => this.select(agent.key, true)}>${event}</button>
              ` : html`<div class="event">${event}</div>`}</li>`;
            })}
          </ol>` : html`<p class="activity">No recent activity.</p>`}
      </details>`;
  }

  render() {
    const graph = this.graph();
    this.prepare(graph);
    const byKey = new Map(graph.nodes.map((node) => [node.key, node]));
    const selected = this.selected === null ? undefined : byKey.get(this.selected);
    const groups = this.selectedGroups.flatMap((name) => {
      const group = this.scene.groups.find((entry) => entry.name === name);
      return group ? [group] : [];
    });
    const matches = this.searchMatches();
    const showResults = this.query.trim().length > 0;
    return html`
      <header class="masthead">
        <a class="brand" href="/">boardwalk</a>
        <h1>Fleet graph</h1>
        <button class="motion" type="button" @click=${() => { this.paused = !this.paused; }}>
          <span aria-hidden="true">${this.paused ? '▶' : 'Ⅱ'}</span> ${this.paused ? 'Resume motion' : 'Pause motion'}
        </button>
      </header>
      <main class=${this.vertical ? 'vertical' : ''}>
        ${this.renderMap(graph, selected?.key ?? null, new Set(groups.map(({ name }) => name)))}
        ${graph.nodes.some(({ session }) => sessionShown(this.filter, session)) ? null : html`<p class="empty-map">No agents to show.</p>`}
        <div class="top-controls">
          <div class="search-box">
            <label class="search surface">
              ${svg`<svg aria-hidden="true" viewBox="0 0 20 20"><circle cx="8" cy="8" r="4.5"/><path d="m11.5 11.5 4 4"/></svg>`}
              <input type="search" aria-label="Find an agent or group" placeholder="Find an agent or group"
                autocomplete="off" aria-controls="search-results" .value=${this.query}
                @keydown=${(event: KeyboardEvent) => this.searchKey(event, matches)}
                @input=${(event: InputEvent) => { this.query = (event.target as HTMLInputElement).value; }}>
              <kbd aria-hidden="true">/</kbd>
            </label>
            <ul id="search-results" class="search-results surface" aria-label="Search results" ?hidden=${!showResults}>
              ${matches.length ? matches.map((match) => html`
                <li><button type="button" @click=${() => this.chooseMatch(match)}>
                  <strong>${match.name}</strong><span>${match.label}</span>
                </button></li>`) : html`<li class="no-results">No matches</li>`}
            </ul>
          </div>
          ${this.renderGroups(graph)}
        </div>
        <dl class="status-counts surface" aria-label="Fleet states">
          ${[...tally(graph.nodes)].map(([chip, count]) => html`
            <div class=${chip}>
              <dd><i class="state-mark"></i>${count}</dd><dt>${stateLabels[chip]}</dt>
            </div>`)}
        </dl>
        ${this.dropped || graph.warnings.length ? html`
          <div class="warnings">
            ${this.dropped ? html`<p class="graph-warning" role="status">Live graph updates stopped. Reconnecting…</p>` : null}
            ${graph.warnings.length ? html`<ul class="graph-warning sensitive" aria-label="Warnings">
              ${graph.warnings.map(({ text }) => html`<li>${text}</li>`)}
            </ul>` : null}
          </div>` : null}
        ${groups.length ? this.renderGroupSelection(graph, groups, byKey) : this.renderSelection(graph, selected, byKey)}
        <div class="map-footer">
          ${this.renderActivity(graph, byKey)}
          <div class="legend" aria-label="Map links">
            <span><i class="line-key"></i> Prompt</span>
            <span><i class="line-key fanout-key"></i> Fan-out</span>
            <span><i class="line-key older-key"></i> Older link</span>
          </div>
        </div>
        <div class="map-tools">
          ${this.renderOverview(graph)}
          <div class="zoom-strip surface" role="group" aria-label="Map zoom">
            <button class="icon-button zoom-out" type="button" aria-label="Zoom out" title="Zoom out (−)"
              @click=${() => this.camera?.zoom(1 / 1.28)}>−</button>
            <output class="zoom-level" aria-label="Map zoom level">100%</output>
            <button class="icon-button zoom-in" type="button" aria-label="Zoom in" title="Zoom in (+)"
              @click=${() => this.camera?.zoom(1.28)}>+</button>
            <button class="icon-button fit" type="button" aria-label="Fit all" title="Fit all (0)" @click=${this.fitAll}>
              ${svg`<svg aria-hidden="true" viewBox="0 0 20 20"><path d="M3 7V3h4m6 0h4v4m0 6v4h-4m-6 0H3v-4"/><rect x="8" y="8" width="4" height="4" rx=".5"/></svg>`}
            </button>
          </div>
        </div>
      </main>
    `;
  }
}

export default GraphPage;
