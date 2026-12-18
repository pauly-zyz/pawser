"use client";

import { useEffect, useRef } from "react";

/** Calls the API through the dashboard's BFF route (session cookie is added server-side). */
export async function call<T = unknown>(path: string, method = "GET", body?: unknown): Promise<T> {
  const res = await fetch(`/api/pawser/${path.replace(/^\//, "")}`, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => null)) as { error?: { message: string } } | null;
  if (res.status === 401) {
    window.location.href = "/login";
    throw new Error("Signed out");
  }
  if (!res.ok) throw new Error(json?.error?.message ?? `Request failed (${res.status})`);
  return json as T;
}

export interface PawserEvent {
  type: string;
  profileId?: string;
  status?: string;
  message?: string | null;
  reason?: string;
  tool?: string;
  ok?: boolean;
  balance?: number;
}

/** Subscribes to the API's event stream with a short-lived ticket; reconnects with a fresh ticket. */
export function useEvents(onEvent: (e: PawserEvent) => void) {
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    let es: EventSource | null = null;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;
    const connect = async () => {
      try {
        const { url } = await call<{ url: string }>("v1/events-ticket", "POST");
        if (stopped) return;
        es = new EventSource(url);
        for (const type of ["profile.status", "human.requested", "human.resolved", "action", "credits"]) {
          es.addEventListener(type, (m) => handler.current(JSON.parse((m as MessageEvent).data)));
        }
        es.onerror = () => {
          es?.close();
          if (!stopped) retry = setTimeout(connect, 3000);
        };
      } catch {
        if (!stopped) retry = setTimeout(connect, 5000);
      }
    };
    void connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      es?.close();
    };
  }, []);
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "never";
  const s = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}
