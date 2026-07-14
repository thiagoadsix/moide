import { ClientMessageSchema } from './messages/client.js';
import { ServerMessageSchema } from './messages/server.js';

// ---------------------------------------------------------------------------
// Helpers — the parse boundary. Both the UI and the daemon run every inbound
// frame through these, so a malformed frame is dropped or answered with a
// typed error instead of throwing.
// ---------------------------------------------------------------------------

export function parseClientMessage(raw: unknown) {
  return ClientMessageSchema.safeParse(raw);
}

export function parseServerMessage(raw: unknown) {
  return ServerMessageSchema.safeParse(raw);
}

/** Desserializa com segurança um frame JSON vindo do WebSocket. */
export function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
