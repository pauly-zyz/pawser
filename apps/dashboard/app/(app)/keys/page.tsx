import type { Metadata } from "next";
import { api } from "@/lib/session";
import type { ApiKey, Me, Profile } from "@/lib/types";
import { KeyManager } from "./KeyManager";

export const metadata: Metadata = { title: "API keys" };

export default async function KeysPage() {
  const [{ keys }, { profiles }, me] = await Promise.all([
    api<{ keys: ApiKey[] }>("/v1/api-keys"),
    api<{ profiles: Profile[] }>("/v1/profiles"),
    api<Me>("/v1/me"),
  ]);
  return <KeyManager initial={keys} profiles={profiles} mcpUrl={me.mcpUrl} />;
}
