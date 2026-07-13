import { invoke } from '@tauri-apps/api/core';
import {
  DaemonInfoSchema,
  parseServerMessage,
  safeJsonParse,
  type ClientMessage,
  type DaemonInfo,
  type ServerMessage,
} from '@moide/protocol';

export type ConnState = 'connecting' | 'connected' | 'disconnected';

type MessageListener = (msg: ServerMessage) => void;
type StateListener = (state: ConnState) => void;

export function isTauriEnv(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/** Lê daemon.json via comando Rust (o daemon publica porta+token lá). Fora do
 * Tauri (`pnpm dev:ui` no navegador) o comando Rust não existe, então o dev
 * server do Vite serve o mesmo daemon.json em `/__daemon_info`. */
async function fetchDaemonInfo(): Promise<DaemonInfo> {
  let raw: unknown;
  if (isTauriEnv()) {
    raw = await invoke('daemon_info');
  } else {
    const res = await fetch('/__daemon_info');
    if (!res.ok) throw new Error('daemon_info indisponível');
    raw = await res.json();
  }
  const parsed = DaemonInfoSchema.safeParse(raw);
  if (!parsed.success) throw new Error('daemon.json em formato inesperado');
  return parsed.data;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Conexão resiliente com o agent-host: tenta descobrir o daemon, conecta,
 * e ao cair volta ao início do loop (o daemon pode estar reiniciando —
 * comum no dev com `tsx watch`).
 */
export class DaemonClient {
  state: ConnState = 'connecting';
  info: DaemonInfo | null = null;

  private ws: WebSocket | null = null;
  private listeners = new Set<MessageListener>();
  private stateListeners = new Set<StateListener>();
  private disposed = false;

  start(): void {
    void this.loop();
  }

  dispose(): void {
    this.disposed = true;
    this.ws?.close();
  }

  send(msg: ClientMessage): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  onMessage(listener: MessageListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onState(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private async loop(): Promise<void> {
    while (!this.disposed) {
      this.setState('connecting');
      try {
        this.info = await fetchDaemonInfo();
        await this.connectOnce(this.info); // resolve quando a conexão cai
      } catch {
        // daemon ainda subindo ou daemon.json ausente — tenta de novo
      }
      if (this.disposed) break;
      this.setState('disconnected');
      await sleep(800);
    }
  }

  private connectOnce(info: DaemonInfo): Promise<void> {
    return new Promise((resolve) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${info.port}/?token=${encodeURIComponent(info.token)}`,
      );
      this.ws = ws;
      ws.onopen = () => this.setState('connected');
      ws.onmessage = (event) => {
        const parsed = parseServerMessage(safeJsonParse(String(event.data)));
        if (!parsed.success) return;
        for (const listener of this.listeners) listener(parsed.data);
      };
      ws.onerror = () => ws.close();
      ws.onclose = () => {
        this.ws = null;
        resolve();
      };
    });
  }

  private setState(state: ConnState): void {
    if (this.state === state) return;
    this.state = state;
    for (const listener of this.stateListeners) listener(state);
  }
}
