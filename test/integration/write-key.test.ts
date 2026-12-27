import { expect, it } from 'vitest';
import { startRoostServer } from '../lib/roost-server.js';
import { mayWrite } from '../../server/gate/write.js';

it('distinguishes roost, another tmux, a plain terminal and unknown starts', async () => {
  const roost = await startRoostServer();
  try {
    const other = await startRoostServer();
    try {
      const pane = async (server: typeof roost) => {
        const result = await server.tmux(['display-message', '-p', '#{socket_path},#{pid},0 #{pane_id}']);
        expect(result.code).toBe(0);
        const [TMUX, TMUX_PANE] = result.stdout.trim().split(' ');
        return { ...roost.env, TMUX, TMUX_PANE };
      };
      expect(mayWrite(roost.env)).toBe(true);
      expect(mayWrite({ ...roost.env, ROOST_SOCKET: roost.socket + '-absent' })).toBe(true);
      expect(mayWrite({ ...roost.env, PATH: roost.dir })).toBe(false);
      expect(mayWrite(await pane(roost))).toBe(false);
      expect(mayWrite(await pane(other))).toBe(true);
      expect(mayWrite({ ...roost.env, TMUX: 'unknown' })).toBe(false);
      expect(mayWrite({ ...await pane(other), ROOST_SOCKET: roost.socket + '-missing' })).toBe(false);
      expect(mayWrite(roost.env, true)).toBe(false);
      expect(mayWrite({ ...roost.env, BOARDWALK_DEV_WRITES: '1' }, true)).toBe(true);
      expect(mayWrite({ ...await pane(roost), BOARDWALK_DEV_WRITES: '1' }, true)).toBe(false);
    } finally {
      await other.stop();
    }
  } finally {
    await roost.stop();
  }
});
