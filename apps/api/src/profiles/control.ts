import type { Services } from "../services.ts";
import { AppError, Errors } from "../errors.ts";

/** Human takes over: MCP tools are locked until hand-back. */
export async function takeOver(s: Services, profileId: string) {
  const live = s.manager.getLive(profileId);
  if (!live) throw Errors.notOpen();
  await s.manager.setStatus(profileId, "human_takeover", null, { takeoverAt: new Date(), lastActionAt: new Date() });
}

export async function handBack(s: Services, profileId: string) {
  const p = await s.db.browserProfile.findUniqueOrThrow({ where: { id: profileId } });
  if (p.status !== "human_takeover") throw new AppError("not_in_takeover", "The profile is not under human control.", 409);
  await s.manager.setStatus(profileId, "idle", null, { takeoverAt: null, lastActionAt: new Date() });
  const open = await s.db.humanRequest.findMany({ where: { profileId, status: "open" } });
  await s.db.humanRequest.updateMany({ where: { profileId, status: "open" }, data: { status: "resolved", resolvedAt: new Date() } });
  for (const r of open) s.events.emit({ type: "human.resolved", userId: p.userId, profileId, requestId: r.id });
}

/** Agent asks a human to step in (first login, 2FA, captcha...). Locks the agent out. */
export async function requestHuman(s: Services, profileId: string, reason: string) {
  const p = await s.db.browserProfile.findUniqueOrThrow({ where: { id: profileId } });
  const req = await s.db.humanRequest.create({ data: { profileId, reason } });
  await s.manager.setStatus(profileId, "human_takeover", reason, { takeoverAt: new Date(), lastActionAt: new Date() });
  s.events.emit({ type: "human.requested", userId: p.userId, profileId, requestId: req.id, reason });
  return req;
}
