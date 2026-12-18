import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ApiError, api } from "@/lib/session";
import type { ActionLogEntry, Profile } from "@/lib/types";
import { ProfileDetail } from "./ProfileDetail";

export const metadata: Metadata = { title: "Profile" };

export default async function ProfilePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const [{ profile, live }, { logs, nextCursor }] = await Promise.all([
      api<{ profile: Profile; live: boolean }>(`/v1/profiles/${encodeURIComponent(id)}`),
      api<{ logs: ActionLogEntry[]; nextCursor: string | null }>(`/v1/profiles/${encodeURIComponent(id)}/logs?limit=50`),
    ]);
    return <ProfileDetail initial={profile} initialLive={live} initialLogs={logs} initialCursor={nextCursor} />;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) notFound();
    throw e;
  }
}
