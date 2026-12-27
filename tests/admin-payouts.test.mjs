import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

const REPO_ROOT = process.cwd();
const VALID_SIG_1 =
  "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";
const VALID_SIG_2 =
  "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi24b92q5qYVhQv5b4eG1F3t2U1pQhR8Z2z9m1sQ4kP7xYZ";
const ORDER_ID_1 = "11111111-1111-4111-8111-111111111111";
const ORDER_ID_2 = "22222222-2222-4222-8222-222222222222";
const VAULT_ADDR = "7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU";
const SELLER_ADDR = "3Bxs4h24hBtQy9rwExM6W5p28W1K13f82xYx2p2p2p2p";

function compileTsProject(outDir) {
  const compilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    esModuleInterop: true,
    allowSyntheticDefaultImports: true,
    skipLibCheck: true,
    strict: false,
    outDir,
    rootDir: REPO_ROOT,
  };

  const files = [
    path.join(REPO_ROOT, "lib/rate-limit.ts"),
    path.join(REPO_ROOT, "lib/server-auth.ts"),
    path.join(REPO_ROOT, "lib/solana.ts"),
    path.join(REPO_ROOT, "lib/solana-payout.ts"),
    path.join(REPO_ROOT, "lib/storage.ts"),
    path.join(REPO_ROOT, "lib/supabase.ts"),
    path.join(REPO_ROOT, "lib/supabase-admin.ts"),
    path.join(REPO_ROOT, "lib/wallet-proof.ts"),
    path.join(REPO_ROOT, "lib/admin-payouts.ts"),
    path.join(REPO_ROOT, "app/api/admin/payouts/stuck/route.ts"),
    path.join(REPO_ROOT, "app/api/admin/payouts/[id]/check/route.ts"),
    path.join(REPO_ROOT, "app/api/admin/payouts/[id]/confirm/route.ts"),
    path.join(REPO_ROOT, "app/api/admin/payouts/[id]/retry/route.ts"),
  ];

  const host = ts.createCompilerHost(compilerOptions);
  const origResolve = host.resolveModuleNames?.bind(host);
  host.resolveModuleNames = (moduleNames, containingFile) =>
    moduleNames.map((name) => {
      if (name.startsWith("@/")) {
        const mapped = path.join(REPO_ROOT, name.slice(2));
        const res = ts.resolveModuleName(mapped, containingFile, compilerOptions, host);
        if (res.resolvedModule) return res.resolvedModule;
      }
      if (origResolve) {
        return origResolve([name], containingFile)[0];
      }
      return ts.resolveModuleName(name, containingFile, compilerOptions, host)
        .resolvedModule;
    });

  // Rewrite "@/..." imports inside compiled CJS files by providing a custom require
  const program = ts.createProgram(files, compilerOptions, host);
  program.emit();

  // Rewrite require("@/...") in emitted JS to point to compiled outDir files
  function rewriteDir(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        rewriteDir(full);
      } else if (entry.name.endsWith(".js")) {
        let code = fs.readFileSync(full, "utf8");
        code = code.replace(/require\("@\/([^"]+)"\)/g, (_m, rel) => {
          const target = path.join(outDir, rel + ".js").replace(/\\/g, "/");
          return `require("${target}")`;
        });
        fs.writeFileSync(full, code, "utf8");
      }
    }
  }
  rewriteDir(outDir);
}

/**
 * In-memory Supabase mock enforcing `payout_attempts` unique `(order_id) WHERE status = 'started'`
 * and `(order_id, attempt_number)` constraints, supporting query filters cleanly.
 */
