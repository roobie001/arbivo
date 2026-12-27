import {
  Connection,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { NextRequest, NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/supabase-admin";
import {
  getArbivoVaultAddress,
  getSolanaRpcUrl,
  getUsdcMint,
  isValidSolanaAddress,
  normalizeSolanaNetwork,
  normalizeTokenSymbol,
  USDC_DECIMALS,
} from "@/lib/solana";
import { enforceOrderRateLimits } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ORDER_PAYMENT_TTL_MS = 24 * 60 * 60 * 1000;

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept",
  "Cache-Control": "no-store, max-age=0",
};

interface RouteContext {
  params: Promise<{ id: string }>;
}

interface OrderPaySnapshot {
  id: string;
  status: string;
  amount: number;
  delivery_fee: number | null;
  network: string | null;
  token_symbol: string | null;
  reference_pubkey: string | null;
  created_at: string | null;
}

function jsonWithCors(
  payload: unknown,
  init?: { status?: number; headers?: HeadersInit }
): NextResponse {
  const mergedHeaders = new Headers(CORS_HEADERS);
  if (init?.headers) {
    const extra = new Headers(init.headers);
    extra.forEach((value, key) => mergedHeaders.set(key, value));
  }
  return NextResponse.json(payload, {
    status: init?.status ?? 200,
    headers: mergedHeaders,
  });
}

function withCorsRateLimit(limitRes: NextResponse | null): NextResponse | null {
  if (!limitRes) return null;
  const headers = new Headers(limitRes.headers);
  Object.entries(CORS_HEADERS).forEach(([k, v]) => headers.set(k, v));
  return new NextResponse(limitRes.body, {
    status: limitRes.status,
    headers,
  });
}

function resolvePublicOrigin(request: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "");
  if (configured && configured.startsWith("https://")) {
    return configured;
  }
  return request.nextUrl.origin.replace(/\/+$/, "");
}

async function loadEligiblePendingOrder(
  orderId: string
): Promise<{ order?: OrderPaySnapshot; errorResponse?: NextResponse }> {
  const isUuid =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      orderId
    );
  if (!isUuid) {
    return {
      errorResponse: jsonWithCors({ error: "Invalid order ID." }, { status: 400 }),
    };
  }

  let admin;
  try {
    admin = getSupabaseAdmin();
  } catch (err) {
    return {
      errorResponse: jsonWithCors(
        {
          error:
            err instanceof Error
              ? err.message
              : "Server database configuration is missing.",
        },
        { status: 500 }
      ),
    };
  }

  const { data: order, error } = await admin
    .from("escrow_orders")
    .select(
      "id, status, amount, delivery_fee, network, token_symbol, reference_pubkey, created_at"
    )
    .eq("id", orderId)
    .maybeSingle();

  if (error) {
    return {
      errorResponse: jsonWithCors(
        { error: "Failed to load escrow order." },
        { status: 500 }
      ),
    };
  }

  if (!order) {
    return {
      errorResponse: jsonWithCors({ error: "Order not found." }, { status: 404 }),
    };
  }

  if (order.status !== "PENDING_PAYMENT") {
    return {
      errorResponse: jsonWithCors(
        { error: `Order is ${order.status} and is not accepting deposits.` },
        { status: 409 }
      ),
    };
  }

  const createdMs = order.created_at
    ? new Date(order.created_at).getTime()
    : 0;
  if (!createdMs || Date.now() - createdMs > ORDER_PAYMENT_TTL_MS) {
    return {
      errorResponse: jsonWithCors(
        { error: "This escrow payment request has expired." },
        { status: 410 }
      ),
    };
  }

  if (
    !order.reference_pubkey ||
    !isValidSolanaAddress(order.reference_pubkey.trim())
  ) {
    return {
      errorResponse: jsonWithCors(
        { error: "Order is missing a valid Solana Pay reference key." },
        { status: 409 }
      ),
    };
  }

  return { order: order as OrderPaySnapshot };
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: CORS_HEADERS,
  });
}

export async function GET(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  const limited = withCorsRateLimit(
    enforceOrderRateLimits({
      request,
      routeName: "solana-pay",
      orderId: id || "missing",
      perIpLimit: 60,
      perOrderLimit: 30,
      windowMs: 60_000,
    })
  );
  if (limited) return limited;

  const { errorResponse } = await loadEligiblePendingOrder(id);
  if (errorResponse) return errorResponse;

  const origin = resolvePublicOrigin(request);
  return jsonWithCors({
    label: "Arbivo",
    icon: `${origin}/arbivo-icon.svg`,
  });
}

