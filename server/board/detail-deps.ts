/**
 * What the card detail reads with on the built server: the transcript
 * reader, roost through the fleet reader, and the Markdown renderer. Kept out
 * of detail.server.ts, whose every export is a public endpoint.
 */
import { readReply } from '../fleet/index.js';
import { readConversation } from '../transcript/index.js';
import type { DetailDeps } from './detail.js';
import { renderMarkdown } from './markdown.js';

export function detailDeps(): DetailDeps {
  return {
    conversation: readConversation,
    readReply: (pane) => readReply(pane),
    render: renderMarkdown,
    now: Date.now,
  };
}
