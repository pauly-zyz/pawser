"use client";

import Link from "next/link";
import { useState } from "react";
import { Mascot, PawIcon, sceneFor } from "@/components/Mascot";
import { StatusBadge } from "@/components/StatusBadge";
import { call, timeAgo, useEvents } from "@/lib/client";
import type { Me, Profile, ProfileStatus } from "@/lib/types";

export function ProfileList({ initial, me, welcome }: { initial: Profile[]; me: Me; welcome: boolean }) {
  const [profiles, setProfiles] = useState(initial);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = async () => setProfiles((await call<{ profiles: Profile[] }>("v1/profiles")).profiles);

  useEvents((e) => {
    if (e.type === "profile.status" && e.profileId) {
      setProfiles((ps) => ps.map((p) => (p.id === e.profileId ? { ...p, status: e.status as ProfileStatus, statusMessage: e.message ?? null } : p)));
    }
    if (e.type === "human.requested" || e.type === "human.resolved") void refresh();
  });

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="space-y-6">
      {welcome && (
        <div className="card flex items-center gap-4 border-beagle/30 bg-beagle/5">
          <Mascot scene="sniffing" size={110} />
          <div>
            <h2 className="font-extrabold">Welcome to the pack! 🐾</h2>
            <p className="text-sm text-bark-2">
              You have {me.creditMinutes} free minutes. Create a profile, then make an API key to connect your agent.
            </p>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-extrabold">Browser profiles</h1>
          <p className="text-sm text-bark-3">
            {profiles.length}/{me.limits.maxProfiles} profiles · up to {me.limits.maxActive} running at once · auto-pause after {me.limits.idleTimeoutMin} min idle
          </p>
        </div>
        <form
          className="flex gap-2"
          onSubmit={(ev) => {
            ev.preventDefault();
            if (!name.trim()) return;
            void run("new", async () => {
              await call("v1/profiles", "POST", { name: name.trim() });
              setName("");
            });
          }}
        >
          <input className="input w-56" placeholder="New profile name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} />
          <button className="btn-primary" disabled={busy === "new" || !name.trim()}>
            <PawIcon size={14} /> Create
          </button>
        </form>
      </div>

      {error && <p className="rounded-xl bg-leash/10 p-3 text-sm text-leash">{error}</p>}

      {profiles.length === 0 ? (
        <div className="card flex flex-col items-center py-12 text-center">
          <Mascot scene="sleeping" size={200} />
          <p className="mt-2 font-bold">No profiles yet</p>
          <p className="text-sm text-bark-3">Create one above, or let your agent call open_profile with create: true.</p>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {profiles.map((p) => {
            const running = !["stopped", "error"].includes(p.status);
            const openReq = p.humanRequests?.[0];
            return (
              <div key={p.id} className={`card flex flex-col ${p.status === "human_takeover" ? "ring-2 ring-leash/40" : ""}`}>
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/profiles/${p.id}`} className="text-lg font-extrabold hover:text-beagle-dark">{p.name}</Link>
                  <StatusBadge status={p.status} />
                </div>
                <Link href={`/profiles/${p.id}`} className="my-3 flex justify-center rounded-xl bg-cream py-3">
                  <Mascot scene={sceneFor(p.status)} size={170} />
                </Link>
                {openReq && (
                  <p className="mb-3 rounded-xl bg-leash/10 p-2 text-xs font-semibold text-leash">🙋 Agent needs you: {openReq.reason}</p>
                )}
                {p.status === "error" && p.statusMessage && <p className="mb-3 text-xs text-leash">{p.statusMessage}</p>}
                <p className="text-xs text-bark-3">Last action {timeAgo(p.lastActionAt)} · {p.lastTabs?.length ?? 0} saved tabs</p>
                <div className="mt-4 flex gap-2">
                  <Link href={`/profiles/${p.id}`} className="btn-secondary flex-1">Open</Link>
                  {running ? (
                    <button className="btn-secondary" disabled={busy === p.id} onClick={() => run(p.id, () => call(`v1/profiles/${p.id}/pause`, "POST"))}>
                      Pause
                    </button>
                  ) : (
                    <button className="btn-primary" disabled={busy === p.id} onClick={() => run(p.id, () => call(`v1/profiles/${p.id}/open`, "POST"))}>
                      {busy === p.id ? "Waking…" : "Wake up"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
