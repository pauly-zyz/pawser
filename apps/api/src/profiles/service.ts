import type { Services } from "../services.ts";
import { Errors } from "../errors.ts";
import { generateWrappedKey } from "../storage/crypto.ts";

export async function createProfile(s: Services, userId: string, name: string) {
  const count = await s.db.browserProfile.count({ where: { userId, deletedAt: null } });
  if (count >= s.cfg.MAX_PROFILES_PER_USER) throw Errors.tooManyProfiles(s.cfg.MAX_PROFILES_PER_USER);
  return s.db.$transaction(async (tx) => {
    const p = await tx.browserProfile.create({ data: { userId, name, wrappedKey: "" } });
    return tx.browserProfile.update({
      where: { id: p.id },
      data: { wrappedKey: generateWrappedKey(s.masterKey, p.id) },
      select: publicProfileSelect,
    });
  });
}

export const publicProfileSelect = {
  id: true,
  name: true,
  status: true,
  statusMessage: true,
  lastActionAt: true,
  lastStartedAt: true,
  lastPausedAt: true,
  takeoverAt: true,
  archiveBytes: true,
  lastTabs: true,
  createdAt: true,
} as const;

/** Loads a profile owned by `userId` or throws not found (no existence leak across users). */
export async function getOwnedProfile(s: Services, userId: string, profileId: string) {
  const p = await s.db.browserProfile.findFirst({ where: { id: profileId, userId, deletedAt: null } });
  if (!p) throw Errors.notFound();
  return p;
}

/** Resolves a profile by id or (case-insensitive) name for a user. */
export async function findProfile(s: Services, userId: string, idOrName: string) {
  return s.db.browserProfile.findFirst({
    where: {
      userId,
      deletedAt: null,
      OR: [{ id: idOrName }, { name: { equals: idOrName, mode: "insensitive" } }],
    },
    orderBy: { createdAt: "asc" },
  });
}
