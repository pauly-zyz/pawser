import type { ProfileStatus } from "@/lib/types";

const styles: Record<ProfileStatus, { label: string; cls: string }> = {
  stopped: { label: "Napping", cls: "bg-cream-2 text-bark-2" },
  starting: { label: "Waking up", cls: "bg-beagle/15 text-beagle-dark" },
  idle: { label: "Idle", cls: "bg-moss/15 text-moss" },
  working: { label: "Sniffing", cls: "bg-beagle/20 text-beagle-dark" },
  human_takeover: { label: "On the leash", cls: "bg-leash/15 text-leash" },
  pausing: { label: "Saving", cls: "bg-cream-2 text-bark-2" },
  error: { label: "Needs attention", cls: "bg-leash/15 text-leash" },
};

export function StatusBadge({ status }: { status: ProfileStatus }) {
  const s = styles[status] ?? styles.stopped;
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ${s.cls}`}>
      <span className={`h-1.5 w-1.5 rounded-full bg-current ${status === "working" || status === "starting" ? "animate-pulse" : ""}`} />
      {s.label}
    </span>
  );
}
