import Link from "next/link";

interface LogoProps {
  className?: string;
}

export function ArbivoLogo({ className = "h-8 w-8 sm:h-9 sm:w-9" }: LogoProps) {
  return (
    <div
      className={`relative flex shrink-0 items-center justify-center rounded-xl border border-white/[0.1] bg-[#11141A] p-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_6px_16px_rgba(0,0,0,0.4)] ${className}`}
      aria-hidden="true"
    >
      <svg
        viewBox="0 0 36 36"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="h-full w-full"
      >
        <defs>
          <linearGradient
            id="arbivoEmeraldStroke"
            x1="7"
            y1="6"
            x2="29"
            y2="30"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#34D399" />
            <stop offset="100%" stopColor="#10B981" />
          </linearGradient>
          <linearGradient
            id="arbivoInnerChevron"
            x1="12"
            y1="14"
            x2="24"
            y2="26"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#6EE7B7" />
            <stop offset="100%" stopColor="#059669" />
          </linearGradient>
        </defs>

        {/* Precision Geometric Vault Shield Frame */}
        <path
          d="M18 3.5L29.5 8.2V18.6C29.5 24.9 24.4 29.9 18 32.5C11.6 29.9 6.5 24.9 6.5 18.6V8.2L18 3.5Z"
          stroke="rgba(255,255,255,0.18)"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />

        {/* Interlocking Split-Chevron Apex */}
        <path
          d="M11 23.5L18 10.5L21.5 17"
          stroke="url(#arbivoEmeraldStroke)"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M25 23.5L20 14.3"
          stroke="url(#arbivoInnerChevron)"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Vault Lock Crossbar & Keystone Node */}
        <path
          d="M13.2 21.2H22.8"
          stroke="#34D399"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <circle cx="18" cy="21.2" r="2.2" fill="#090B0E" stroke="#34D399" strokeWidth="1.5" />
      </svg>
    </div>
  );
}

export function BrandLockup({
  href = "/",
  subtitle = "SOLANA ESCROW",
}: {
  href?: string;
  subtitle?: string;
}) {
  const content = (
    <div className="flex shrink-0 items-center gap-2.5">
      <ArbivoLogo className="h-8 w-8 sm:h-9 sm:w-9 shrink-0" />
      <div className="flex items-center gap-2.5 shrink-0">
        <span className="text-lg sm:text-xl font-bold tracking-tight text-white">
          Arb<span className="text-emerald-400">ivo</span>
        </span>
        {subtitle && (
          <span className="hidden rounded-md border border-white/[0.08] bg-[#11141A] px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-[0.14em] text-zinc-400 sm:inline-block">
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