export async function POST(request: NextRequest, { params }: RouteContext) {
  const { id } = await params;
  const limited = withCorsRateLimit(
    enforceOrderRateLimits({
      request,
      routeName: "solana-pay",
      orderId: id || "missing",
      perIpLimit: 30,
      perOrderLimit: 20,
      windowMs: 60_000,
    })
  );
  if (limited) return limited;

  const body = (await request.json().catch(() => null)) as {
    account?: unknown;
  } | null;
  const account = typeof body?.account === "string" ? body.account.trim() : "";

  if (!account || !isValidSolanaAddress(account)) {
    return jsonWithCors(
      { error: "Request body must provide a valid Solana account public key." },
      { status: 400 }
    );
  }

  const { order, errorResponse } = await loadEligiblePendingOrder(id);
  if (errorResponse || !order) {
    return (
      errorResponse ??
      jsonWithCors({ error: "Order unavailable." }, { status: 404 })
    );
  }

  let vaultAddress: string;
  try {
    vaultAddress = getArbivoVaultAddress();
  } catch (err) {
    return jsonWithCors(
      {
        error:
          err instanceof Error
            ? err.message
            : "Arbivo vault address is not configured.",
      },
      { status: 500 }
    );
  }

  const network = normalizeSolanaNetwork(order.network);
  const tokenSymbol = normalizeTokenSymbol(order.token_symbol);
  const totalAmount = Number(order.amount) + Number(order.delivery_fee || 0);

  if (!Number.isFinite(totalAmount) || totalAmount <= 0) {
    return jsonWithCors(
      { error: "Order escrow amount is invalid." },
      { status: 400 }
    );
  }

  try {
    const buyerPubkey = new PublicKey(account);
    const vaultPubkey = new PublicKey(vaultAddress);
    const referencePubkey = new PublicKey(order.reference_pubkey!.trim());
    const connection = new Connection(getSolanaRpcUrl(network), {
      commitment: "confirmed",
      disableRetryOnRateLimit: true,
    });

    const tx = new Transaction();
    let transferIx: TransactionInstruction;

    if (tokenSymbol === "SOL") {
      const lamports = Math.round(totalAmount * LAMPORTS_PER_SOL);
      if (lamports <= 0) {
        return jsonWithCors(
          { error: "SOL payment amount is too small." },
          { status: 400 }
        );
      }
      transferIx = SystemProgram.transfer({
        fromPubkey: buyerPubkey,
        toPubkey: vaultPubkey,
        lamports,
      });
    } else {
      const mintPubkey = new PublicKey(getUsdcMint(network));
      const buyerAta = getAssociatedTokenAddressSync(mintPubkey, buyerPubkey);
      const vaultAta = getAssociatedTokenAddressSync(
        mintPubkey,
        vaultPubkey,
        true
      );
      const rawAmount = BigInt(Math.round(totalAmount * 10 ** USDC_DECIMALS));
      if (rawAmount <= BigInt(0)) {
        return jsonWithCors(
          { error: "USDC payment amount is too small." },
          { status: 400 }
        );
      }

      const [buyerAtaInfo, vaultAtaInfo] = await Promise.all([
        connection.getAccountInfo(buyerAta, "confirmed"),
        connection.getAccountInfo(vaultAta, "confirmed"),
      ]);

      if (!buyerAtaInfo) {
        return jsonWithCors(
          {
            error: `Sender wallet does not have a USDC token account on ${
              network === "devnet" ? "Solana Devnet" : "Solana Mainnet"
            }.`,
          },
          { status: 400 }
        );
      }

      if (!vaultAtaInfo) {
        tx.add(
          createAssociatedTokenAccountIdempotentInstruction(
            buyerPubkey,
            vaultAta,
            vaultPubkey,
            mintPubkey
          )
        );
      }

      transferIx = createTransferCheckedInstruction(
        buyerAta,
        mintPubkey,
        vaultAta,
        buyerPubkey,
        rawAmount,
        USDC_DECIMALS
      );
    }

    // Attach order.reference_pubkey as a read-only non-signer key on the transfer instruction
    transferIx.keys.push({
      pubkey: referencePubkey,
      isSigner: false,
      isWritable: false,
    });
    tx.add(transferIx);

    const { blockhash } = await connection.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash;
    tx.feePayer = buyerPubkey;

    const serializedTx = tx
      .serialize({ requireAllSignatures: false, verifySignatures: false })
      .toString("base64");

    return jsonWithCors({
      transaction: serializedTx,
      message: `Arbivo Escrow #${order.id.slice(0, 8)}`,
    });
  } catch (err) {
    console.error("[solana-pay] transaction build failed:", err);
    return jsonWithCors(
      {
        error:
          err instanceof Error
            ? `Failed to build Solana Pay transaction: ${err.message}`
            : "Failed to build Solana Pay transaction.",
      },
      { status: 502 }
    );
  }
}
