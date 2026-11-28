export default function BackgroundPattern() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#090B0E]"
    >
      {/* Top radial Vault Emerald spotlight */}
      <div
        className="absolute inset-x-0 -top-40 h-[520px]"
        style={{
          background:
            "radial-gradient(60% 60% at 50% 0%, rgba(16, 185, 129, 0.12) 0%, rgba(56, 189, 248, 0.04) 48%, transparent 100%)",
        }}
      />

      {/* Subtle architectural hairline grid */}
      <div
        className="absolute inset-0 opacity-60"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(255, 255, 255, 0.028) 1px, transparent 1px), linear-gradient(to bottom, rgba(255, 255, 255, 0.028) 1px, transparent 1px)",
          backgroundSize: "48px 48px",
          maskImage:
            "radial-gradient(ellipse 85% 70% at 50% 20%, black 35%, transparent 100%)",
        }}
      />
    </div>
  );
}
