# Arbivo Security Fixes Changelog & Deployment Guide

Branch: `security-fixes`  
Base commit on `main`: `f289952`

> **Protected Files Unchanged:** `lib/solana.ts`, `lib/solana-payout.ts`, `lib/solana-verifier.ts`, `.env`, `.env.local`, and `.env.example` were not modified.

---

## 1. Summary of Security Fixes (Commits in Order)

### Fix 1 — Server-Enforced Escrow Vault Address (`1c2194d`)
- **What changed:** `POST /api/orders` now ignores any client-supplied `escrow_vault_address` and always resolves the server-configured `getArbivoVaultAddress()` (`NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS`). Updated `CreateEscrowModal` to stop sending `escrow_vault_address` in the request payload.
- **Files changed:**
  - `app/api/orders/route.ts`
  - `components/create-escrow-modal.tsx`

### Fix 2 — Buyer Per-Order Release Secret & Atomic Release Claim (`53f72f0`)
- **What changed:**
  - Added `buyer_secret_key` to `escrow_order_secrets`. `PATCH`/`POST /api/orders/[id]/buyer` mints `buyer_secret_key` **once** only while the order is `PENDING_PAYMENT` and unclaimed, stores it via an `HttpOnly; SameSite=Lax; Path=/` cookie, and returns `buyerKey` once to the buyer checkout client (`#buyerKey=` redirect to `/order/[id]`).
  - `POST /api/orders/[id]/release` now requires the per-order `buyer_secret_key` (`timingSafeEqual`), rejects `FUNDS_RELEASED` when `release_txid` is `null` with `HTTP 409` (no automatic payout retry), and atomically claims the row with `UPDATE escrow_orders SET status = 'FUNDS_RELEASED' ... WHERE id = $1 AND status = 'DISPATCHED' RETURNING ...` **before** calling `disburseSolanaVaultPayout()` or the settlement webhook.
  - Added a prominent **Save Your Private Buyer Tracker Link** card on `/order/[id]` (Buyer Mode) instructing the buyer to bookmark/copy their `#buyerKey=` link, and removed automatic `/release` retry from `SellerSettlementCard` usage.
- **Files changed:**
  - `lib/server-auth.ts`
  - `lib/storage.ts`
  - `supabase/schema.sql`
  - `supabase/migrations/20261226_01_buyer_secret_key.sql`
  - `app/api/orders/[id]/buyer/route.ts`
  - `app/api/orders/[id]/release/route.ts`
  - `app/pay/[id]/pay-client.tsx`
  - `app/order/[id]/page.tsx`
  - `components/RecentDeals.tsx`

### Fix 3 — On-Chain Deposit Verification Before Payout (`041cdd7`)
- **What changed:** Before claiming a `DISPATCHED` order or sending vault funds, `POST /api/orders/[id]/release` requires a recorded valid `deposit_txid` (or `fund_txid`), checks `order.escrow_vault_address === getArbivoVaultAddress()`, and runs `verifySolanaEscrowDeposit()` on-chain to verify the confirmed deposit matches `Number(order.amount) + Number(order.delivery_fee || 0)` within atomic rounding epsilon (`1e-6` SOL / `1e-5` USDC).
- **Files changed:**
  - `app/api/orders/[id]/release/route.ts`

### Fix 4 — Drop Anon/Public RLS Policies & Move All Browser Queries to API Routes (`8041b75`)
- **What changed:**
  - Replaced all direct browser `supabase.from(...)` and Realtime `supabase.channel(...)` usages across `SellerDashboard`, `RecentDeals`, `OrderPage`, `PayClient`, and `SolanaCheckoutModal` with authenticated Next.js API routes (`POST /api/seller/orders`, `GET /api/orders/[id]/status`, `GET /api/orders/[id]/verify-payment`) using `getSupabaseAdmin()` (`SUPABASE_SERVICE_ROLE_KEY`).
  - Removed the `supabase` anon fallback in `app/pay/[id]/page.tsx`.
  - Updated `RecentDeals` cross-device sync to restore seller orders via a Seller Sync Link (`#sellerToken=`) or 64-character Seller Token instead of unauthenticated phone/wallet searches.
  - Added migration dropping all anon `UPDATE` and public `SELECT` RLS policies on `sellers`, `escrow_orders`, and `escrow_dispute_messages` and revoking `anon`/`authenticated` table privileges.
