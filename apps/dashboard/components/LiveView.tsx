"use client";

import { useEffect, useRef, useState } from "react";
import { call } from "@/lib/client";

type RfbInstance = {
  viewOnly: boolean;
  scaleViewport: boolean;
  resizeSession: boolean;
  focusOnClick: boolean;
  disconnect: () => void;
  focus: () => void;
  addEventListener: (ev: string, fn: (e: Event) => void) => void;
};

/**
 * noVNC live view of the profile's browser. The API proxies RFB through an
 * authenticated WebSocket (short-lived ticket) and drops input unless the
 * profile is in human takeover; `interactive` only mirrors that in the UI.
 */
export function LiveView({ profileId, running, interactive }: { profileId: string; running: boolean; interactive: boolean }) {
  const target = useRef<HTMLDivElement>(null);
  const rfb = useRef<RfbInstance | null>(null);
  const [state, setState] = useState<"idle" | "connecting" | "connected" | "error">("idle");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!running || !target.current) return;
    let cancelled = false;
    setState("connecting");
    (async () => {
      try {
        const [{ default: RFB }, { url }] = await Promise.all([
          import("@novnc/novnc") as Promise<{ default: new (el: HTMLElement, url: string, opts?: object) => RfbInstance }>,
          call<{ url: string }>(`v1/profiles/${profileId}/live-ticket`, "POST"),
        ]);
        if (cancelled || !target.current) return;
        const r = new RFB(target.current, url, { shared: true });
        r.scaleViewport = true;
        r.resizeSession = false;
        r.viewOnly = !interactive;
        r.focusOnClick = true;
        r.addEventListener("connect", () => setState("connected"));
        r.addEventListener("disconnect", () => {
          if (!cancelled) {
            setState("error");
            setTimeout(() => !cancelled && setAttempt((n) => n + 1), 2000);
          }
        });
        rfb.current = r;
      } catch {
        if (!cancelled) setState("error");
      }
    })();
    return () => {
      cancelled = true;
      rfb.current?.disconnect();
      rfb.current = null;
    };
  }, [profileId, running, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (rfb.current) {
      rfb.current.viewOnly = !interactive;
      if (interactive) rfb.current.focus();
    }
  }, [interactive]);

  return (
    <div className={`relative overflow-hidden rounded-2xl border-4 ${interactive ? "border-leash" : "border-bark"} bg-bark`}>
      <div ref={target} className="aspect-[16/10] w-full" />
      {(!running || state !== "connected") && (
        <div className="absolute inset-0 grid place-items-center bg-bark/90 text-sm font-semibold text-cream">
          {!running ? "The browser is napping. Wake it up to watch live." : state === "error" ? "Reconnecting…" : "Connecting to the live view…"}
        </div>
      )}
      {interactive && state === "connected" && (
        <div className="pointer-events-none absolute left-3 top-3 rounded-full bg-leash px-3 py-1 text-xs font-bold text-white shadow">
          You have the leash — click and type directly
        </div>
      )}
    </div>
  );
}
