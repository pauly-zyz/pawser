import { EventEmitter } from "node:events";
import type { ProfileStatus } from "@pawser/shared";

export type PawserEvent =
  | { type: "profile.status"; userId: string; profileId: string; status: ProfileStatus; message?: string | null }
  | { type: "human.requested"; userId: string; profileId: string; requestId: string; reason: string }
  | { type: "human.resolved"; userId: string; profileId: string; requestId: string }
  | { type: "action"; userId: string; profileId: string; tool: string; ok: boolean; at: string }
  | { type: "credits"; userId: string; balance: number };

/** In-process event bus feeding the dashboard's server-sent events stream. */
export class EventBus {
  private readonly emitter = new EventEmitter();
  constructor() {
    this.emitter.setMaxListeners(0);
  }
  emit(e: PawserEvent): void {
    this.emitter.emit("event", e);
  }
  subscribe(userId: string, fn: (e: PawserEvent) => void): () => void {
    const listener = (e: PawserEvent) => {
      if (e.userId === userId) fn(e);
    };
    this.emitter.on("event", listener);
    return () => this.emitter.off("event", listener);
  }
}
