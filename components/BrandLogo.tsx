import Link from "next/link";

interface LogoProps {
  className?: string;
  size?: "sm" | "md" | "lg";
}

export function ArbivoLogo({ className = "h-8 w-8 sm:h-9 sm:w-9" }: LogoProps) {
  return (
    <div
      className={`relative flex shrink-0 items-center justify-center rounded-xl border border-slate-800/90 bg-gradient-to-b from-slate-900 to-[#030712] p-1.5 shadow-md shadow-amber-500/5 ${className}`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-full w-full"
      >
        <defs>
          <linearGradient id="arbivoGoldGradient" x1="6" y1="6" x2="30" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FDE047" />
            <stop offset="50%" stopColor="#EAB308" />
            <stop offset="100%" stopColor="#CA8A04" />
          </linearGradient>
          <linearGradient id="arbivoEmeraldGradient" x1="12" y1="16" x2="24" y2="24" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#34D399" />
            <stop offset="100%" stopColor="#059669" />
          </linearGradient>
          <filter id="arbivoVaultGlow" x="-20%" y="-20%" width="140%" height="140%">
            <feDropShadow dx="0" dy="1" stdDeviation="1.5" floodColor="#EAB308" floodOpacity="0.25" />
          </filter>
        </defs>

        {/* Outer Vault Hexagonal Shield Boundary */}
        <path
          d="M18 3L30 8.5V19.5C30 25.5 24.5 30.5 18 33C11.5 30.5 6 25.5 6 19.5V8.5L18 3Z"
          stroke="#334155"
          strokeWidth="1.25"
          strokeLinejoin="round"
          className="opacity-75"
        />

        {/* Arbivo Apex 'A' Vault Arch */}
        <path
          d="M10.5 25.5L18 9L25.5 25.5"
          stroke="url(#arbivoGoldGradient)"
          strokeWidth="2.75"
          strokeLinecap="round"
          strokeLinejoin="round"
          filter="url(#arbivoVaultGlow)"
        />

        {/* Escrow Bridge Crossbar */}
        <path
          d="M13 20.5H23"
          stroke="url(#arbivoEmeraldGradient)"
          strokeWidth="2.4"
          strokeLinecap="round"
        />

        {/* Center Emerald Arbitration Node */}
        <circle cx="18" cy="20.5" r="2.75" fill="url(#arbivoEmeraldGradient)" />
        <circle cx="18" cy="20.5" r="1.1" fill="#030712" />
      </svg>
    </div>
  );
}

export function BrandLockup({
  href = "/",
  subtitle = "Solana Escrow",
}: {
  href?: string;
  subtitle?: string;
}) {
  const content = (
    <div className="flex shrink-0 items-center gap-2 sm:gap-2.5">
      <ArbivoLogo className="h-8 w-8 sm:h-9 sm:w-9 shrink-0" />
      <div className="flex items-baseline gap-2 shrink-0">
        <span className="text-xl sm:text-2xl font-bold tracking-tight text-white">
          Arb<span className="text-amber-500">ivo</span>
        </span>
        {subtitle && (
          <span className="hidden rounded-full border border-slate-800 bg-slate-900/90 px-2.5 py-0.5 text-xs font-medium text-slate-400 sm:inline-block">
            {subtitle}
          </span>
        )}
      </div>
    </div>
  );

  if (href) {
    return (
      <Link href={href} className="group shrink-0 transition hover:opacity-95">
        {content}
      </Link>
    );
  }

  return content;
}
