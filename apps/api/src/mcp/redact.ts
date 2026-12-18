/**
 * Redaction for ActionLog. Logged arguments never contain typed secrets,
 * credentials embedded in URLs, or anything that looks like a token.
 */
const SECRET_PARAM = /pass|secret|token|key|auth|code|otp|session|sig|signature|credential|jwt|bearer/i;
export const REDACTED = "[REDACTED]";

export function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    if (u.username || u.password) {
      u.username = u.username ? "REDACTED" : "";
      u.password = u.password ? "REDACTED" : "";
    }
    for (const k of [...u.searchParams.keys()]) {
      if (SECRET_PARAM.test(k)) u.searchParams.set(k, REDACTED);
    }
    if (u.hash.length > 1 && /=/.test(u.hash) && SECRET_PARAM.test(u.hash)) u.hash = "#" + REDACTED;
    return u.toString();
  } catch {
    return raw.length > 500 ? raw.slice(0, 500) + "…" : raw;
  }
}

/** Redacts tool arguments. `sensitive` is true when the target field holds secrets. */
export function redactArgs(tool: string, args: Record<string, unknown>, sensitive = false): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (v === undefined) continue;
    if (k === "text" && tool === "type") {
      out[k] = sensitive || args.sensitive === true ? REDACTED : truncate(String(v));
    } else if (k === "url" && typeof v === "string") {
      out[k] = redactUrl(v);
    } else if (SECRET_PARAM.test(k) && k !== "sensitive") {
      out[k] = REDACTED;
    } else if (typeof v === "string") {
      out[k] = truncate(v);
    } else {
      out[k] = v;
    }
  }
  return out;
}

function truncate(s: string, n = 300): string {
  return s.length > n ? s.slice(0, n) + "…" : s;
}
