import type { ProfileStatus } from "@/lib/types";

/**
 * Placeholder beagle illustrations (simple SVG) for each agent state:
 *   idle / stopped     → sleeping in a basket
 *   working / starting → sniffing a browser tab
 *   human_takeover     → on a leash
 * Replace with the final artwork later; keep the same `scene` names.
 */
export type MascotScene = "sleeping" | "sniffing" | "leash" | "confused";

export function sceneFor(status: ProfileStatus): MascotScene {
  switch (status) {
    case "working":
    case "starting":
      return "sniffing";
    case "human_takeover":
      return "leash";
    case "error":
      return "confused";
    default:
      return "sleeping";
  }
}

const C = {
  tan: "#d9772b",
  tanDark: "#a9541c",
  ear: "#5b3a24",
  white: "#fffaf2",
  nose: "#2e1d13",
  basket: "#b98552",
  basketDark: "#8c5e34",
  cushion: "#f3c98b",
  leash: "#c0392b",
};

/** Beagle head, centered at (0,0), ~100px wide. */
function Head({ eyes = "open" }: { eyes?: "open" | "closed" }) {
  return (
    <g>
      {/* ears */}
      <path d="M-38 -18 C-58 -10 -60 30 -44 44 C-34 52 -26 34 -26 18 Z" fill={C.ear} />
      <path d="M38 -18 C58 -10 60 30 44 44 C34 52 26 34 26 18 Z" fill={C.ear} />
      {/* face */}
      <ellipse cx="0" cy="0" rx="34" ry="36" fill={C.tan} />
      {/* blaze + muzzle */}
      <path d="M-6 -34 C-4 -10 -10 6 -20 16 C-20 34 20 34 20 16 C10 6 4 -10 6 -34 Z" fill={C.white} />
      <ellipse cx="0" cy="22" rx="20" ry="14" fill={C.white} />
      {/* nose */}
      <ellipse cx="0" cy="14" rx="8" ry="6" fill={C.nose} />
      <path d="M0 20 C-2 26 -8 28 -12 26 M0 20 C2 26 8 28 12 26" stroke={C.nose} strokeWidth="2" fill="none" strokeLinecap="round" />
      {/* eyes */}
      {eyes === "open" ? (
        <>
          <circle cx="-14" cy="-6" r="4.5" fill={C.nose} />
          <circle cx="14" cy="-6" r="4.5" fill={C.nose} />
          <circle cx="-12.5" cy="-7.5" r="1.4" fill="#fff" />
          <circle cx="15.5" cy="-7.5" r="1.4" fill="#fff" />
        </>
      ) : (
        <>
          <path d="M-19 -5 Q-14 0 -9 -5" stroke={C.nose} strokeWidth="2.5" fill="none" strokeLinecap="round" />
          <path d="M9 -5 Q14 0 19 -5" stroke={C.nose} strokeWidth="2.5" fill="none" strokeLinecap="round" />
        </>
      )}
    </g>
  );
}

function Sleeping() {
  return (
    <g>
      <ellipse cx="100" cy="128" rx="78" ry="10" fill="#000" opacity="0.06" />
      {/* basket back */}
      <path d="M28 84 Q100 50 172 84 L164 122 Q100 136 36 122 Z" fill={C.basketDark} />
      <ellipse cx="100" cy="86" rx="68" ry="16" fill={C.cushion} />
      <g transform="translate(100 82) rotate(-8) scale(0.72)">
        <Head eyes="closed" />
      </g>
      {/* basket front with weave */}
      <path d="M30 96 Q100 116 170 96 L164 124 Q100 140 36 124 Z" fill={C.basket} />
      {[0, 1, 2, 3, 4, 5, 6].map((i) => (
        <path key={i} d={`M${46 + i * 18} 104 l4 24`} stroke={C.basketDark} strokeWidth="2" opacity="0.6" />
      ))}
      <text x="140" y="44" fontFamily="ui-rounded, system-ui" fontWeight="700" fill={C.tanDark} fontSize="18">z</text>
      <text x="154" y="30" fontFamily="ui-rounded, system-ui" fontWeight="700" fill={C.tanDark} fontSize="13" opacity="0.7">z</text>
    </g>
  );
}