- **Files changed:**
  - `app/api/seller/orders/route.ts`
  - `app/api/orders/[id]/status/route.ts`
  - `app/order/[id]/page.tsx`
  - `app/pay/[id]/page.tsx`
  - `app/pay/[id]/pay-client.tsx`
  - `components/RecentDeals.tsx`
  - `components/SellerDashboard.tsx`
  - `components/solana-checkout-modal.tsx`
  - `supabase/schema.sql`
  - `supabase/migrations/20261226_02_lock_rls_policies.sql`

### Fix 5 — SHA-256 Seller Token Hashing (`7acb672`)
- **What changed:**
  - `sellers` now stores `seller_token_hash` (`SHA-256` hex digest) instead of plaintext `seller_secret_token`.
  - Added migration `20261226_03_seller_token_hash.sql` to backfill `seller_token_hash` from existing `seller_secret_token` rows and make `seller_secret_token` nullable for new inserts, plus a planned later migration `20261227_drop_seller_secret_token.sql` to drop `seller_secret_token`.
  - `POST /api/seller` returns the raw `seller_secret_token` **once** on seller creation and never returns it from `GET /api/seller`, profile updates, or DB selects.
- **Files changed:**
  - `app/api/seller/route.ts`
  - `app/api/seller/orders/route.ts`
  - `app/api/orders/route.ts`
  - `app/api/orders/[id]/verify-seller/route.ts`
  - `components/create-escrow-modal.tsx`
  - `lib/supabase.ts`
  - `supabase/schema.sql`
  - `supabase/migrations/20261226_03_seller_token_hash.sql`
  - `supabase/migrations/20261227_drop_seller_secret_token.sql`

### Fix 6 — Gate `/status` (POST), `/buyer`, `/meta`, `/verify-payment` & Strip Unauthenticated PII/TXIDs (`e3ee18f`)
- **What changed:**
  - Required per-order secret (`buyer_secret_key` or `seller_secret_key`) on `POST /api/orders/[id]/status` (for both `DISPATCHED` and `DISPUTED`), `POST /api/orders/[id]/meta` (enforcing seller-only settlement/dispatch fields and buyer-only address updates), and `GET`/`POST /api/orders/[id]/verify-payment` (`buyer_secret_key`).
  - Stripped `txid`s, verified amounts/fees, `reference_pubkey`, `delivery_notes`, and personal data (`buyer_*`, `seller_phone`) from unauthenticated `GET /api/orders/[id]/status` responses and stripped txids/PII from unauthenticated `/pay/[id]` RSC props while preserving the checkout fields (`item_title`, `amount`, `delivery_fee`, `seller_name`, `escrow_vault_address`, `network`, `token_symbol`, `reference_pubkey`, `status`) needed by `/pay/[id]`.
  - Updated `/order/[id]` to show a clean public status view when unauthenticated without exposing financial totals, PIN, or actions.
- **Files changed:**
  - `app/api/orders/[id]/status/route.ts`
  - `app/api/orders/[id]/meta/route.ts`
  - `app/api/orders/[id]/verify-payment/route.ts`
  - `app/pay/[id]/page.tsx`
  - `app/pay/[id]/pay-client.tsx`
  - `app/order/[id]/page.tsx`
  - `components/solana-checkout-modal.tsx`
  - `components/DisputeDrawer.tsx`
  - `components/SellerSettlementCard.tsx`
  - `components/SellerDashboard.tsx`

