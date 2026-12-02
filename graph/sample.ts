export const stateLabels = {
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
  idle: 'Idle',
} as const;

export type State = keyof typeof stateLabels;

type SampleNode = readonly [id: string, name: string, state: State, showLabel?: true];

interface SampleSession {
  name: string;
  nodes: readonly SampleNode[];
}

export const sessions: readonly SampleSession[] = [
  {
    name: 'Control',
    nodes: [
      ['coordinator', 'Coordinator', 'working', true],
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
      ['compiler', 'Compiler', 'working', true],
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
      ['checks', 'Checks', 'done', true],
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
      ['gate', 'Release gate', 'needs-you', true],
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
      ['survey', 'Survey lead', 'working', true],
      ['latency', 'Latency', 'working', true],
      ['compatibility', 'Compatibility', 'done', true],
      ['memory', 'Memory', 'working', true],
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

export const nodes = new Map(sessions.flatMap(({ name: session, nodes }) =>
  nodes.map(([id, name, state, showLabel]) => [id, { id, name, state, session, showLabel }] as const),
));

export const defaultNode = 'gate';

export interface Edge {
  from: string;
  to: string;
  kind: 'send' | 'fanout';
  delay?: number;
  reply?: true;
}

export const edges: readonly Edge[] = [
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

export const activity = [
  { time: '09:42:08', node: 'gate', action: 'needs you', kind: 'attention', detail: 'Waiting for release approval' },
  { time: '09:42:02', node: 'checks', action: 'replied', kind: 'reply', detail: 'Returned to Coordinator' },
  { time: '09:41:56', node: 'survey', action: 'started a fan-out', kind: 'fanout', detail: 'Latency, Compatibility, Memory' },
  { time: '09:41:48', node: 'gate', action: 'received a prompt', kind: 'send', detail: 'Sent by Coordinator' },
] as const;