function createMockSupabase(initialData = {}, nowFn = () => new Date()) {
  const db = {
    escrow_orders: [...(initialData.escrow_orders ?? [])],
    payout_attempts: [...(initialData.payout_attempts ?? [])],
    payout_audit_logs: [...(initialData.payout_audit_logs ?? [])],
  };

  let seq = 1;

  function makeBuilder(table) {
    const state = {
      op: "select",
      filters: [],
      payload: null,
      orderBy: null,
      limitCount: null,
      singleMode: null,
    };

    function matches(row) {
      return state.filters.every((f) => {
        const val = row[f.col];
        if (f.type === "eq") return val === f.val;
        if (f.type === "neq") return val !== f.val;
        if (f.type === "in") return f.val.includes(val);
        if (f.type === "is") return f.val === null ? val === null || val === undefined : val === f.val;
        if (f.type === "not_null") return val !== null && val !== undefined;
        if (f.type === "lt") return String(val) < String(f.val);
        return true;
      });
    }

    function execute() {
      const rows = db[table];
      if (!rows) {
        return { data: null, error: { message: `Unknown table ${table}` } };
      }

      if (state.op === "insert") {
        const items = Array.isArray(state.payload) ? state.payload : [state.payload];
        const inserted = [];
        for (const item of items) {
          if (table === "payout_attempts") {
            if (
              item.status === "started" &&
              rows.some((r) => r.order_id === item.order_id && r.status === "started")
            ) {
              return {
                data: null,
                error: {
                  code: "23505",
                  message: "duplicate key violates idx_payout_attempts_one_started_per_order",
                },
              };
            }
            if (
              rows.some(
                (r) =>
                  r.order_id === item.order_id &&
                  r.attempt_number === item.attempt_number
              )
            ) {
              return {
                data: null,
                error: {
                  code: "23505",
                  message: "duplicate key violates idx_payout_attempts_order_attempt_num",
                },
              };
            }
          }
          const created = {
            id: item.id ?? `mock-${table}-${seq++}`,
            created_at: item.created_at ?? nowFn().toISOString(),
            updated_at: item.updated_at ?? nowFn().toISOString(),
            ...item,
          };
          rows.push(created);
          inserted.push({ ...created });
        }
        if (state.singleMode === "single") {
          return { data: inserted[0], error: null };
        }
        if (state.singleMode === "maybeSingle") {
          return { data: inserted[0] ?? null, error: null };
        }
        return { data: inserted, error: null };
      }

      let matched = rows.filter(matches);

      if (state.op === "update") {
        const updated = [];
        for (const row of matched) {
          if (
            table === "payout_attempts" &&
            state.payload.status === "started" &&
            rows.some(
              (r) =>
                r.id !== row.id &&
                r.order_id === row.order_id &&
                r.status === "started"
            )
          ) {
            return {
              data: null,
              error: {
                code: "23505",
                message: "duplicate key violates idx_payout_attempts_one_started_per_order",
              },
            };
          }
          Object.assign(row, state.payload);
          updated.push({ ...row });
        }
        if (state.singleMode === "maybeSingle") {
          return { data: updated[0] ?? null, error: null };
        }
        if (state.singleMode === "single") {
          return updated[0]
            ? { data: updated[0], error: null }
            : { data: null, error: { message: "Row not found" } };
        }
        return { data: updated, error: null };
      }

      // SELECT
      if (state.orderBy) {
        const { col, ascending } = state.orderBy;
        matched = [...matched].sort((a, b) => {
          if (a[col] === b[col]) return 0;
          const cmp = a[col] < b[col] ? -1 : 1;
          return ascending ? cmp : -cmp;
        });
      }
      if (typeof state.limitCount === "number") {
        matched = matched.slice(0, state.limitCount);
      }
      const cloned = matched.map((r) => ({ ...r }));
      if (state.singleMode === "maybeSingle") {
        return { data: cloned[0] ?? null, error: null };
      }
      if (state.singleMode === "single") {
        return cloned[0]
          ? { data: cloned[0], error: null }
          : { data: null, error: { message: "Row not found" } };
      }
      return { data: cloned, error: null };
    }

    const builder = {
      select() {
        return builder;
      },
      insert(payload) {
        state.op = "insert";
        state.payload = payload;
        return builder;
      },
      update(payload) {
        state.op = "update";
        state.payload = payload;
        return builder;
      },
      eq(col, val) {
        state.filters.push({ type: "eq", col, val });
        return builder;
      },
      neq(col, val) {
        state.filters.push({ type: "neq", col, val });
        return builder;
      },
      in(col, val) {
        state.filters.push({ type: "in", col, val });
        return builder;
      },
      is(col, val) {
        state.filters.push({ type: "is", col, val });
        return builder;
      },
      not(col, op, val) {
        if (op === "is" && val === null) {
          state.filters.push({ type: "not_null", col });
        }
        return builder;
      },
      lt(col, val) {
        state.filters.push({ type: "lt", col, val });
        return builder;
      },
      order(col, opts = { ascending: true }) {
        state.orderBy = { col, ascending: opts.ascending !== false };
        return builder;
      },
      limit(count) {
        state.limitCount = count;
        return builder;
      },
      single() {
        state.singleMode = "single";
        return Promise.resolve(execute());
      },
      maybeSingle() {
        state.singleMode = "maybeSingle";
        return Promise.resolve(execute());
      },
      then(resolve, reject) {
        return Promise.resolve(execute()).then(resolve, reject);
      },
    };

    return builder;
  }

  return {
    db,
    from(table) {
      return makeBuilder(table);
    },
  };
}