### Fix 7 — Strictly Reference-Based `verify-payment`, Solana Pay Transaction Requests (`solana-pay`), & Hardened Manual Verification
- **What changed:**
  - Added `GET`, `POST`, and `OPTIONS /api/orders/[id]/solana-pay` implementing the Solana Pay Transaction Request specification (`solana:<encoded-url>`).
    - `GET` returns `{ label: "Arbivo", icon }` for `PENDING_PAYMENT` non-expired orders (24h window).
    - `POST` accepts `{ account }` only, validates Solana address, ignores any client amount/destination/vault, builds an unsigned SOL or SPL USDC `Transaction` to `getArbivoVaultAddress()` for exact `amount + delivery_fee`, and appends `order.reference_pubkey` as a read-only non-signer account key on the transfer instruction.
    - Rate limited per IP and per order (`enforceOrderRateLimits`).
  - Updated `SolanaCheckoutModal` QR code and **"Open in Solana Wallet"** button to encode `solana:<encoded-https-tx-request-url>` (alongside the connected-wallet Tab 1 button and Manual Transfer Tab 2 fallback).
  - Kept `GET /api/orders/[id]/verify-payment` **strictly reference-based** (zero shared-vault fallback scan).
  - Hardened manual `POST /api/orders/[id]/verify-payment`: enforces configured vault destination match, exact transferred amount match (`1e-6` SOL / `1e-5` USDC epsilon), `blockTime` recency (`>= order.created_at - 120s`), and transaction signer match against `buyer_wallet` (if proven via `signMessage` on `POST /api/orders/[id]/buyer-wallet`), while retaining the `deposit_txid` / `fund_txid` replay guard.
- **Files changed:**
  - `public/arbivo-icon.svg`
  - `app/api/orders/[id]/solana-pay/route.ts`
  - `app/api/orders/[id]/verify-payment/route.ts`
  - `app/api/orders/[id]/buyer-wallet/route.ts`
  - `app/api/orders/[id]/status/route.ts`
  - `app/pay/[id]/page.tsx`
  - `app/pay/[id]/pay-client.tsx`
  - `components/solana-checkout-modal.tsx`
  - `lib/wallet-proof.ts`
  - `lib/browser-wallet.ts`
  - `lib/server-auth.ts`
  - `lib/supabase.ts`
  - `supabase/schema.sql`
  - `supabase/migrations/20261226_04_buyer_wallet.sql`

### Fix 8 — Delete Unused Legacy Routes (`2108250`)
- **What changed:** Confirmed zero callers for `/api/escrow/status` across `app/`, `components/`, and `lib/` and deleted `app/api/escrow/status/route.ts`.
- **Files changed:**
  - `app/api/escrow/status/route.ts` (deleted)

### Fix 9 — Remove Secret Fallbacks & Standardize `timingSafeEqual` (`888fef5`)
- **What changed:**
  - Removed `seller_secret_token` reuse (`?token=`) from `GET /api/orders/[id]/verify-seller`; `/verify-seller` now verifies only the per-order `seller_secret_key` via `POST` / header with `safeEqual` (`timingSafeEqual`).
  - Removed cross-role `Authorization: Bearer` fallbacks in `lib/server-auth.ts`, `/api/seller`, and `/api/seller/orders`.
  - Enforced `ARBIVO_PAYOUT_WEBHOOK_SECRET` presence (failing with HTTP 500 if `ARBIVO_PAYOUT_WEBHOOK_URL` is configured without it) and HMAC-SHA256 request signing (`x-arbivo-webhook-signature`).
- **Files changed:**
  - `lib/server-auth.ts`
  - `app/api/orders/[id]/verify-seller/route.ts`
  - `app/api/seller/route.ts`
  - `app/api/seller/orders/route.ts`
  - `app/api/orders/[id]/release/route.ts`
  - `app/order/[id]/page.tsx`

### Fix 10 — Move Secrets from Query Strings to URL Fragments (`3fe59eb`)
- **What changed:**
  - Moved generated seller order links to `/order/${id}#key=...`, buyer tracker links to `/order/${id}#buyerKey=...`, and seller cross-device sync links to `/#sellerToken=...`.
  - Preserved client-side transitional parsing of legacy `?key=`, `?buyerKey=`, and `?sellerToken=` query params (immediately replacing URL state to `#...` / `/` via `window.history.replaceState`).
  - Removed secret query params from `/dashboard` links and API `GET` routes.
