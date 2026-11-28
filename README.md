# Arbivo — Private P2P Escrow on Solana

Arbivo creates link-based escrow for social commerce on **Solana** and **Supabase**. Buyers fund orders in **USDC** or **SOL** using Solana Pay QR codes, wallet deep links (Phantom, Solflare, Seeker), or verified on-chain transaction signatures, while seller delivery tracking, deterministic handover PIN verification, dispute freezes, and two-stage settlement stay synchronized in real time.

## Architecture

- Orders store Solana cluster (`devnet` or `mainnet-beta`), token (`USDC` or `SOL`), seller payout public key (`seller_wallet_address` / `vendor_address`), escrow vault address, unique `reference_pubkey` tracking keypair, status, and transaction signatures in Supabase.
- `GET /api/orders/[id]/verify-payment` polls Solana RPC (`getSignaturesForAddress` on `reference_pubkey`) and verifies incoming `SOL` or `USDC` transfers with `getParsedTransaction` before atomically transitioning `PENDING_PAYMENT` → `HELD_IN_ESCROW`.
- `POST /api/orders/[id]/verify-payment` verifies a manually submitted Solana transaction signature on-chain, enforces anti-replay protection (`deposit_txid` unique index -> HTTP `409`), and confirms exact token mint and vault receipt.
- Sellers create a passwordless profile once from the home screen. The profile token is stored locally and can be synced via `?sellerToken=`.
- Buyer checkout (`/pay/[id]`) is strictly isolated from seller management controls. Order tracking (`/order/[id]`) enters Seller Mode only when `?key=<sellerSecretKey>` matches `escrow_order_secrets` on the server.
- Disputed orders (`DISPUTED`) freeze payout and release actions with HTTP `409 Conflict`.

## Configuration

Set these variables in `.env.local`:

```env
NEXT_PUBLIC_ARBIVO_VAULT_ADDRESS=<your-solana-vault-pubkey>
NEXT_PUBLIC_SOLANA_DEVNET_RPC=https://api.devnet.solana.com
NEXT_PUBLIC_SOLANA_MAINNET_RPC=https://api.mainnet-beta.solana.com
NEXT_PUBLIC_SUPABASE_URL=...
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...
```

Apply [`supabase/schema.sql`](./supabase/schema.sql) and [`supabase/migrations/20261128_arbivo_solana.sql`](./supabase/migrations/20261128_arbivo_solana.sql) to Supabase before creating orders.

## Development

```bash
npm install
npm run dev
```

Validate with:

```bash
npm run lint
npx tsc --noEmit
npm run build
```
