/**
 * Process-wide event bus for live updates: hook events and transcript file changes.
 * The transcript watcher only runs while someone is subscribed.
 */
import { EventEmitter } from "node:events";
import type { SessionEvent } from "../schema";

export type BusMessage =
  | { type: "live"; seq: number; event: SessionEvent }
  | { type: "session-updated"; sessionId: string };

interface Bus {
  emitter: EventEmitter;
  watcher?: ReturnType<typeof setInterval>;
  snapshot: Map<string, string>;
}

const g = globalThis as typeof globalThis & { __agentReplayBus?: Bus };
const bus: Bus = (g.__agentReplayBus ??= { emitter: new EventEmitter().setMaxListeners(100), snapshot: new Map() });

export function publish(msg: BusMessage) {
  bus.emitter.emit("msg", msg);
}

/**
 * Subscribes to bus messages. `poll` returns a fingerprint per session (e.g. mtime:size)
 * and is called every `intervalMs` while at least one subscriber exists.
 */
export function subscribe(
  fn: (msg: BusMessage) => void,
  poll?: () => Promise<Map<string, string>>,
  intervalMs = 1500,
): () => void {
  bus.emitter.on("msg", fn);
  if (poll && !bus.watcher) {
    let running = false;
    let first = true;
    const tick = async () => {
      if (running) return;
      running = true;
      try {
        const next = await poll();
        for (const [id, fp] of next) {
          if (!first && bus.snapshot.get(id) !== fp) publish({ type: "session-updated", sessionId: id });
        }
        bus.snapshot = next;
        first = false;
      } finally {
        running = false;
      }
    };
    void tick();
    bus.watcher = setInterval(tick, intervalMs);
  }
  return () => {
    bus.emitter.off("msg", fn);
    if (bus.emitter.listenerCount("msg") === 0 && bus.watcher) {
      clearInterval(bus.watcher);
      bus.watcher = undefined;
      bus.snapshot = new Map();
    }
  };
}
