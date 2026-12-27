// Only the two matrix builds register this stand-in for an action.
import { defineEventHandler, readBody } from 'h3';
import { sessionOf } from '../../server/gate/gate.js';
import { canWrite } from '../../server/gate/write.js';
import { boardStore, boardWrites } from '../../server/plugins/request-gate.js';

declare const __BOARDWALK_GATE_OFF__: boolean;

export default defineEventHandler(async event => {
  const key = (await readBody(event))?.key;
  if (!__BOARDWALK_GATE_OFF__ && (!boardStore || !canWrite(boardStore, boardWrites, sessionOf(event), key))) {
    event.node.res.statusCode = 403;
    return 'refused';
  }
  return 'accepted';
});
