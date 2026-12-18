import type { Metadata } from "next";
import { api } from "@/lib/session";
import type { Me, Profile } from "@/lib/types";
import { ProfileList } from "./ProfileList";

export const metadata: Metadata = { title: "Profiles" };

export default async function ProfilesPage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const [{ profiles }, me] = await Promise.all([api<{ profiles: Profile[] }>("/v1/profiles"), api<Me>("/v1/me")]);
  const { welcome } = await searchParams;
  return <ProfileList initial={profiles} me={me} welcome={welcome === "1"} />;
}
