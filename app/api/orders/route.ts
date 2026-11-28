import { randomBytes } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  getArbivoVaultAddress,
  getTokenDecimals,
  isValidSolanaAddress,
  type SolanaNetwork,
  type TokenSymbol,
} from "@/lib/solana";

export const runtime = "nodejs";

function hasValidTokenPrecision(value: number, tokenSymbol: TokenSymbol): boolean {
  const decimals = getTokenDecimals(tokenSymbol);
  const str = value.toFixed(decimals);
  return Number(str) === Number(value.toFixed(decimals)) && Number(value) >= 0;
}

interface CreateOrderBody {
  item_title?: string;
  amount?: number;
  delivery_fee?: number;
  delivery_notes?: string;
  seller_id?: string;
  seller_secret_token?: string;
  seller_name?: string;
  seller_phone?: string;
  vendor_address?: string;
  seller_wallet_address?: string;
  escrow_vault_address?: string;
  network?: string;
  token_symbol?: string;
}

export async function POST(request: NextRequest) {
  let body: CreateOrderBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." },
      { status: 400 }
    );
  }
  if (!body || typeof body !== "object") {
    return NextResponse.json(
      { success: false, error: "Invalid JSON body." },
      { status: 400 }
    );
  }

  const {
    item_title,
    amount,
    delivery_fee = 0,
    delivery_notes,
    seller_id,
    seller_secret_token,
    seller_name,
    seller_phone = "",
    vendor_address,
    seller_wallet_address,
    escrow_vault_address: requestedVaultAddress,
    network: requestedNetwork = "devnet",
    token_symbol: requestedToken = "USDC",
  } = body;

  if (requestedNetwork !== "devnet" && requestedNetwork !== "mainnet-beta") {
    return NextResponse.json(
      { success: false, error: "network must be 'devnet' or 'mainnet-beta'." },
      { status: 400 }
    );
  }
  const network: SolanaNetwork = requestedNetwork;

  if (requestedToken !== "USDC" && requestedToken !== "SOL") {
    return NextResponse.json(
      { success: false, error: "token_symbol must be 'USDC' or 'SOL'." },
      { status: 400 }
    );
  }
  const tokenSymbol: TokenSymbol = requestedToken;

  let escrowVaultAddress: string;
  try {
    if (
      typeof requestedVaultAddress === "string" &&
      requestedVaultAddress.trim()
    ) {
      escrowVaultAddress = requestedVaultAddress.trim();
      if (!isValidSolanaAddress(escrowVaultAddress)) {
        return NextResponse.json(
          {
            success: false,
            error: "escrow_vault_address must be a valid Solana public key.",
          },
          { status: 400 }
        );
      }
    } else {
      escrowVaultAddress = getArbivoVaultAddress();
    }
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
    typeof item_title !== "string" ||
    !item_title.trim() ||
    (seller_name !== undefined && typeof seller_name !== "string")
  ) {
    return NextResponse.json(
      { success: false, error: "Missing required order fields." },
      { status: 400 }
    );
  }

  if (
    typeof amount !== "number" ||
    !Number.isFinite(amount) ||
    amount <= 0 ||
    !hasValidTokenPrecision(amount, tokenSymbol)
  ) {
    return NextResponse.json(
      {
        success: false,
        error: `amount must be a positive ${tokenSymbol} amount.`,
      },
      { status: 400 }
    );
  }

  if (
    typeof delivery_fee !== "number" ||
    !Number.isFinite(delivery_fee) ||
    delivery_fee < 0 ||
    !hasValidTokenPrecision(delivery_fee, tokenSymbol)
  ) {
    return NextResponse.json(
      {
        success: false,
        error: `delivery_fee must be a non-negative ${tokenSymbol} amount.`,
      },
      { status: 400 }
    );
  }

  const requestedPayout = seller_wallet_address ?? vendor_address;
  if (
    typeof requestedPayout === "string" &&
    requestedPayout.trim() &&
    !isValidSolanaAddress(requestedPayout.trim())
  ) {
    return NextResponse.json(
      {
        success: false,
        error: "Seller payout wallet must be a valid base58 Solana address.",
      },
      { status: 400 }
    );
  }

  try {
    const admin = getSupabaseAdmin();
    if (
      typeof seller_secret_token !== "string" ||
      !/^[a-f0-9]{64}$/i.test(seller_secret_token)
    ) {
      return NextResponse.json(
        {
          success: false,
          error: "Save a seller profile before creating an order.",
        },
        { status: 400 }
      );
    }

    const { data: seller } = await admin
      .from("sellers")
      .select("id, store_name, payout_address")
      .eq("seller_secret_token", seller_secret_token)
      .maybeSingle();

    if (!seller || (seller_id && seller.id !== seller_id)) {
      return NextResponse.json(
        {
          success: false,
          error: "Seller profile not found. Sync your profile and try again.",
        },
        { status: 403 }
      );
    }

    const payoutAddress =
      typeof requestedPayout === "string" && requestedPayout.trim()
        ? requestedPayout.trim()
        : seller.payout_address;

    if (!isValidSolanaAddress(payoutAddress)) {
      return NextResponse.json(
        {
          success: false,
          error: "The seller payout wallet must be a valid Solana address.",
        },
        { status: 400 }
      );
    }

    const referencePubkey = Keypair.generate().publicKey.toBase58();

    const { data: order, error: insertError } = await admin
      .from("escrow_orders")
      .insert({
        item_title: item_title.trim(),
        amount,
        delivery_fee,
        seller_name: seller_name?.trim() || seller.store_name,
        seller_phone: seller_phone.trim(),
        delivery_notes: delivery_notes?.trim() || null,
        seller_id: seller.id,
        vendor_address: payoutAddress,
        seller_wallet_address: payoutAddress,
        escrow_vault_address: escrowVaultAddress,
        network,
        token_symbol: tokenSymbol,
        reference_pubkey: referencePubkey,
      })
      .select(
        "id, item_title, amount, delivery_fee, network, token_symbol, reference_pubkey, escrow_vault_address, seller_wallet_address, status, created_at"
      )
      .single();

    if (insertError || !order) {
      return NextResponse.json(
        {
          success: false,
          error: insertError?.message ?? "Failed to create order.",
        },
        { status: 500 }
      );
    }

    const sellerDashboardKey = randomBytes(32).toString("hex");
    const { error: secretError } = await admin
      .from("escrow_order_secrets")
      .insert({
        order_id: order.id,
        seller_secret_key: sellerDashboardKey,
      });

    if (secretError) {
      console.error("[orders] seller dashboard key creation failed:", secretError);
      return NextResponse.json(
        {
          success: false,
          error: "Order created, but the seller dashboard key could not be saved.",
        },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      id: order.id,
      sellerKey: sellerDashboardKey,
      sellerSecretKey: sellerDashboardKey,
      order,
    });
  } catch (error) {
    console.error("[orders] server error:", error);
    return NextResponse.json(
      {
        success: false,
        error: "Server is not configured to create orders yet.",
      },
      { status: 500 }
    );
  }
}
