"use client";

import { useState } from "react";
import { CopyButton } from "@/components/CopyButton";
import { call, timeAgo } from "@/lib/client";
import type { ApiKey, Profile } from "@/lib/types";

const snippet = (url: string, key: string) =>
  JSON.stringify({ mcpServers: { pawser: { url, headers: { Authorization: `Bearer ${key}` } } } }, null, 2);

export function KeyManager({ initial, profiles, mcpUrl }: { initial: ApiKey[]; profiles: Profile[]; mcpUrl: string }) {
  const [keys, setKeys] = useState(initial);
  const [name, setName] = useState("");
  const [profileId, setProfileId] = useState("");
  const [created, setCreated] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const r = await call<{ key: string }>("v1/api-keys", "POST", { name: name.trim(), profileId: profileId || undefined });
      setCreated(r.key);
      setName("");
      setKeys((await call<{ keys: ApiKey[] }>("v1/api-keys")).keys);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function revoke(id: string) {
    if (!confirm("Revoke this key? Agents using it stop working immediately.")) return;
    await call(`v1/api-keys/${id}`, "DELETE");
    setKeys((ks) => ks.filter((k) => k.id !== id));
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-extrabold">API keys</h1>
        <p className="text-sm text-bark-3">Keys authenticate agents on the MCP endpoint. Scope a key to one profile to keep agents apart.</p>
      </div>

      <form onSubmit={create} className="card grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
        <div>
          <label className="label" htmlFor="kname">Name</label>
          <input id="kname" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Claude Code laptop" maxLength={60} required />
        </div>
        <div>
          <label className="label" htmlFor="kprofile">Scope</label>
          <select id="kprofile" className="input" value={profileId} onChange={(e) => setProfileId(e.target.value)}>
            <option value="">All my profiles</option>
            {profiles.map((p) => (
              <option key={p.id} value={p.id}>Only “{p.name}”</option>
            ))}
          </select>
        </div>
        <button className="btn-primary" disabled={!name.trim()}>Generate key</button>
        {error && <p className="text-sm text-leash md:col-span-3">{error}</p>}
      </form>

      {created && (
        <div className="card space-y-3 border-beagle/40 bg-beagle/5">
          <p className="text-sm font-extrabold">Copy your key now — it will not be shown again.</p>
          <div className="flex items-center gap-2">
            <code className="flex-1 truncate rounded-lg bg-white px-3 py-2 font-mono text-xs ring-1 ring-cream-3">{created}</code>
            <CopyButton text={created} />
          </div>
          <div className="flex items-center justify-between">
            <span className="label !mb-0">MCP config</span>
            <CopyButton text={snippet(mcpUrl, created)} label="Copy config" />
          </div>
          <pre className="code overflow-x-auto">{snippet(mcpUrl, created)}</pre>
          <p className="text-xs text-bark-3">
            Claude Code: <code className="font-mono">claude mcp add --transport http pawser {mcpUrl} --header &quot;Authorization: Bearer {created.slice(0, 14)}…&quot;</code>
          </p>
        </div>
      )}

      <div className="card !p-0">
        {keys.length === 0 ? (
          <p className="p-5 text-sm text-bark-3">No active keys.</p>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs uppercase tracking-wide text-bark-3">
              <tr className="border-b border-cream-3">
                <th className="px-5 py-3">Name</th>
                <th className="px-5 py-3">Key</th>
                <th className="px-5 py-3">Scope</th>
                <th className="px-5 py-3">Last used</th>
                <th />
              </tr>
            </thead>
            <tbody className="divide-y divide-cream-2">
              {keys.map((k) => (
                <tr key={k.id}>
                  <td className="px-5 py-3 font-semibold">{k.name}</td>
                  <td className="px-5 py-3 font-mono text-xs text-bark-3">pwsr_{k.prefix}_…</td>
                  <td className="px-5 py-3 text-bark-2">{k.profile ? k.profile.name : "All profiles"}</td>
                  <td className="px-5 py-3 text-bark-3">{timeAgo(k.lastUsedAt)}</td>
                  <td className="px-5 py-3 text-right">
                    <button className="btn-danger !px-3 !py-1 text-xs" onClick={() => revoke(k.id)}>Revoke</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h2 className="font-extrabold">Connect an agent</h2>
        <p className="mt-1 text-sm text-bark-2">Add this to your MCP client config (Claude Desktop, Cursor, …), replacing the key:</p>
        <pre className="code mt-3 overflow-x-auto">{snippet(mcpUrl, "<API_KEY>")}</pre>
      </div>
    </div>
  );
}