let tempDir;
let adminPayouts;
let stuckRoute;
let checkRoute;
let confirmRoute;
let retryRoute;

before(() => {
  fs.mkdirSync(path.join(REPO_ROOT, ".next"), { recursive: true });
  tempDir = fs.mkdtempSync(path.join(REPO_ROOT, ".next", "admin-test-"));
  compileTsProject(tempDir);

  adminPayouts = require(path.join(tempDir, "lib/admin-payouts.js"));
  stuckRoute = require(path.join(tempDir, "app/api/admin/payouts/stuck/route.js"));
  checkRoute = require(path.join(tempDir, "app/api/admin/payouts/[id]/check/route.js"));
  confirmRoute = require(path.join(tempDir, "app/api/admin/payouts/[id]/confirm/route.js"));
  retryRoute = require(path.join(tempDir, "app/api/admin/payouts/[id]/retry/route.js"));
});

after(() => {
  if (tempDir) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("Admin Payout Recovery Auth & Routes", () => {
  it("fails closed with 503 when ADMIN_API_SECRET is unset across all admin routes", async () => {
    const prev = process.env.ADMIN_API_SECRET;
    delete process.env.ADMIN_API_SECRET;
    try {
      const getReq = new NextRequest("http://localhost/api/admin/payouts/stuck");
      const r1 = await stuckRoute.GET(getReq);
      assert.equal(r1.status, 503);

      const postReq = (p) =>
        new NextRequest(`http://localhost/api/admin/payouts/${ORDER_ID_1}/${p}`, {
          method: "POST",
          headers: { "x-admin-secret": "anything" },
        });
      assert.equal((await checkRoute.POST(postReq("check"), { params: Promise.resolve({ id: ORDER_ID_1 }) })).status, 503);
      assert.equal((await confirmRoute.POST(postReq("confirm"), { params: Promise.resolve({ id: ORDER_ID_1 }) })).status, 503);
      assert.equal((await retryRoute.POST(postReq("retry"), { params: Promise.resolve({ id: ORDER_ID_1 }) })).status, 503);
    } finally {
      if (prev !== undefined) process.env.ADMIN_API_SECRET = prev;
    }
  });

  it("rejects missing or wrong ADMIN_API_SECRET with 401 across all admin routes", async () => {
    const prev = process.env.ADMIN_API_SECRET;
    process.env.ADMIN_API_SECRET = "correct-admin-secret-for-test";
    try {
      for (const badHeaders of [{}, { "x-admin-secret": "wrong-secret" }, { authorization: "Bearer wrong" }]) {
        const rStuck = await stuckRoute.GET(
          new NextRequest("http://localhost/api/admin/payouts/stuck", {
            headers: badHeaders,
          })
        );
        assert.equal(rStuck.status, 401);

        const ctx = { params: Promise.resolve({ id: ORDER_ID_1 }) };
        assert.equal(
          (
            await checkRoute.POST(
              new NextRequest(`http://localhost/api/admin/payouts/${ORDER_ID_1}/check`, {
                method: "POST",
                headers: badHeaders,
              }),
              ctx
            )
          ).status,
          401
        );
        assert.equal(
          (
            await confirmRoute.POST(
              new NextRequest(`http://localhost/api/admin/payouts/${ORDER_ID_1}/confirm`, {
                method: "POST",
                headers: badHeaders,
              }),
              ctx
            )
          ).status,
          401
        );
        assert.equal(
          (
            await retryRoute.POST(
              new NextRequest(`http://localhost/api/admin/payouts/${ORDER_ID_1}/retry`, {
                method: "POST",
                headers: badHeaders,
              }),
              ctx
            )
          ).status,
          401
        );
      }

      const validAuth = adminPayouts.authenticateAdminRequest(
        new NextRequest("http://localhost/api/admin/payouts/stuck", {
          headers: {
            "x-admin-secret": "correct-admin-secret-for-test",
            "x-admin-actor": "oncall-alice",
          },
        })
      );
      assert.equal(validAuth.ok, true);
      assert.equal(validAuth.actedBy, "admin:oncall-alice");
    } finally {
      if (prev === undefined) delete process.env.ADMIN_API_SECRET;
      else process.env.ADMIN_API_SECRET = prev;
    }
  });
});

describe("Double Retry Protection", () => {
  it("blocks concurrent and sequential double retries using unique started lock and succeeded check", async () => {
    let clockMs = Date.parse("2026-12-27T06:00:00Z");
    const mockDb = createMockSupabase(
      {
        escrow_orders: [
          {
            id: ORDER_ID_1,
            status: "FUNDS_RELEASED",
            amount: 0.25,
            delivery_fee: 0,
            token_symbol: "SOL",
            network: "devnet",
            vendor_address: SELLER_ADDR,
            seller_wallet_address: SELLER_ADDR,
            escrow_vault_address: VAULT_ADDR,
            deposit_txid: VALID_SIG_2,
            fund_txid: VALID_SIG_2,
            release_txid: null,
            delivery_notes: "{}",
            created_at: "2026-12-27T05:50:00Z",
            released_at: "2026-12-27T05:55:00Z",
          },
        ],
        payout_attempts: [
          {
            id: "att-1",
            order_id: ORDER_ID_1,
            attempt_number: 1,
            status: "failed",
            txid: null,
            error_message: "RPC 502",
            acted_by: "buyer:release",
            created_at: "2026-12-27T05:55:01Z",
            updated_at: "2026-12-27T05:55:05Z",
          },
        ],
        payout_audit_logs: [
          {
            id: "aud-check-1",
            order_id: ORDER_ID_1,
            acted_by: "admin:cli",
            action: "check",
            result: "not_found",
            txid: null,
            details: {},
            created_at: "2026-12-27T05:59:30Z",
          },
        ],
      },
      () => new Date(clockMs)
    );

    let sendCalls = 0;
    let releaseFirstSend;
    const firstSendStarted = new Promise((resolve) => {
      releaseFirstSend = resolve;
    });

    const deps = {
      admin: mockDb,
      getVaultAddress: () => VAULT_ADDR,
      isPayoutConfigured: () => true,
      findOutgoingPayout: async () => ({ found: false, txid: null }),
      sendVaultPayout: async () => {
        sendCalls += 1;
        await firstSendStarted;
        return { signature: VALID_SIG_1 };
      },
      now: () => new Date(clockMs),
    };

    // Start first retry (holds unique "started" lock while awaiting sendVaultPayout)
    const p1 = adminPayouts.retryOrderPayout(ORDER_ID_1, "admin:alice", deps);
    // Allow microtask to acquire started lock
    await new Promise((r) => setTimeout(r, 15));

    // Concurrent second retry MUST be blocked with 409 before ever calling sendVaultPayout
    const res2 = await adminPayouts.retryOrderPayout(ORDER_ID_1, "admin:bob", deps);
    assert.equal(res2.status, 409);
    assert.equal(sendCalls, 1);

    // Finish first payout
    releaseFirstSend();
    const res1 = await p1;
    assert.equal(res1.status, 200);
    assert.equal(res1.body.release_txid, VALID_SIG_1);
    assert.equal(sendCalls, 1);

    // Third retry after succeeded MUST also be blocked with 409
    clockMs += 5000;
    const res3 = await adminPayouts.retryOrderPayout(ORDER_ID_1, "admin:alice", deps);
    assert.equal(res3.status, 409);
    assert.equal(sendCalls, 1);
    assert.ok(
      mockDb.db.payout_audit_logs.some(
        (a) => a.action === "retry" && a.result === "rejected"
      )
    );
  });

  it("blocks direct concurrent unique constraint conflict (23505) on started lock", async () => {
    const mockDb = createMockSupabase({
      escrow_orders: [
        {
          id: ORDER_ID_2,
          status: "FUNDS_RELEASED",
          amount: 10,
          delivery_fee: 0,
          token_symbol: "USDC",
          network: "devnet",
          vendor_address: SELLER_ADDR,
          seller_wallet_address: SELLER_ADDR,
          escrow_vault_address: VAULT_ADDR,
          deposit_txid: VALID_SIG_2,
          fund_txid: VALID_SIG_2,
          release_txid: null,
          delivery_notes: "{}",
          created_at: "2026-12-27T05:50:00Z",
          released_at: "2026-12-27T05:55:00Z",
        },
      ],
      payout_audit_logs: [
        {
          id: "aud-check-2",
          order_id: ORDER_ID_2,
          acted_by: "admin:cli",
          action: "check",
          result: "not_found",
          txid: null,
          details: {},
          created_at: "2026-12-27T05:59:30Z",
        },
      ],
    });

    let sendCalls = 0;
    const deps = {
      admin: mockDb,
      getVaultAddress: () => VAULT_ADDR,
      isPayoutConfigured: () => true,
      findOutgoingPayout: async () => ({ found: false, txid: null }),
      sendVaultPayout: async () => {
        sendCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return { signature: VALID_SIG_1 };
      },
      now: () => new Date("2026-12-27T06:00:00Z"),
    };

    const [a, b] = await Promise.all([
      adminPayouts.retryOrderPayout(ORDER_ID_2, "admin:one", deps),
      adminPayouts.retryOrderPayout(ORDER_ID_2, "admin:two", deps),
    ]);
    const statuses = [a.status, b.status].sort();
    assert.deepEqual(statuses, [200, 409]);
    assert.equal(sendCalls, 1);
  });
});

describe("Check-Before-Retry & Confirm Recovery", () => {
  it("blocks retry when on-chain check found a payout, and confirm marks succeeded", async () => {
    let clockMs = Date.parse("2026-12-27T06:00:00Z");
    const mockDb = createMockSupabase(
      {
        escrow_orders: [
          {
            id: ORDER_ID_1,
            status: "FUNDS_RELEASED",
            amount: 0.5,
            delivery_fee: 0,
            token_symbol: "SOL",
            network: "devnet",
            vendor_address: SELLER_ADDR,
            seller_wallet_address: SELLER_ADDR,
            escrow_vault_address: VAULT_ADDR,
            deposit_txid: VALID_SIG_2,
            fund_txid: VALID_SIG_2,
            release_txid: null,
            delivery_notes: "{}",
            created_at: "2026-12-27T05:40:00Z",
            released_at: "2026-12-27T05:45:00Z",
          },
        ],
        payout_attempts: [
          {
            id: "att-stale-1",
            order_id: ORDER_ID_1,
            attempt_number: 1,
            status: "unknown",
            txid: null,
            error_message: "Confirmation timeout",
            acted_by: "buyer:release",
            created_at: "2026-12-27T05:45:01Z",
            updated_at: "2026-12-27T05:45:31Z",
          },
        ],
      },
      () => new Date(clockMs)
    );

    let sendCalls = 0;
    const deps = {
      admin: mockDb,
      getVaultAddress: () => VAULT_ADDR,
      isPayoutConfigured: () => true,
      findOutgoingPayout: async () => ({
        found: true,
        txid: VALID_SIG_1,
        blockTime: 1798350350,
      }),
      sendVaultPayout: async () => {
        sendCalls += 1;
        return { signature: VALID_SIG_2 };
      },
      now: () => new Date(clockMs),
    };

    // Retry without running check first -> blocked (409)
    const retryBeforeCheck = await adminPayouts.retryOrderPayout(
      ORDER_ID_1,
      "admin:alice",
      deps
    );
    assert.equal(retryBeforeCheck.status, 409);
    assert.equal(sendCalls, 0);

    // Run check -> finds outgoing tx
    const checkRes = await adminPayouts.checkOrderPayoutOnChain(
      ORDER_ID_1,
      "admin:alice",
      deps
    );
    assert.equal(checkRes.status, 200);
    assert.equal(checkRes.body.found, true);
    assert.equal(checkRes.body.txid, VALID_SIG_1);

    // Retry after check found a payout -> MUST be blocked (409) and never call sendVaultPayout
    const retryAfterFound = await adminPayouts.retryOrderPayout(
      ORDER_ID_1,
      "admin:alice",
      deps
    );
    assert.equal(retryAfterFound.status, 409);
    assert.equal(sendCalls, 0);

    // Confirm records release_txid and marks attempt succeeded
    clockMs += 2000;
    const confirmRes = await adminPayouts.confirmCheckedPayout(
      ORDER_ID_1,
      "admin:alice",
      deps
    );
    assert.equal(confirmRes.status, 200);
    assert.equal(confirmRes.body.release_txid, VALID_SIG_1);
    assert.equal(mockDb.db.escrow_orders[0].release_txid, VALID_SIG_1);
    assert.equal(mockDb.db.payout_attempts[0].status, "succeeded");
    assert.equal(mockDb.db.payout_attempts[0].txid, VALID_SIG_1);
    assert.ok(
      mockDb.db.payout_audit_logs.some(
        (a) => a.action === "confirm" && a.result === "succeeded" && a.txid === VALID_SIG_1
      )
    );
  });

  it("rejects retry if not_found check is older than 2 minutes and lists stuck started > 10m", async () => {
    let clockMs = Date.parse("2026-12-27T06:00:00Z");
    const mockDb = createMockSupabase(
      {
        escrow_orders: [
          {
            id: ORDER_ID_1,
            status: "FUNDS_RELEASED",
            amount: 1,
            delivery_fee: 0,
            token_symbol: "USDC",
            network: "devnet",
            vendor_address: SELLER_ADDR,
            seller_wallet_address: SELLER_ADDR,
            escrow_vault_address: VAULT_ADDR,
            deposit_txid: VALID_SIG_2,
            fund_txid: VALID_SIG_2,
            release_txid: null,
            delivery_notes: "{}",
            created_at: "2026-12-27T05:30:00Z",
            released_at: "2026-12-27T05:35:00Z",
          },
          {
            id: ORDER_ID_2,
            status: "FUNDS_RELEASED",
            amount: 2,
            delivery_fee: 0,
            token_symbol: "USDC",
            network: "devnet",
            vendor_address: SELLER_ADDR,
            seller_wallet_address: SELLER_ADDR,
            escrow_vault_address: VAULT_ADDR,
            deposit_txid: VALID_SIG_2,
            fund_txid: VALID_SIG_2,
            release_txid: VALID_SIG_1, // even if somehow set, stale started > 10m surfaces it
            delivery_notes: "{}",
            created_at: "2026-12-27T05:30:00Z",
            released_at: "2026-12-27T05:35:00Z",
          },
        ],
        payout_attempts: [
          {
            id: "att-stale-2",
            order_id: ORDER_ID_2,
            attempt_number: 1,
            status: "started",
            txid: null,
            error_message: null,
            acted_by: "buyer:release",
            created_at: "2026-12-27T05:45:00Z",
            updated_at: "2026-12-27T05:45:00Z",
          },
        ],
      },
      () => new Date(clockMs)
    );

    const deps = {
      admin: mockDb,
      getVaultAddress: () => VAULT_ADDR,
      isPayoutConfigured: () => true,
      findOutgoingPayout: async () => ({ found: false, txid: null }),
      sendVaultPayout: async () => ({ signature: VALID_SIG_1 }),
      now: () => new Date(clockMs),
    };

    const stuckRes = await adminPayouts.listStuckPayouts("admin:alice", deps);
    assert.equal(stuckRes.status, 200);
    assert.equal(stuckRes.body.count, 2);

    const checkRes = await adminPayouts.checkOrderPayoutOnChain(
      ORDER_ID_1,
      "admin:alice",
      deps
    );
    assert.equal(checkRes.status, 200);
    assert.equal(checkRes.body.found, false);

    // Advance clock past 2-minute check validity window
    clockMs += 2 * 60 * 1000 + 1000;
    const expiredRetry = await adminPayouts.retryOrderPayout(
      ORDER_ID_1,
      "admin:alice",
      deps
    );
    assert.equal(expiredRetry.status, 409);
  });
});
