import { createHmac } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  getArbivoVaultAddress,
  isValidSolanaSignature,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
} from "@/lib/solana";
import { verifySolanaEscrowDeposit } from "@/lib/solana-verifier";
import {
  disburseSolanaVaultPayout,
  isVaultPayoutConfigured,
} from "@/lib/solana-payout";
import { mergeOrderMetadata, type PayoutStatus } from "@/lib/storage";
import { extractBuyerKey, isValidUuid, safeEqual } from "@/lib/server-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function classifyPayoutErrorStatus(err: unknown): "failed" | "unknown" {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes("timeout") ||
    msg.includes("timed out") ||
    msg.includes("abort") ||
    msg.includes("confirm") ||
    msg.includes("blockheight") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("fetch failed") ||
    msg.includes("network") ||
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("429")
  ) {
    return "unknown";
  }
  return "failed";
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    if (!isValidUuid(id)) {
      return NextResponse.json(
        { success: false, error: "Order not found." },
        { status: 404 }
      );
    }
    const body = (await request.json().catch(() => null)) as {
      release_txid?: string;
      buyerKey?: string;
    } | null;

    const admin = getSupabaseAdmin();

    // Require the per-order buyer secret held by the party allowed to release.
    const { data: secretRow } = await admin
      .from("escrow_order_secrets")
      .select("buyer_secret_key")
      .eq("order_id", id)
      .maybeSingle();

    const presentedBuyerKey = extractBuyerKey(request, id, body?.buyerKey);
    if (
      !secretRow?.buyer_secret_key ||
      !presentedBuyerKey ||
      !safeEqual(presentedBuyerKey, secretRow.buyer_secret_key)
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Buyer authorization key is required to release escrow funds.",
        },
        { status: 403 }
      );
    }

    const { data: order, error } = await admin
      .from("escrow_orders")
      .select(
        "id, status, vendor_address, seller_wallet_address, escrow_vault_address, amount, delivery_fee, network, token_symbol, deposit_txid, fund_txid, release_txid, delivery_notes"
      )
      .eq("id", id)
      .maybeSingle();

    if (error) {
      console.error("[orders/release] order lookup failed:", error);
      return NextResponse.json(
        { success: false, error: error.message },
        { status: 500 }
      );
    }
    if (!order) {
      return NextResponse.json(
        { success: false, error: "Order not found." },
        { status: 404 }
      );
    }
    if (order.status === "DISPUTED") {
      return NextResponse.json(
        {
          success: false,
          error: "Order is currently disputed and payouts are frozen.",
        },
        { status: 409 }
      );
    }
    if (order.status === "FUNDS_RELEASED") {
      if (!order.release_txid) {
        return NextResponse.json(
          {
            success: false,
            error:
              "Order was already moved to FUNDS_RELEASED without a recorded payout transaction; automatic payout retry is disabled.",
          },
          { status: 409 }
        );
      }
      return NextResponse.json({
        success: true,
        status: "FUNDS_RELEASED",
        payoutTxid: order.release_txid,
        release_txid: order.release_txid,
        settlementStatus: "SETTLED" as PayoutStatus,
      });
    }
    if (order.status !== "DISPATCHED") {
      return NextResponse.json(
        { success: false, error: "Only dispatched orders can be released." },
        { status: 409 }
      );
    }

    // Verify confirmed on-chain deposit matches expected order amount before claiming/releasing.
    const depositSig = order.deposit_txid || order.fund_txid;
    if (!depositSig || !isValidSolanaSignature(depositSig)) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Cannot release funds: no confirmed on-chain deposit signature is recorded on this order.",
        },
        { status: 409 }
      );
    }

    let expectedVaultAddress: string;
    try {
      expectedVaultAddress = getArbivoVaultAddress();
    } catch (err) {
      return NextResponse.json(
        {
          success: false,
          error:
            err instanceof Error
              ? err.message
              : "Escrow vault address is not configured.",
        },
        { status: 500 }
      );
    }

    if (
      order.escrow_vault_address &&
      order.escrow_vault_address !== expectedVaultAddress
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Order escrow vault address does not match the configured Arbivo vault.",
        },
        { status: 409 }
      );
    }

    const expectedNetwork = normalizeSolanaNetwork(order.network);
    const expectedToken = normalizeTokenSymbol(order.token_symbol);
    const expectedTotal =
      Number(order.amount) + Number(order.delivery_fee || 0);

    const depositVerification = await verifySolanaEscrowDeposit({
      signature: depositSig,
      network: expectedNetwork,
      tokenSymbol: expectedToken,
      expectedVaultAddress,
      expectedAmount: expectedTotal,
      expectedReference: null,
    });

    const amountEpsilon = expectedToken === "SOL" ? 1e-6 : 1e-5;
    if (
      !depositVerification.verified ||
      depositVerification.actualAmount === undefined ||
      Math.abs(depositVerification.actualAmount - expectedTotal) > amountEpsilon
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            depositVerification.reason ||
            `Confirmed on-chain deposit (${depositVerification.actualAmount ?? 0} ${expectedToken}) does not match expected order total (${expectedTotal} ${expectedToken}).`,
        },
        { status: 409 }
      );
    }

    // Validate optional caller-provided release signature BEFORE claiming row.
    let explicitReleaseSig: string | null = null;
    if (
      body?.release_txid &&
      typeof body.release_txid === "string" &&
      body.release_txid.trim()
    ) {
      const cleanSig = body.release_txid.trim();
      if (!isValidSolanaSignature(cleanSig)) {
        return NextResponse.json(
          {
            success: false,
            error: "release_txid must be a valid Solana transaction signature.",
          },
          { status: 400 }
        );
      }
      explicitReleaseSig = cleanSig;
    }

    const webhookUrl = process.env.ARBIVO_PAYOUT_WEBHOOK_URL?.trim();
    const webhookSecret = process.env.ARBIVO_PAYOUT_WEBHOOK_SECRET?.trim();
    if (
      !explicitReleaseSig &&
      !isVaultPayoutConfigured() &&
      webhookUrl &&
      !webhookSecret
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            "Server misconfiguration: ARBIVO_PAYOUT_WEBHOOK_SECRET must be set when ARBIVO_PAYOUT_WEBHOOK_URL is configured.",
        },
        { status: 500 }
      );
    }

    // Atomically claim the DISPATCHED order BEFORE transferring vault funds so
    // concurrent release requests cannot execute a double payout.
    const releasedAt = new Date().toISOString();
    const claimedNotes = mergeOrderMetadata(order.delivery_notes, {
      payout_status: explicitReleaseSig ? "SETTLED" : "PROCESSING",
      ...(explicitReleaseSig ? { settled_at: releasedAt } : {}),
    });

    const { data: claimedOrder, error: claimError } = await admin
      .from("escrow_orders")
      .update({
        status: "FUNDS_RELEASED",
        release_txid: explicitReleaseSig,
        released_at: releasedAt,
        delivery_notes: claimedNotes,
      })
      .eq("id", id)
      .eq("status", "DISPATCHED")
      .select(
        "id, status, vendor_address, seller_wallet_address, amount, delivery_fee, network, token_symbol, release_txid, delivery_notes"
      )
      .maybeSingle();

    if (claimError) {
      console.error("[orders/release] atomic claim failed:", claimError);
      return NextResponse.json(
        { success: false, error: claimError.message },
        { status: 500 }
      );
    }
    if (!claimedOrder) {
      return NextResponse.json(
        {
          success: false,
          error: "Order was already claimed or modified by another request.",
        },
        { status: 409 }
      );
    }

    const network = normalizeSolanaNetwork(claimedOrder.network);
    const tokenSymbol = normalizeTokenSymbol(claimedOrder.token_symbol);
    const sellerWalletAddress =
      claimedOrder.seller_wallet_address || claimedOrder.vendor_address;
    const totalAmount =
      Number(claimedOrder.amount) + Number(claimedOrder.delivery_fee || 0);

    const { data: latestAttempt } = await admin
      .from("payout_attempts")
      .select("attempt_number")
      .eq("order_id", id)
      .order("attempt_number", { ascending: false })
      .limit(1)
      .maybeSingle();
    const nextAttemptNumber = (latestAttempt?.attempt_number ?? 0) + 1;

    let payoutTxid: string | null = explicitReleaseSig;
    let activeAttemptId: string | null = null;

    if (explicitReleaseSig) {
      await admin.from("payout_attempts").insert({
        order_id: id,
        attempt_number: nextAttemptNumber,
        status: "succeeded",
        txid: explicitReleaseSig,
        acted_by: "buyer:release",
      });
    } else if (isVaultPayoutConfigured() || (webhookUrl && webhookSecret)) {
      const { data: startedAttempt, error: attemptInsertError } = await admin
        .from("payout_attempts")
        .insert({
          order_id: id,
          attempt_number: nextAttemptNumber,
          status: "started",
          acted_by: "buyer:release",
        })
        .select("id")
        .single();

      if (attemptInsertError || !startedAttempt) {
        const isConflict = attemptInsertError?.code === "23505";
        return NextResponse.json(
          {
            success: false,
            error: isConflict
              ? "A payout attempt is already in progress for this order."
              : attemptInsertError?.message ||
                "Failed to record payout attempt lock.",
          },
          { status: isConflict ? 409 : 500 }
        );
      }
      activeAttemptId = startedAttempt.id;
    }

    if (!payoutTxid && isVaultPayoutConfigured()) {
      try {
        const result = await disburseSolanaVaultPayout({
          network,
          tokenSymbol,
          sellerWalletAddress,
          amount: totalAmount,
        });
        payoutTxid = result.signature;
      } catch (err) {
        const reason =
          err instanceof Error
            ? err.message
            : "Automated Solana vault payout failed.";
        const attemptStatus = classifyPayoutErrorStatus(err);
        console.error("[orders/release] vault disbursement failed:", err);
        if (activeAttemptId) {
          await admin
            .from("payout_attempts")
            .update({
              status: attemptStatus,
              error_message: reason,
              updated_at: new Date().toISOString(),
            })
            .eq("id", activeAttemptId);
        }
        await admin
          .from("escrow_orders")
          .update({
            delivery_notes: mergeOrderMetadata(claimedOrder.delivery_notes, {
              payout_status: "FAILED",
              payout_error: reason,
            }),
          })
          .eq("id", id);
        return NextResponse.json(
          {
            success: false,
            error: `Vault payout failed on ${network === "devnet" ? "Solana Devnet" : "Solana Mainnet"
              }: ${reason}`,
          },
          { status: 502 }
        );
      }
    } else if (!payoutTxid && webhookUrl && webhookSecret) {
      const payloadJson = JSON.stringify({
        orderId: id,
        network,
        tokenSymbol,
        sellerWalletAddress,
        amount: totalAmount,
      });
      const signatureHex = createHmac("sha256", webhookSecret)
        .update(payloadJson, "utf8")
        .digest("hex");
      try {
        const payoutRes = await fetch(webhookUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-arbivo-webhook-signature": signatureHex,
          },
          body: payloadJson,
          signal: AbortSignal.timeout(8000),
        });
        const payoutJson = (await payoutRes.json().catch(() => null)) as {
          signature?: string;
          txid?: string;
          error?: string;
        } | null;
        if (!payoutRes.ok) {
          const reason =
            payoutJson?.error ||
            `Settlement webhook rejected payout with status ${payoutRes.status}.`;
          if (activeAttemptId) {
            await admin
              .from("payout_attempts")
              .update({
                status: payoutRes.status >= 500 ? "unknown" : "failed",
                error_message: reason,
                updated_at: new Date().toISOString(),
              })
              .eq("id", activeAttemptId);
          }
          await admin
            .from("escrow_orders")
            .update({
              delivery_notes: mergeOrderMetadata(claimedOrder.delivery_notes, {
                payout_status: "FAILED",
                payout_error: reason,
              }),
            })
            .eq("id", id);
          return NextResponse.json(
            {
              success: false,
              error: reason,
            },
            { status: 502 }
          );
        }
        payoutTxid = payoutJson?.signature ?? payoutJson?.txid ?? null;
        if (!payoutTxid && activeAttemptId) {
          await admin
            .from("payout_attempts")
            .update({
              status: "unknown",
              error_message:
                "Settlement webhook succeeded without returning a payout signature.",
              updated_at: new Date().toISOString(),
            })
            .eq("id", activeAttemptId);
        }
      } catch (err) {
        const reason =
          err instanceof Error ? err.message : "Settlement webhook timed out.";
        if (activeAttemptId) {
          await admin
            .from("payout_attempts")
            .update({
              status: "unknown",
              error_message: reason,
              updated_at: new Date().toISOString(),
            })
            .eq("id", activeAttemptId);
        }
        await admin
          .from("escrow_orders")
          .update({
            delivery_notes: mergeOrderMetadata(claimedOrder.delivery_notes, {
              payout_status: "FAILED",
              payout_error: reason,
            }),
          })
          .eq("id", id);
        return NextResponse.json({ success: false, error: reason }, { status: 502 });
      }
    }

    const settlementStatus: PayoutStatus = payoutTxid
      ? "SETTLED"
      : "PROCESSING";

    if (payoutTxid && !explicitReleaseSig) {
      const updatedNotes = mergeOrderMetadata(claimedOrder.delivery_notes, {
        payout_status: "SETTLED",
        settled_at: new Date().toISOString(),
      });
      const { error: sigUpdateError } = await admin
        .from("escrow_orders")
        .update({
          release_txid: payoutTxid,
          delivery_notes: updatedNotes,
        })
        .eq("id", id)
        .eq("status", "FUNDS_RELEASED")
        .is("release_txid", null);

      if (sigUpdateError) {
        console.error(
          "[orders/release] failed to persist payout signature:",
          sigUpdateError
        );
        if (activeAttemptId) {
          await admin
            .from("payout_attempts")
            .update({
              status: "unknown",
              txid: payoutTxid,
              error_message: sigUpdateError.message,
              updated_at: new Date().toISOString(),
            })
            .eq("id", activeAttemptId);
        }
        return NextResponse.json(
          {
            success: false,
            error:
              "Payout executed on-chain, but failed to persist release_txid.",
          },
          { status: 500 }
        );
      }

      if (activeAttemptId) {
        await admin
          .from("payout_attempts")
          .update({
            status: "succeeded",
            txid: payoutTxid,
            updated_at: new Date().toISOString(),
          })
          .eq("id", activeAttemptId);
      }
    }

    return NextResponse.json({
      success: true,
      status: "FUNDS_RELEASED",
      payoutTxid: payoutTxid ?? undefined,
      release_txid: payoutTxid ?? undefined,
      settlementStatus,
    });
  } catch (error) {
    console.error("[orders/release] unexpected error:", error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : String(error),
      },
      { status: 500 }
    );
  }
}
