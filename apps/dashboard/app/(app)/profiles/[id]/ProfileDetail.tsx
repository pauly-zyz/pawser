"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { LiveView } from "@/components/LiveView";
import { Mascot, sceneFor } from "@/components/Mascot";
import { StatusBadge } from "@/components/StatusBadge";
import { call, timeAgo, useEvents } from "@/lib/client";
import type { ActionLogEntry, Profile, ProfileStatus } from "@/lib/types";

export function ProfileDetail({
  initial,
  initialLive,
  initialLogs,
  initialCursor,
}: {
  initial: Profile;
  initialLive: boolean;
  initialLogs: ActionLogEntry[];
  initialCursor: string | null;
}) {
  const router = useRouter();
  const [profile, setProfile] = useState(initial);
  const [live, setLive] = useState(initialLive);
  const [logs, setLogs] = useState(initialLogs);
  const [cursor, setCursor] = useState(initialCursor);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    const [p, l] = await Promise.all([
      call<{ profile: Profile; live: boolean }>(`v1/profiles/${profile.id}`),
      call<{ logs: ActionLogEntry[]; nextCursor: string | null }>(`v1/profiles/${profile.id}/logs?limit=50`),
    ]);
    setProfile(p.profile);
    setLive(p.live);
    setLogs(l.logs);
    setCursor(l.nextCursor);
  };

  useEvents((e) => {
    if (e.profileId !== profile.id) return;
    if (e.type === "profile.status") {
      setProfile((p) => ({ ...p, status: e.status as ProfileStatus, statusMessage: e.message ?? null }));
      if (e.status === "idle" || e.status === "stopped" || e.status === "human_takeover") void reload();
    }
    if (e.type === "human.requested" || e.type === "action") void reload();
  });

  async function act(path: string, method = "POST") {
    setBusy(true);
    setError(null);
    try {
      await call(`v1/profiles/${profile.id}${path}`, method);
      await reload();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const running = live && !["stopped", "pausing", "error"].includes(profile.status);
  const takeover = profile.status === "human_takeover";
  const openRequests = profile.humanRequests?.filter((r) => r.status === "open") ?? [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Mascot scene={sceneFor(profile.status)} size={96} />
          <div>
            <Link href="/profiles" className="text-xs font-semibold text-bark-3 hover:text-bark">← All profiles</Link>
            <h1 className="text-2xl font-extrabold">{profile.name}</h1>
            <div className="mt-1 flex items-center gap-2 text-xs text-bark-3">
              <StatusBadge status={profile.status} /> <span>last action {timeAgo(profile.lastActionAt)}</span>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {running ? (
            <>
              {takeover ? (
                <button className="btn-primary" disabled={busy} onClick={() => act("/handback")}>Hand back to agent</button>
              ) : (
                <button className="btn-danger" disabled={busy} onClick={() => act("/takeover")}>Take over</button>
              )}
              <button className="btn-secondary" disabled={busy} onClick={() => act("/pause")}>Pause & save</button>
            </>
          ) : (
            <button className="btn-primary" disabled={busy || profile.status === "pausing"} onClick={() => act("/open")}>
              {busy ? "Waking up…" : "Wake up"}
            </button>
          )}
          <button
            className="btn-danger"
            disabled={busy}
            onClick={async () => {
              if (!confirm(`Delete "${profile.name}"? Its saved logins and tabs are erased.`)) return;
              await call(`v1/profiles/${profile.id}`, "DELETE");
              router.push("/profiles");
            }}
          >
            Delete
          </button>
        </div>
      </div>

      {error && <p className="rounded-xl bg-leash/10 p-3 text-sm text-leash">{error}</p>}
      {profile.status === "error" && profile.statusMessage && <p className="rounded-xl bg-leash/10 p-3 text-sm text-leash">{profile.statusMessage}</p>}

      {openRequests.map((r) => (
        <div key={r.id} className="card flex flex-wrap items-center justify-between gap-3 border-leash/40 bg-leash/5">
          <div>
            <p className="text-sm font-extrabold text-leash">🙋 Your agent asked for help</p>
            <p className="text-sm text-bark-2">{r.reason}</p>
            <p className="text-xs text-bark-3">{timeAgo(r.createdAt)} · You have the leash: use the live view below, then hand back.</p>
          </div>
          <button className="btn-primary" disabled={busy} onClick={() => act("/handback")}>Done — hand back</button>
        </div>
      ))}

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-3">
          <LiveView profileId={profile.id} running={running} interactive={takeover} />
          <p className="text-xs text-bark-3">
            {takeover
              ? "The agent is locked out (its tools return human_in_control) until you hand back."
              : "View only. Take over to click and type yourself — e.g. for a first login, 2FA or a captcha."}
          </p>
        </div>

        <div className="card max-h-[640px] overflow-y-auto !p-0">
          <h2 className="sticky top-0 border-b border-cream-3 bg-white/95 px-4 py-3 text-sm font-extrabold">Agent activity</h2>
          {logs.length === 0 ? (
            <p className="p-4 text-sm text-bark-3">No actions yet.</p>
          ) : (
            <ul className="divide-y divide-cream-2 text-xs">
              {logs.map((l) => (
                <li key={l.id} className="px-4 py-2">
                  <div className="flex items-center justify-between">
                    <span className={`font-mono font-bold ${l.ok ? "text-bark" : "text-leash"}`}>{l.ok ? "✓" : "✗"} {l.tool}</span>
                    <span className="text-bark-3">{new Date(l.createdAt).toLocaleTimeString()} · {l.durationMs}ms</span>
                  </div>
                  <div className="mt-0.5 truncate font-mono text-bark-3" title={JSON.stringify(l.args)}>
                    {Object.entries(l.args).filter(([k]) => k !== "profile").map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(" ") || "—"}
                  </div>
                  {l.result && <div className="truncate text-bark-2">{l.result}</div>}
                </li>
              ))}
            </ul>
          )}
          {cursor && (
            <button
              className="w-full py-2 text-xs font-semibold text-beagle-dark hover:bg-cream"
              onClick={async () => {
                const more = await call<{ logs: ActionLogEntry[]; nextCursor: string | null }>(`v1/profiles/${profile.id}/logs?limit=50&cursor=${cursor}`);
                setLogs((ls) => [...ls, ...more.logs]);
                setCursor(more.nextCursor);
              }}
            >
              Load older
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