function Sniffing() {
  return (
    <g>
      <ellipse cx="100" cy="128" rx="78" ry="10" fill="#000" opacity="0.06" />
      {/* browser tab */}
      <rect x="104" y="40" width="80" height="70" rx="8" fill="#fff" stroke={C.basketDark} strokeWidth="3" />
      <path d="M104 52 h80" stroke={C.basketDark} strokeWidth="3" />
      <circle cx="113" cy="46" r="2.5" fill={C.leash} />
      <circle cx="121" cy="46" r="2.5" fill={C.cushion} />
      <rect x="114" y="62" width="44" height="6" rx="3" fill={C.cushion} />
      <rect x="114" y="74" width="60" height="6" rx="3" fill="#ead9c3" />
      <rect x="114" y="86" width="36" height="6" rx="3" fill="#ead9c3" />
      {/* sniff lines */}
      <path d="M92 66 q6 -4 0 -8 M98 72 q6 -4 0 -8" stroke={C.tanDark} strokeWidth="2" fill="none" strokeLinecap="round" />
      <g transform="translate(62 82) rotate(14) scale(0.78)">
        <Head />
      </g>
    </g>
  );
}

function Leash() {
  return (
    <g>
      <ellipse cx="100" cy="128" rx="78" ry="10" fill="#000" opacity="0.06" />
      {/* leash to the top-right "hand" */}
      <path d="M112 104 C140 90 150 50 172 22" stroke={C.leash} strokeWidth="4" fill="none" strokeLinecap="round" />
      <circle cx="174" cy="20" r="9" fill="#f1c7a0" stroke={C.tanDark} strokeWidth="2" />
      <g transform="translate(96 74) scale(0.82)">
        <Head />
      </g>
      {/* collar */}
      <path d="M72 104 Q96 116 120 104" stroke={C.leash} strokeWidth="7" fill="none" strokeLinecap="round" />
      <circle cx="112" cy="108" r="4" fill="#f5c542" />
    </g>
  );
}

function Confused() {
  return (
    <g>
      <ellipse cx="100" cy="128" rx="78" ry="10" fill="#000" opacity="0.06" />
      <g transform="translate(100 78) rotate(-12) scale(0.82)">
        <Head />
      </g>
      <text x="138" y="44" fontFamily="ui-rounded, system-ui" fontWeight="800" fill={C.leash} fontSize="30">?</text>
    </g>
  );
}

export function Mascot({ scene, size = 160, className = "" }: { scene: MascotScene; size?: number; className?: string }) {
  const label = { sleeping: "Beagle sleeping in a basket", sniffing: "Beagle sniffing a browser tab", leash: "Beagle on a leash", confused: "Confused beagle" }[scene];
  return (
    <svg viewBox="0 0 200 140" width={size} height={(size * 140) / 200} role="img" aria-label={label} className={className}>
      {scene === "sleeping" && <Sleeping />}
      {scene === "sniffing" && <Sniffing />}
      {scene === "leash" && <Leash />}
      {scene === "confused" && <Confused />}
    </svg>
  );
}

export function PawIcon({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={className} fill="currentColor">
      <ellipse cx="12" cy="16" rx="5.2" ry="4.4" />
      <ellipse cx="5.2" cy="10.4" rx="2.3" ry="2.9" />
      <ellipse cx="9.2" cy="6" rx="2.3" ry="3" />
      <ellipse cx="14.8" cy="6" rx="2.3" ry="3" />
      <ellipse cx="18.8" cy="10.4" rx="2.3" ry="2.9" />
    </svg>
  );
}
