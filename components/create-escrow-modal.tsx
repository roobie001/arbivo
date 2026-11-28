"use client";

import { useEffect, useState, type FormEvent } from "react";
import {
  Check,
  Copy,
  ExternalLink,
  Link2,
  Loader2,
  Pencil,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  isValidSolanaAddress,
  shortSolanaAddress,
  tryGetArbivoVaultAddress,
  type SolanaNetwork,
  type TokenSymbol,
} from "@/lib/solana";
import {
  formatTokenAmount,
  formatTokenEquivalents,
  getTokenPrices,
  isValidTokenInput,
  type TokenPrices,
} from "@/lib/format";
import { DEFAULT_DIAL_CODE, toE164 } from "@/lib/phone";
import type { Seller } from "@/lib/supabase";
import {
  buildWhatsAppShareUrl,
  encodeOrderMetadata,
  getSavedSellerProfile,
  getSolanaNetwork,
  saveRecentDeal,
  saveSellerProfile,
  SELLER_TOKEN_KEY,
  setSolanaNetwork,
  type SellerProfile,
} from "@/lib/storage";
import {
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/lib/ui";
import { PhoneInput } from "@/components/phone-input";

type Props = {
  open: boolean;
  onClose: () => void;
  network?: SolanaNetwork;
  onNetworkChange?: (net: SolanaNetwork) => void;
};

export function CreateEscrowModal({
  open,
  onClose,
  network: controlledNetwork,
  onNetworkChange,
}: Props) {
  const [seller, setSeller] = useState<Seller | null>(null);
  const [editing, setEditing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedBuyer, setCopiedBuyer] = useState(false);
  const [copiedSeller, setCopiedSeller] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [sellerResult, setSellerResult] = useState<string | null>(null);
  const [whatsAppUrl, setWhatsAppUrl] = useState<string | null>(null);

  // Profile Fields
  const [storeName, setStoreName] = useState(
    () => getSavedSellerProfile()?.store_name || ""
  );
  const [sellerPhone, setSellerPhone] = useState(() => {
    const p = getSavedSellerProfile()?.phone || "";
    const digits = p.replace(/\D/g, "");
    if (digits.startsWith("234") && digits.length > 3) return digits.slice(3);
    return digits;
  });
  const [dialCode, setDialCode] = useState(DEFAULT_DIAL_CODE.dial);
  const [socialHandle, setSocialHandle] = useState("");
  const [payoutAddress, setPayoutAddress] = useState(
    () => getSavedSellerProfile()?.payout_address || ""
  );

  // Order Fields
  const [tokenSymbol, setTokenSymbol] = useState<TokenSymbol>("USDC");
  const [itemTitle, setItemTitle] = useState("");
  const [itemPrice, setItemPrice] = useState("");
  const [deliveryFee, setDeliveryFee] = useState("0");
  const [itemCondition, setItemCondition] = useState("");
  const [deliveryNotes, setDeliveryNotes] = useState("");
  const [overrideAddress, setOverrideAddress] = useState(false);
  const [orderAddress, setOrderAddress] = useState("");

  // Live Exchange Rates & Network
  const [prices, setPrices] = useState<TokenPrices | null>(null);
  const [internalNetwork, setInternalNetwork] = useState<SolanaNetwork>(() =>
    getSolanaNetwork()
  );

  const activeNetwork = controlledNetwork ?? internalNetwork;

  useEffect(() => {
    void getTokenPrices().then(setPrices);
  }, []);

  useEffect(() => {
    let active = true;
    async function hydrate() {
      const savedProfile = getSavedSellerProfile();
      const url = new URL(window.location.href);
      const token =
        url.searchParams.get("sellerToken") ??
        savedProfile?.seller_secret_token ??
        localStorage.getItem(SELLER_TOKEN_KEY);

      if (!token) {
        if (active) setLoading(false);
        return;
      }

      try {
        const response = await fetch(
          `/api/seller?token=${encodeURIComponent(token)}`
        );
        if (response.ok) {
          const data = (await response.json()) as { seller: Seller };
          if (active && data.seller) {
            setSeller(data.seller);
            setStoreName(data.seller.store_name);
            setSocialHandle(data.seller.social_handle ?? "");
            setPayoutAddress(data.seller.payout_address);

            saveSellerProfile({
              store_name: data.seller.store_name,
              phone: savedProfile?.phone || "",
              social_handle: data.seller.social_handle ?? "",
              payout_address: data.seller.payout_address,
              seller_secret_token: data.seller.seller_secret_token,
            });

            if (url.searchParams.has("sellerToken")) {
              window.history.replaceState({}, "", window.location.pathname);
            }
          }
        }
      } catch {
        // Continue with local profile
      } finally {
        if (active) setLoading(false);
      }
    }

    void hydrate();
    return () => {
      active = false;
    };
  }, []);

  function handleToggleNetwork(net: SolanaNetwork) {
    setInternalNetwork(net);
    setSolanaNetwork(net);
    onNetworkChange?.(net);
  }

  async function saveProfile(event: FormEvent) {
    event.preventDefault();
    setError(null);
    const phone = toE164(dialCode, sellerPhone) || sellerPhone.trim();

    if (!storeName.trim() || !isValidSolanaAddress(payoutAddress)) {
      setError(
        "Enter a store name and a valid Solana payout wallet address (base58 public key)."
      );
      return;
    }

    setSaving(true);
    try {
      const response = await fetch("/api/seller", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          seller_secret_token:
            seller?.seller_secret_token ??
            localStorage.getItem(SELLER_TOKEN_KEY) ??
            undefined,
          store_name: storeName.trim(),
          social_handle: socialHandle.trim() || phone || null,
          payout_address: payoutAddress.trim(),
        }),
      });
      const data = (await response.json()) as {
        seller?: Seller;
        error?: string;
      };
      if (!response.ok || !data.seller) {
        throw new Error(data.error ?? "Failed to save profile.");
      }

      setSeller(data.seller);
      const profileData: SellerProfile = {
        store_name: data.seller.store_name,
        phone,
        social_handle: data.seller.social_handle ?? "",
        payout_address: data.seller.payout_address,
        seller_secret_token: data.seller.seller_secret_token,
      };
      saveSellerProfile(profileData);
      setEditing(false);
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Failed to save profile."
      );
    } finally {
      setSaving(false);
    }
  }

  async function createOrder(event: FormEvent) {
    event.preventDefault();
    setError(null);

    const sellerToken =
      seller?.seller_secret_token ??
      localStorage.getItem(SELLER_TOKEN_KEY) ??
      "";
    const parsedAmount = Number.parseFloat(itemPrice);
    const parsedFee = Number.parseFloat(deliveryFee) || 0;

    if (
      !seller ||
      !seller.id ||
      !sellerToken ||
      !itemTitle.trim() ||
      !isValidTokenInput(itemPrice, tokenSymbol) ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount <= 0
    ) {
      setError(`Enter an item title and a positive ${tokenSymbol} amount.`);
      return;
    }

    const payout = overrideAddress
      ? orderAddress.trim()
      : seller.payout_address;
    if (!isValidSolanaAddress(payout)) {
      setError("Use a valid base58 Solana payout wallet address.");
      return;
    }

    const { address: vaultAddress, error: vaultError } =
      tryGetArbivoVaultAddress();
    if (!vaultAddress) {
      setError(
        vaultError ||
          "Arbivo escrow vault address is not configured. Set NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS."
      );
      return;
    }

    setSaving(true);
    try {
      const encodedNotes = encodeOrderMetadata(deliveryNotes.trim(), {
        item_condition: itemCondition.trim() || undefined,
        item_description: deliveryNotes.trim() || undefined,
      });

      const phone = toE164(dialCode, sellerPhone) || sellerPhone.trim();

      const payload = {
        item_title: itemTitle.trim(),
        amount: parsedAmount,
        delivery_fee: parsedFee,
        delivery_notes: encodedNotes,
        seller_id: seller.id,
        seller_secret_token: sellerToken,
        seller_name: seller.store_name,
        seller_phone: phone,
        vendor_address: payout,
        seller_wallet_address: payout,
        escrow_vault_address: vaultAddress,
        network: activeNetwork,
        token_symbol: tokenSymbol,
      };

      const response = await fetch("/api/orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });

      const data = (await response.json()) as {
        id?: string;
        sellerKey?: string;
        error?: string;
      };

      if (!response.ok || !data.id) {
        throw new Error(data.error ?? "Failed to create order.");
      }

      const payLink = `${window.location.origin}/pay/${data.id}`;
      const trackLink = `${window.location.origin}/order/${data.id}${
        data.sellerKey ? `?key=${encodeURIComponent(data.sellerKey)}` : ""
      }`;

      setResult(payLink);
      setSellerResult(trackLink);

      saveRecentDeal({
        id: data.id,
        item_title: itemTitle.trim(),
        amount: parsedAmount,
        delivery_fee: parsedFee,
        token_symbol: tokenSymbol,
        network: activeNetwork,
        role: "seller",
        status: "PENDING_PAYMENT",
        created_at: new Date().toISOString(),
        sellerKey: data.sellerKey,
        vendor_address: payout,
      });

      const totalAmount = parsedAmount + parsedFee;
      const equiv = formatTokenEquivalents(
        totalAmount,
        tokenSymbol,
        prices
      ).summary;
      setWhatsAppUrl(
        buildWhatsAppShareUrl({
          itemTitle: itemTitle.trim(),
          amount: totalAmount,
          tokenSymbol,
          orderUrl: payLink,
          usdNgnText: equiv,
        })
      );

      setItemTitle("");
      setItemPrice("");
      setDeliveryFee("0");
      setItemCondition("");
      setDeliveryNotes("");
    } catch (reason) {
      setError(
        reason instanceof Error ? reason.message : "Failed to create order."
      );
    } finally {
      setSaving(false);
    }
  }

  async function copyValue(value: string, isBuyer: boolean) {
    await navigator.clipboard.writeText(value);
    if (isBuyer) {
      setCopiedBuyer(true);
      window.setTimeout(() => setCopiedBuyer(false), 2000);
    } else {
      setCopiedSeller(true);
      window.setTimeout(() => setCopiedSeller(false), 2000);
    }
  }

  if (!open) return null;

  const profileReady = Boolean(seller) && !editing;
  const syncLink = seller
    ? `${window.location.origin}/?sellerToken=${seller.seller_secret_token}`
    : "";

  const calculatedTotal =
    (Number.parseFloat(itemPrice) || 0) + (Number.parseFloat(deliveryFee) || 0);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/80 backdrop-blur-sm p-0 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        className="max-h-[90vh] w-full max-w-lg overflow-y-auto overflow-x-hidden rounded-t-2xl border border-slate-800 bg-[#0F172A] p-5 sm:rounded-2xl sm:p-8 shadow-2xl"
      >
        {/* Header & Network Switcher */}
        <div className="mb-6 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-500">
                Arbivo Seller
              </p>
              <div className="flex shrink-0 rounded-full border border-slate-800 bg-[#030712] p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => handleToggleNetwork("devnet")}
                  className={`rounded-full px-2.5 py-0.5 transition ${
                    activeNetwork === "devnet"
                      ? "bg-amber-500 text-[#030712] font-bold"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Devnet
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleNetwork("mainnet-beta")}
                  className={`rounded-full px-2.5 py-0.5 transition ${
                    activeNetwork === "mainnet-beta"
                      ? "bg-amber-500 text-[#030712] font-bold"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  Mainnet
                </button>
              </div>
            </div>
            <h2 className="mt-1.5 text-xl sm:text-2xl font-bold tracking-tight text-white">
              {profileReady ? "Create Escrow Link" : "Seller Profile Setup"}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-xl p-2 text-slate-400 hover:bg-slate-800 hover:text-white shrink-0"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {loading ? (
          <div className="flex justify-center p-12">
            <Loader2 className="h-7 w-7 animate-spin text-amber-500" />
          </div>
        ) : profileReady ? (
          <>
            {/* Saved Profile Summary Card */}
            <div className="mb-5 rounded-2xl border border-slate-800 bg-[#030712] p-4 sm:p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Saved Seller Profile
                  </p>
                  <p className="font-bold text-white text-base mt-0.5 truncate">
                    {seller!.store_name}
                  </p>
                  <p className="font-mono text-xs text-slate-400 mt-0.5">
                    {shortSolanaAddress(seller!.payout_address)}
                  </p>
                </div>
                <div className="flex gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800 hover:text-white"
                  >
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </button>
                  <button
                    type="button"
                    onClick={() => void copyValue(syncLink, false)}
                    className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-400 hover:bg-amber-500/20"
                  >
                    {copiedSeller ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    Sync
                  </button>
                </div>
              </div>
            </div>

            {/* Escrow Link Form — single-column safe at 375px */}
            <form onSubmit={createOrder} className="space-y-4">
              {/* Token Selector (USDC default or SOL) */}
              <div>
                <span className={labelClass}>Settlement Token *</span>
                <div className="grid grid-cols-2 gap-2 rounded-xl border border-slate-800 bg-[#030712] p-1.5">
                  {(["USDC", "SOL"] as const).map((token) => (
                    <button
                      key={token}
                      type="button"
                      onClick={() => setTokenSymbol(token)}
                      className={`min-h-[42px] rounded-lg text-xs font-semibold transition ${
                        tokenSymbol === token
                          ? "bg-amber-500 text-slate-950 font-bold shadow-sm"
                          : "text-slate-400 hover:text-white"
                      }`}
                    >
                      {token === "USDC" ? "USDC (SPL)" : "SOL (Native)"}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label htmlFor="item-title" className={labelClass}>
                  Item / Order Title *
                </label>
                <input
                  id="item-title"
                  value={itemTitle}
                  onChange={(e) => setItemTitle(e.target.value)}
                  placeholder="e.g. Nike Dunk Low Retro"
                  className={`${inputClass} min-w-0`}
                />
              </div>

              {/* Price & Delivery Fee (single column on 375px, 2-col on sm+) */}
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <label htmlFor="amount" className={labelClass}>
                    Item Price ({tokenSymbol}) *
                  </label>
                  <input
                    id="amount"
                    inputMode="decimal"
                    value={itemPrice}
                    onChange={(e) => setItemPrice(e.target.value)}
                    placeholder={tokenSymbol === "USDC" ? "25.00" : "0.25"}
                    className={`${inputClass} min-w-0`}
                  />
                  {itemPrice && isValidTokenInput(itemPrice, tokenSymbol) && (
                    <p className="mt-1.5 text-xs text-amber-400 font-medium tabular-nums">
                      {
                        formatTokenEquivalents(
                          Number(itemPrice),
                          tokenSymbol,
                          prices
                        ).summary
                      }
                    </p>
                  )}
                </div>

                <div className="min-w-0">
                  <label htmlFor="delivery-fee" className={labelClass}>
                    Delivery Fee ({tokenSymbol})
                  </label>
                  <input
                    id="delivery-fee"
                    inputMode="decimal"
                    value={deliveryFee}
                    onChange={(e) => setDeliveryFee(e.target.value)}
                    placeholder="0"
                    className={`${inputClass} min-w-0`}
                  />
                </div>
              </div>

              <div>
                <label htmlFor="condition" className={labelClass}>
                  Item Condition{" "}
                  <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <input
                  id="condition"
                  value={itemCondition}
                  onChange={(e) => setItemCondition(e.target.value)}
                  placeholder="e.g. Brand New, Sealed"
                  className={`${inputClass} min-w-0`}
                />
              </div>

              <div>
                <label htmlFor="delivery-notes" className={labelClass}>
                  Delivery SLA / Notes{" "}
                  <span className="font-normal text-slate-500">(optional)</span>
                </label>
                <input
                  id="delivery-notes"
                  value={deliveryNotes}
                  onChange={(e) => setDeliveryNotes(e.target.value)}
                  placeholder="e.g. Same-day delivery via rider"
                  className={`${inputClass} min-w-0`}
                />
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={overrideAddress}
                  onChange={(e) => {
                    setOverrideAddress(e.target.checked);
                    setOrderAddress(seller!.payout_address);
                  }}
                  className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-amber-500 focus:ring-amber-500"
                />
                Use custom Solana payout address for this order
              </label>

              {overrideAddress && (
                <div>
                  <input
                    value={orderAddress}
                    onChange={(e) => setOrderAddress(e.target.value)}
                    className={`${inputClass} font-mono text-xs min-w-0`}
                    placeholder="Solana wallet public key (base58)"
                  />
                  {orderAddress && !isValidSolanaAddress(orderAddress) && (
                    <p className="mt-1 text-xs text-red-400">
                      Enter a valid base58 Solana wallet address.
                    </p>
                  )}
                </div>
              )}

              {calculatedTotal > 0 && (
                <div className="rounded-xl border border-slate-800 bg-[#030712] p-4 text-xs flex justify-between items-center gap-2 shadow-inner">
                  <span className="text-slate-400 uppercase tracking-wider font-semibold">
                    Total Escrow Value:
                  </span>
                  <div className="text-right">
                    <strong className="font-mono text-lg font-bold tabular-nums text-amber-500">
                      {formatTokenAmount(calculatedTotal, tokenSymbol)}
                    </strong>
                    <p className="text-xs text-slate-400 tabular-nums">
                      {
                        formatTokenEquivalents(
                          calculatedTotal,
                          tokenSymbol,
                          prices
                        ).summary
                      }
                    </p>
                  </div>
                </div>
              )}

              <button
                type="submit"
                disabled={saving}
                className={`${primaryButtonClass} w-full py-4 text-base`}
              >
                {saving ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Link2 className="h-5 w-5" />
                )}
                Generate One-Time Buyer Link
              </button>
            </form>
          </>
        ) : (
          /* Profile Setup / Edit Form */
          <form onSubmit={saveProfile} className="space-y-4">
            <div>
              <label htmlFor="store-name" className={labelClass}>
                Store / Vendor Name *
              </label>
              <input
                id="store-name"
                value={storeName}
                onChange={(e) => setStoreName(e.target.value)}
                placeholder="e.g. Roobie Kicks"
                className={`${inputClass} min-w-0`}
              />
            </div>

            <PhoneInput
              id="seller-phone"
              label="WhatsApp Phone Number *"
              dialCode={dialCode}
              onDialCodeChange={setDialCode}
              value={sellerPhone}
              onChange={setSellerPhone}
            />

            <div>
              <label htmlFor="social-handle" className={labelClass}>
                Social Handle / Instagram{" "}
                <span className="font-normal text-slate-500">(optional)</span>
              </label>
              <input
                id="social-handle"
                value={socialHandle}
                onChange={(e) => setSocialHandle(e.target.value)}
                placeholder="@roobiekicks"
                className={`${inputClass} min-w-0`}
              />
            </div>

            <div>
              <label htmlFor="payout-address" className={labelClass}>
                Default Solana Payout Wallet *
              </label>
              <input
                id="payout-address"
                value={payoutAddress}
                onChange={(e) => setPayoutAddress(e.target.value)}
                placeholder="e.g. 7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU"
                className={`${inputClass} font-mono text-xs min-w-0`}
              />
              {payoutAddress && (
                <p
                  className={`mt-1.5 flex items-center gap-1.5 text-xs ${
                    isValidSolanaAddress(payoutAddress)
                      ? "text-emerald-400"
                      : "text-amber-400"
                  }`}
                >
                  {isValidSolanaAddress(payoutAddress) ? (
                    <Check className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <TriangleAlert className="h-3.5 w-3.5 shrink-0" />
                  )}
                  {isValidSolanaAddress(payoutAddress)
                    ? "Valid Solana wallet address."
                    : "Invalid Solana base58 public key."}
                </p>
              )}
            </div>

            <button
              type="submit"
              disabled={saving}
              className={`${primaryButtonClass} w-full py-4 text-base`}
            >
              {saving ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <ShieldCheck className="h-5 w-5" />
              )}
              Save Profile &amp; Continue
            </button>
          </form>
        )}

        {editing && (
          <button
            type="button"
            onClick={() => setEditing(false)}
            className={`${secondaryButtonClass} mt-3 w-full`}
          >
            Cancel editing
          </button>
        )}

        {/* Link Output Block */}
        {result && (
          <div className="mt-5 rounded-2xl border border-emerald-500/30 bg-emerald-500/10 p-5 shadow-sm">
            <p className="text-sm font-semibold text-emerald-300">
              Escrow Link Ready to Share
            </p>
            <p className="mt-2 break-all font-mono text-xs text-slate-200 select-all p-3 rounded-xl bg-[#030712] border border-slate-800">
              {result}
            </p>

            <div className="mt-4 flex flex-col gap-2.5 sm:flex-row">
              <button
                type="button"
                onClick={() => void copyValue(result, true)}
                className={`${primaryButtonClass} flex-1`}
              >
                {copiedBuyer ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <Copy className="h-4 w-4" />
                )}
                {copiedBuyer ? "Copied!" : "1-Click Copy Link"}
              </button>

              {whatsAppUrl && (
                <a
                  href={whatsAppUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={`${secondaryButtonClass} flex-1 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/10`}
                >
                  <ExternalLink className="h-4 w-4" />
                  Share to WhatsApp
                </a>
              )}
            </div>

            {sellerResult && (
              <button
                type="button"
                onClick={() => void copyValue(sellerResult, false)}
                className="mt-3.5 flex w-full items-center justify-center gap-1.5 text-xs font-medium text-amber-400 hover:underline"
              >
                {copiedSeller ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
                {copiedSeller
                  ? "Copied Seller Link!"
                  : "Copy Private Seller Dashboard Link"}
              </button>
            )}
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="mt-4 flex gap-2 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-xs text-red-300"
          >
            <TriangleAlert className="h-4 w-4 shrink-0" />
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
