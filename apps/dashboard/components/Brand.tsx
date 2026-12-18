import Link from "next/link";
import { PawIcon } from "./Mascot";

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="flex items-center gap-2 text-lg font-extrabold tracking-tight text-bark">
      <span className="grid h-8 w-8 place-items-center rounded-xl bg-beagle text-white shadow-[0_2px_0_0_var(--color-beagle-dark)]">
        <PawIcon size={18} />
      </span>
      Pawser
    </Link>
  );
}