- **Files changed:**
  - `app/page.tsx`
  - `app/dashboard/page.tsx`
  - `app/order/[id]/page.tsx`
  - `components/create-escrow-modal.tsx`
  - `components/SellerDashboard.tsx`
  - `app/api/seller/route.ts`
  - `app/api/orders/[id]/verify-seller/route.ts`

### Fix 11 — Per-IP & Per-Order Rate Limiting (`7a32686`)
- **What changed:** Added `lib/rate-limit.ts` and applied per-IP and per-order sliding/fixed-window rate limits (`HTTP 429` with `Retry-After`) to `GET` & `POST` `/api/orders/[id]/verify-payment` and `GET` & `POST` `/api/orders/[id]/status`. Ignores client-supplied `X-Forwarded-For` and uses only platform-verified headers (`x-vercel-forwarded-for` when `VERCEL=1`, `cf-connecting-ip` when `TRUST_CLOUDFLARE_IP=1`, or socket IP when available).
- **Files changed:**
  - `lib/rate-limit.ts`
  - `app/api/orders/[id]/verify-payment/route.ts`
  - `app/api/orders/[id]/status/route.ts`

---

## 2. SQL Migrations (Run in Exact Order)

Run these against your Supabase PostgreSQL database in the following sequence:

1. `supabase/migrations/20261226_01_buyer_secret_key.sql` — adds `buyer_secret_key` + unique index on `escrow_order_secrets` (safe to run **before** deploying the app).
2. `supabase/migrations/20261226_03_seller_token_hash.sql` — adds `seller_token_hash`, backfills SHA-256 hashes from existing `seller_secret_token` rows, and makes `seller_secret_token` nullable (run **before** deploying the app so existing sellers keep working immediately).
3. `supabase/migrations/20261226_04_buyer_wallet.sql` — adds `buyer_wallet` + index on `escrow_orders` (safe to run **before** deploying the app).
4. `supabase/migrations/20261226_02_lock_rls_policies.sql` — drops all anon `UPDATE` and public `SELECT` policies and revokes `anon`/`authenticated` table grants (run **after or concurrently with** deploying the updated API/frontend routes so old browser builds don't lose table reads prematurely).
5. **Planned later migration (Phase 2 cleanup):** `supabase/migrations/20261227_drop_seller_secret_token.sql` — run **only after** deploying the updated code and verifying all `sellers` rows have a populated `seller_token_hash`. Permanently drops plaintext `sellers.seller_secret_token`.

*(For brand-new databases, `supabase/schema.sql` already includes all tables, indexes, and locked-down RLS policies.)*

---

## 3. Environment Variables

No existing `.env*` files were altered. Review these variables for production deployment:

- **Already used (must be set on server / Vercel):**
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY` (or `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`)
  - `SUPABASE_SERVICE_ROLE_KEY` (server-only — never prefix with `NEXT_PUBLIC_`)
  - `NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS` (valid base58 Solana public key)
  - `NEXT_PUBLIC_SOLANA_DEVNET_RPC` (optional override; defaults to `https://api.devnet.solana.com`)
  - `NEXT_PUBLIC_SOLANA_MAINNET_RPC` (optional override; defaults to `https://api.mainnet-beta.solana.com`)
  - `ARBIVO_VAULT_SECRET_KEY` (optional server-only base58/JSON keypair for automated vault payout)
  - `ARBIVO_PAYOUT_WEBHOOK_URL` (optional server-only fallback settlement webhook URL)
- **New environment variables introduced:**
  - `ARBIVO_PAYOUT_WEBHOOK_SECRET` — **required (server-only)** if `ARBIVO_PAYOUT_WEBHOOK_URL` is configured; used to compute HMAC-SHA256 (`x-arbivo-webhook-signature`).
  - `TRUST_CLOUDFLARE_IP=1` — **optional**; set only if traffic is strictly routed through Cloudflare so `lib/rate-limit.ts` reads `cf-connecting-ip`. (`VERCEL=1` is automatically set on Vercel for `x-vercel-forwarded-for`.)

---

## 4. Recommended Deploy Order

1. **Apply additive DB migrations in Supabase:**
   - Run `supabase/migrations/20261226_01_buyer_secret_key.sql`
   - Run `supabase/migrations/20261226_03_seller_token_hash.sql`
2. **Verify new server environment variables:**
   - Ensure `SUPABASE_SERVICE_ROLE_KEY` and `NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS` are configured.
   - If using `ARBIVO_PAYOUT_WEBHOOK_URL`, set `ARBIVO_PAYOUT_WEBHOOK_SECRET`.
3. **Deploy Next.js application (`security-fixes` branch build).**
4. **Lock down RLS policies in Supabase:**
   - Run `supabase/migrations/20261226_02_lock_rls_policies.sql`.
5. **Verify live testnet smoke flow** (see Section 5 below).
6. **Clean up plaintext column later:**
   - Confirm `SELECT count(*) FROM sellers WHERE seller_token_hash IS NULL;` returns `0`, then run `supabase/migrations/20261227_drop_seller_secret_token.sql`.

---

## 5. Manual Testnet Verification Steps (Solana Devnet)

1. **Create Seller Profile & Escrow Order:**
   - Open `/` on Solana **Devnet**, click **Create Escrow Link**, save a seller store name + valid Devnet Solana payout wallet. Confirm `localStorage` receives `arbivo:seller-token` and the seller sync link uses `/#sellerToken=...`.
   - Create an order (e.g., `0.01 SOL` or `1 USDC`).
   - Verify you receive a buyer checkout URL `/pay/<id>` and a seller URL `/order/<id>#key=...` (with `#key=` fragment, not `?key=`).
   - Open **Seller Dashboard** and verify the newly created `PENDING_PAYMENT` order appears in the ledger.
2. **Submit Buyer Checkout & Claim `buyer_secret_key`:**
   - Open `/pay/<id>` in a fresh browser/incognito window (acting as buyer). Verify no personal details or txids appear in network/SSR payload.
   - Enter Buyer Name and E.164 Phone (+ optional address) and submit.
   - Verify in Network tab that `PATCH /api/orders/<id>/buyer` succeeds (`200`), returns `buyerKey`, and sets the `HttpOnly` `arbivo_buyer_<id>` cookie.
   - *(Negative test)* Open `/pay/<id>` in a *second* incognito browser without the cookie and try submitting the buyer form again — confirm it is rejected with `403`.
3. **Pay & Confirm On-Chain Deposit:**
   - Option A (Solana Pay QR / Wallet including `reference`): Scan the Solana Pay QR in Phantom/Solflare on Devnet and approve. Confirm `GET /api/orders/<id>/verify-payment` detects the tx via `reference_pubkey`, transitions to `HELD_IN_ESCROW`, and redirects to `/order/<id>#buyerKey=...`.
   - Option B (Manual Transfer): Send the **exact** order amount on Devnet to `NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS`, switch to Tab 2 (**Manual Transfer**), paste the confirmed signature, and click verify. Confirm it transitions to `HELD_IN_ESCROW` and redirects to `/order/<id>#buyerKey=...`.
   - On `/order/<id>#buyerKey=...`, verify the **Save Your Private Buyer Tracker Link** banner is visible and **Copy / Save Tracker Link** copies `/order/<id>#buyerKey=...`.
4. **Dispatch Order (Seller Mode):**
   - Open the seller link `/order/<id>#key=...`. Verify buyer contact/address unlocked after funding and the buyer's 4-digit Handover PIN is **not** shown.
   - Click **Mark as Dispatched**, enter a rider phone (or check Digital / Direct Pickup Fulfillment), and submit. Confirm status moves to `DISPATCHED` (`3 / 4 STAGES`).
5. **Confirm Delivery & Release Funds (Buyer Mode):**
   - Return to the buyer view `/order/<id>#buyerKey=...`. Verify the 4-digit Handover PIN is displayed.
   - Click **Confirm Delivery & Release**. Confirm `POST /api/orders/<id>/release` succeeds (`200`), moves status to `FUNDS_RELEASED` (`4 / 4 COMPLETED`), verifies the on-chain deposit first, and (if `ARBIVO_VAULT_SECRET_KEY` is set) disburses payout to the seller wallet with a valid `release_txid` Solscan link.
   - *(Safety checks)* Calling `POST /api/orders/<id>/release` again without `buyerKey` returns `403`; calling it again with `buyerKey` returns idempotent `200` (if `release_txid` is set) or `409` error (if `release_txid` is null, never retrying payout).

---

## 6. Stuck Payout Recovery (`payout-recovery` Branch)

> **Protected Files Unchanged:** `lib/solana.ts`, `lib/solana-verifier.ts`, and `lib/solana-payout.ts` were not modified.

### Overview
- Added `payout_attempts` (with unique partial index `idx_payout_attempts_one_started_per_order` allowing at most one `'started'` attempt per order) and `payout_audit_logs` (recording `who`/`what`/`when`/`result` for every admin action).
- Updated `POST /api/orders/[id]/release` to record `released_at` and log a `payout_attempts` row (`started` -> `succeeded` / `failed` / `unknown`) whenever a payout starts. Never auto-retries.
- Added rate-limited, fail-closed admin endpoints under `/api/admin/payouts`:
  - `GET /api/admin/payouts/stuck` — lists orders in `FUNDS_RELEASED` with `release_txid IS NULL` or any `'started'` attempt older than 10 minutes.
  - `POST /api/admin/payouts/[id]/check` — inspects Solana RPC for a confirmed outgoing vault payout to the order's seller wallet for the exact total amount after `released_at`.
  - `POST /api/admin/payouts/[id]/confirm` — records a found tx from `check` as `release_txid` and marks the payout attempt `succeeded`.
  - `POST /api/admin/payouts/[id]/retry` — allowed **only** if `check` returned `"not found"` within the last 2 minutes and no attempt is `started` or `succeeded`; acquires the unique `'started'` lock and calls `disburseSolanaVaultPayout()`.
- Added CLI script `scripts/admin-payouts.mjs` and automated tests in `tests/admin-payouts.test.mjs` (`npm test`).

### New SQL Migration
Run **before** using the updated release or admin recovery endpoints:
- `supabase/migrations/20261227_01_payout_attempts_and_audit.sql` — adds `escrow_orders.released_at`, creates `payout_attempts` and `payout_audit_logs`, adds `idx_payout_attempts_one_started_per_order`, and revokes `anon`/`authenticated` table privileges.

### New Environment Variable
- `ADMIN_API_SECRET` — **required (server-only, never `NEXT_PUBLIC_`)**; compared with `timingSafeEqual` against `x-admin-secret` (or `Authorization: Bearer`). Admin routes fail closed with `HTTP 503` if unset and reject missing/invalid secrets with `HTTP 401`.
  - Optional CLI env vars: `ARBIVO_ADMIN_URL` (defaults to `http://127.0.0.1:3000`) and `ARBIVO_ADMIN_ACTOR` (recorded in `payout_audit_logs.acted_by`).

### Manual Recovery & Test Steps
1. Apply `supabase/migrations/20261227_01_payout_attempts_and_audit.sql` in the Supabase SQL Editor.
2. Set `ADMIN_API_SECRET` in `.env.local` (for local testing) and in your hosting environment.
3. Verify auth fails closed when unset (`503`) or wrong (`401`):
   ```bash
   curl -i http://127.0.0.1:3000/api/admin/payouts/stuck
   ```
4. Inspect stuck orders via the CLI:
   ```bash
   ADMIN_API_SECRET=<your-secret> node scripts/admin-payouts.mjs stuck
   ```
5. Check on-chain whether an outgoing payout from the vault already landed for a stuck `<orderId>`:
   ```bash
   ADMIN_API_SECRET=<your-secret> node scripts/admin-payouts.mjs check <orderId>
   ```
   - If `found: true`, reconcile the order without resending funds:
     ```bash
     ADMIN_API_SECRET=<your-secret> node scripts/admin-payouts.mjs confirm <orderId>
     ```
   - If `found: false` (and within 2 minutes of `check`, with no `started`/`succeeded` attempt), retry once:
     ```bash
     ADMIN_API_SECRET=<your-secret> node scripts/admin-payouts.mjs retry <orderId>
     ```
6. Run the automated verification suite:
   ```bash
   npm test
   ```
