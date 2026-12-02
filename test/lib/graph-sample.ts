import type { Chip } from '../../board/card.js';
import type { GraphSnapshot } from '../../graph/data.js';

type SampleNode = readonly [id: string, name: string, state: Chip];

interface SampleSession {
  name: string;
  nodes: readonly SampleNode[];
}

const sessions: readonly SampleSession[] = [
  {
    name: 'Control',
    nodes: [
      ['coordinator', 'Coordinator', 'working'],
      ['triage', 'Triage', 'working'],
      ['scheduler', 'Scheduler', 'working'],
      ['intake', 'Intake', 'idle'],
      ['dispatch', 'Dispatch', 'done'],
      ['handoff', 'Handoff', 'idle'],
      ['notes', 'Notes', 'idle'],
      ['observer', 'Observer', 'working'],
      ['routing', 'Routing', 'idle'],
      ['jobs', 'Jobs', 'working'],
      ['watch', 'Watch', 'idle'],
      ['archive-log', 'Archive log', 'done'],
      ['inbox', 'Inbox', 'idle'],
      ['handover', 'Handover', 'done'],
    ],
  },
  {
    name: 'Build',
    nodes: [
      ['compiler', 'Compiler', 'working'],
      ['package', 'Package', 'done'],
      ['bundler', 'Bundler', 'working'],
      ['cache', 'Cache', 'idle'],
      ['assets', 'Assets', 'done'],
      ['schema', 'Schema', 'working'],
      ['types', 'Types', 'done'],
      ['lint', 'Lint', 'idle'],
      ['config', 'Config', 'idle'],
      ['linker', 'Linker', 'working'],
      ['vendor', 'Vendor', 'done'],
      ['symbols', 'Symbols', 'idle'],
      ['optimise', 'Optimise', 'idle'],
      ['compile-docs', 'Build docs', 'done'],
    ],
  },
  {
    name: 'Verify',
    nodes: [
      ['checks', 'Checks', 'done'],
      ['unit', 'Unit', 'done'],
      ['integration', 'Integration', 'working'],
      ['fixtures', 'Fixtures', 'idle'],
      ['coverage', 'Coverage', 'done'],
      ['browser', 'Browser', 'working'],
      ['smoke', 'Smoke', 'idle'],
      ['regression', 'Regression', 'idle'],
      ['matrix', 'Matrix', 'working'],
      ['isolation', 'Isolation', 'done'],
      ['retries', 'Retries', 'idle'],
      ['assertions', 'Assertions', 'done'],
      ['snapshots', 'Snapshots', 'idle'],
      ['timing', 'Timing', 'working'],
    ],
  },
  {
    name: 'Release',
    nodes: [
      ['gate', 'Release gate', 'needs-you'],
      ['manifest', 'Manifest', 'done'],
      ['signing', 'Signing', 'idle'],
      ['artifacts', 'Artifacts', 'working'],
      ['version', 'Version', 'idle'],
      ['changelog', 'Changelog', 'done'],
      ['rollout', 'Rollout', 'idle'],
      ['rollback', 'Rollback', 'idle'],
      ['notes-release', 'Release notes', 'done'],
      ['bundle', 'Bundle', 'working'],
      ['promote', 'Promote', 'idle'],
      ['install', 'Install', 'done'],
      ['provenance', 'Provenance', 'idle'],
      ['retention', 'Retention', 'idle'],
    ],
  },
  {
    name: 'Research',
    nodes: [
      ['survey', 'Survey lead', 'working'],
      ['latency', 'Latency', 'working'],
      ['compatibility', 'Compatibility', 'done'],
      ['memory', 'Memory', 'working'],
      ['replay', 'Replay', 'idle'],
      ['sampling', 'Sampling', 'done'],
      ['trace', 'Trace', 'idle'],
      ['archive', 'Archive', 'idle'],
      ['baseline', 'Baseline', 'done'],
      ['footprint', 'Footprint', 'working'],
      ['profiling', 'Profiling', 'idle'],
      ['stability', 'Stability', 'done'],
      ['feedback', 'Feedback', 'idle'],
      ['limits', 'Limits', 'idle'],
    ],
  },
];

interface Edge {
  from: string;
  to: string;
  kind: 'send' | 'fanout';
  delay?: number;
  reply?: true;
}

const edges: readonly Edge[] = [
  { from: 'coordinator', to: 'compiler', kind: 'send', delay: 0 },
  { from: 'coordinator', to: 'checks', kind: 'send', delay: 0.8, reply: true },
  { from: 'coordinator', to: 'gate', kind: 'send', delay: 2.4 },
  { from: 'coordinator', to: 'survey', kind: 'send', delay: 1.6 },
  { from: 'survey', to: 'latency', kind: 'fanout', delay: 0.5 },
  { from: 'survey', to: 'compatibility', kind: 'fanout', delay: 1, reply: true },
  { from: 'survey', to: 'memory', kind: 'fanout', delay: 1.5 },
  // Earlier collaboration gives the web context while the current sends stand out.
  ...([
    ['triage', 'intake'], ['triage', 'scheduler'], ['scheduler', 'jobs'],
    ['jobs', 'observer'], ['observer', 'watch'],
    ['compiler', 'assets'], ['assets', 'cache'], ['bundler', 'package'],
    ['schema', 'types'], ['linker', 'symbols'], ['package', 'manifest'],
    ['checks', 'coverage'], ['coverage', 'unit'], ['browser', 'snapshots'],
    ['integration', 'assertions'], ['fixtures', 'isolation'], ['smoke', 'matrix'],
    ['manifest', 'bundle'], ['artifacts', 'signing'], ['artifacts', 'retention'],
    ['version', 'changelog'], ['rollout', 'rollback'], ['install', 'promote'],
    ['latency', 'sampling'], ['latency', 'timing'], ['memory', 'profiling'],
    ['sampling', 'trace'], ['baseline', 'footprint'], ['compatibility', 'stability'],
  ] as const).map(([from, to]): Edge => ({ from, to, kind: 'send' })),
];

const activity = [
  { node: 'gate', action: 'needs you', detail: 'Waiting for release approval' },
  { node: 'checks', action: 'replied', detail: 'Returned to Coordinator' },
  { node: 'survey', action: 'started a fan-out', detail: 'Latency, Compatibility, Memory' },
  { node: 'gate', action: 'received a prompt', detail: 'Sent by Coordinator' },
] as const;


const SAMPLE_HARNESSES = ['claude', 'codex', 'claude', 'copilot', 'opencode', 'claude', 'pi', null] as const;

/** The Stage 1b sample is available to browser tests and review captures. */
export function sampleGraph(at: number): GraphSnapshot {
  return {
    v: 1, at, warnings: [],
    nodes: sessions.flatMap(({ name: session, nodes }) =>
      nodes.map(([key, name, chip], i) => ({
        key, name, chip, session,
        // Every harness's badge shows somewhere (issue #89), and the unknown one.
        harness: SAMPLE_HARNESSES[(key.length + i) % SAMPLE_HARNESSES.length]!,
        reason: key === 'gate' ? 'Waiting for the owner to approve the release.' : null,
      })),
    ),
    edges: edges.map(({ from, to, kind, delay, reply }) => ({
      id: `${from}:${to}`, from, to, kind, label: from,
      sentAt: delay === undefined ? at - 10 * 60_000 : at - 250 - 450 * delay,
      returnedAt: reply ? at - 150 : null,
    })),
    activity: activity.map(({ node, action, detail }, i) => ({
      id: `sample:${i}`, node, at: at - i * 8_000, text: action, detail,
    })),
  };
}
