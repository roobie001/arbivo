"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { QRCodeSVG } from "qrcode.react";
import { Check, Copy, ExternalLink, KeyRound, Smartphone } from "lucide-react";
import { cardClass, secondaryButtonClass } from "@/lib/ui";

interface ContinueOnAnotherDeviceCardProps {
  orderId: string;
  buyerKey: string;
  compact?: boolean;
}

export function ContinueOnAnotherDeviceCard({
  orderId,
  buyerKey,
  compact = false,
}: ContinueOnAnotherDeviceCardProps) {
  const [copied, setCopied] = useState(false);

  const mounted = useSyncExternalStore(
    () => () => undefined,
    () => true,
    () => false
  );

  const relativePath = useMemo(
    () => `/order/${encodeURIComponent(orderId)}#buyerKey=${encodeURIComponent(buyerKey)}`,
    [buyerKey, orderId]
  );

  const trackerUrl = useMemo(() => {
    if (!mounted || typeof window === "undefined") return "";
    return `${window.location.origin}${relativePath}`;
  }, [mounted, relativePath]);

  if (!mounted || !buyerKey) return null;

  async function handleCopy() {
    if (!trackerUrl) return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(trackerUrl);
      } else if (typeof document !== "undefined") {
        const ta = document.createElement("textarea");
        ta.value = trackerUrl;
        ta.style.position = "fixed";
        ta.style.opacity = "0";
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        document.execCommand("copy");
        document.body.removeChild(ta);
      }
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      // Ignore clipboard failures cleanly
    }
  }

  return (
    <div
      className={`${cardClass} border-[#38BDF8]/30 bg-[#38BDF8]/[0.07] ${
        compact ? "p-4" : "p-5 sm:p-6"
      }`}
    >
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
        {/* QR Code */}
        <div className="mx-auto shrink-0 rounded-2xl bg-white p-2.5 shadow-md sm:mx-0">
          <QRCodeSVG value={trackerUrl} size={compact ? 116 : 136} includeMargin={false} />
        </div>

        {/* Details & Controls */}
        <div className="min-w-0 flex-1 space-y-2.5 text-left">
          <div className="flex items-center gap-2">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#38BDF8]/35 bg-[#38BDF8]/15 text-[#38BDF8]">
              <Smartphone className="h-4 w-4" />
            </span>
            <h3 className="text-sm font-bold text-white">
              Continue on another device
            </h3>
          </div>

          <p className="text-xs leading-relaxed text-zinc-300">
            Scan this QR code or save your private tracker link to open this
            order on your phone or another browser. Keep this link private — it
            contains your buyer key in the URL <code className="font-mono text-[#38BDF8]">#</code>{" "}
            fragment.
          </p>

          <div className="break-all select-all rounded-xl border border-white/[0.08] bg-[#090B0E] px-3 py-2 font-mono text-[11px] text-zinc-200">
            {trackerUrl}
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[#38BDF8]/40 bg-[#090B0E] px-3.5 py-1.5 text-xs font-semibold text-[#38BDF8] transition hover:bg-[#161A22]"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-emerald-400" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
              {copied ? "Copied!" : "Copy Tracker Link"}
            </button>

            <Link
              href={relativePath}
              className={`${secondaryButtonClass} min-h-[38px] px-3.5 py-1.5 text-xs`}
            >
              <KeyRound className="h-3.5 w-3.5 text-emerald-400" />
              <span>Open Tracker</span>
              <ExternalLink className="h-3 w-3 text-zinc-400" />
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
