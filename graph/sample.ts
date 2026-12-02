export const stateLabels = {
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
  idle: 'Idle',
} as const;

export type State = keyof typeof stateLabels;
export type Point = readonly [number, number];

type SampleNode = readonly [id: string, name: string, state: State, showLabel?: true];

interface SampleSession {
  name: string;
  desktop: Point;
  phone: Point;
  nodes: readonly SampleNode[];
  slots?: readonly Point[];
}

const grid: readonly Point[] = [
  [0, 0], [1, 0], [2, 0], [3, 0], [0, 2], [1, 2], [2, 2], [3, 2],
];
const nearRight = [...grid.slice(3, 4), ...grid.slice(0, 3), ...grid.slice(4)];

export const sessions: readonly SampleSession[] = [
  {
    name: 'Control', desktop: [370, 179], phone: [93, 128],
    // Keep the lead above the other nodes so its four links have room to spread.
    slots: [[1.5, 0], [0, 1.85], [1, 1.85], [2, 1.85], [3, 1.85], [0, 3.65], [1, 3.65], [3, 3.65]],
    nodes: [
      ['coordinator', 'Coordinator', 'working', true],
      ['triage', 'Triage', 'working'],
      ['scheduler', 'Scheduler', 'working'],
      ['intake', 'Intake', 'idle'],
      ['dispatch', 'Dispatch', 'done'],
      ['handoff', 'Handoff', 'idle'],
      ['notes', 'Notes', 'idle'],
      ['observer', 'Observer', 'working'],
    ],
  },
  {
    name: 'Build', desktop: [39, 18], phone: [7, 7], slots: nearRight,
    nodes: [
      ['compiler', 'Compiler', 'working', true],
      ['package', 'Package', 'done'],
      ['bundler', 'Bundler', 'working'],
      ['cache', 'Cache', 'idle'],
      ['assets', 'Assets', 'done'],
      ['schema', 'Schema', 'working'],
      ['types', 'Types', 'done'],
      ['lint', 'Lint', 'idle'],
    ],
  },
  {
    name: 'Verify', desktop: [701, 18], phone: [179, 7],
    nodes: [
      ['checks', 'Checks', 'done', true],
      ['unit', 'Unit', 'done'],
      ['integration', 'Integration', 'working'],
      ['fixtures', 'Fixtures', 'idle'],
      ['coverage', 'Coverage', 'done'],
      ['browser', 'Browser', 'working'],
      ['smoke', 'Smoke', 'idle'],
      ['regression', 'Regression', 'idle'],
    ],
  },
  {
    name: 'Release', desktop: [39, 342], phone: [7, 249], slots: nearRight,
    nodes: [
      ['gate', 'Release gate', 'needs-you', true],
      ['manifest', 'Manifest', 'done'],
      ['signing', 'Signing', 'idle'],
      ['artifacts', 'Artifacts', 'working'],
      ['version', 'Version', 'idle'],
      ['changelog', 'Changelog', 'done'],
      ['rollout', 'Rollout', 'idle'],
      ['rollback', 'Rollback', 'idle'],
    ],
  },
  {
    name: 'Research', desktop: [701, 342], phone: [179, 249],
    slots: [[0.5, 0], [0, 1.85], [1.5, 1.85], [3, 1.85], [0, 3.65], [1, 3.65], [2, 3.65], [3, 3.65]],
    nodes: [
      ['survey', 'Survey lead', 'working', true],
      ['latency', 'Latency', 'working', true],
      ['compatibility', 'Compatibility', 'done', true],
      ['memory', 'Memory', 'working', true],
      ['replay', 'Replay', 'idle'],
      ['sampling', 'Sampling', 'done'],
      ['trace', 'Trace', 'idle'],
      ['archive', 'Archive', 'idle'],
    ],
  },
];

export const nodes = new Map(sessions.flatMap(({ name: session, nodes }) =>
  nodes.map(([id, name, state, showLabel]) => [id, { id, name, state, session, showLabel }] as const),
));

export const defaultNode = 'gate';

export const edges = [
  { from: 'coordinator', to: 'compiler', kind: 'send', delay: 0 },
  { from: 'coordinator', to: 'checks', kind: 'send', delay: 0.8, reply: true },
  { from: 'coordinator', to: 'gate', kind: 'send', delay: 2.4 },
  { from: 'coordinator', to: 'survey', kind: 'send', delay: 1.6 },
  { from: 'survey', to: 'latency', kind: 'fanout', delay: 0.5 },
  { from: 'survey', to: 'compatibility', kind: 'fanout', delay: 1, reply: true },
  { from: 'survey', to: 'memory', kind: 'fanout', delay: 1.5 },
  { from: 'compiler', to: 'assets', kind: 'send', delay: 0, older: true },
  { from: 'checks', to: 'coverage', kind: 'send', delay: 0, older: true },
] as const satisfies readonly {
  from: string; to: string; kind: 'send' | 'fanout'; delay: number; reply?: true; older?: true;
}[];

export const activity = [
  { time: '09:42:08', node: 'gate', action: 'needs you', kind: 'attention', detail: 'Waiting for release approval' },
  { time: '09:42:02', node: 'checks', action: 'replied', kind: 'reply', detail: 'Returned to Coordinator' },
  { time: '09:41:56', node: 'survey', action: 'started a fan-out', kind: 'fanout', detail: 'Latency, Compatibility, Memory' },
  { time: '09:41:48', node: 'gate', action: 'received a prompt', kind: 'send', detail: 'Sent by Coordinator' },
] as const;

export function mapLayout(view: 'desktop' | 'phone') {
  const phone = view === 'phone';
  const width = phone ? 162 : 220;
  const height = phone ? 107 : 151;
  return {
    viewBox: phone ? '0 0 348 363' : '0 0 960 511',
    width,
    height,
    sessions: sessions.map((session) => {
      const [x, y] = session[view];
      const slots = session.slots ?? grid;
      return {
        name: session.name, x, y,
        nodes: session.nodes.map(([id], index) => {
          const [column, row] = slots[index]!;
          return {
            node: nodes.get(id)!,
            x: x + (phone ? 24 : 34) + column * (phone ? 38 : 50),
            y: y + (phone ? 43 : 57) + row * (phone ? 13 : 19),
          };
        }),
      };
    }),
  };
}
