#!/usr/bin/env node

import os from "node:os";

function printUsage() {
  console.log(`Arbivo Admin Payout Recovery CLI

Usage:
  node scripts/admin-payouts.mjs stuck
  node scripts/admin-payouts.mjs check <orderId>
  node scripts/admin-payouts.mjs confirm <orderId>
  node scripts/admin-payouts.mjs retry <orderId>

Environment variables:
  ADMIN_API_SECRET   Required admin secret matching the server configuration
  ARBIVO_ADMIN_URL   Optional base URL (defaults to ARBIVO_BASE_URL or http://127.0.0.1:3000)
  ARBIVO_ADMIN_ACTOR Optional operator label recorded in payout_audit_logs
`);
}

async function main() {
  const [, , command, orderId] = process.argv;

  if (!command || command === "-h" || command === "--help") {
    printUsage();
    process.exit(command ? 0 : 1);
  }

  const secret = process.env.ADMIN_API_SECRET?.trim();
  if (!secret) {
    console.error("Error: ADMIN_API_SECRET environment variable is not set.");
    process.exit(1);
  }

  const baseUrl = (
    process.env.ARBIVO_ADMIN_URL ||
    process.env.ARBIVO_BASE_URL ||
    process.env.NEXT_PUBLIC_APP_URL ||
    "http://127.0.0.1:3000"
  )
    .trim()
    .replace(/\/+$/, "");

  const actor = (
    process.env.ARBIVO_ADMIN_ACTOR ||
    os.userInfo().username ||
    "cli"
  )
    .replace(/[^a-zA-Z0-9._:@-]/g, "")
    .slice(0, 64);

  let method = "GET";
  let path = "";

  switch (command) {
    case "stuck":
      method = "GET";
      path = "/api/admin/payouts/stuck";
      break;
    case "check":
    case "confirm":
    case "retry":
      if (!orderId) {
        console.error(`Error: '${command}' requires <orderId>.`);
        printUsage();
        process.exit(1);
      }
      method = "POST";
      path = `/api/admin/payouts/${encodeURIComponent(orderId)}/${command}`;
      break;
    default:
      console.error(`Error: Unknown command '${command}'.`);
      printUsage();
      process.exit(1);
  }

  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "x-admin-secret": secret,
      "x-admin-actor": actor,
      ...(method === "POST" ? { "content-type": "application/json" } : {}),
    },
    ...(method === "POST" ? { body: "{}" } : {}),
  });

  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // Keep plain text output
  }

  console.log(`HTTP ${res.status}`);
  console.log(parsed);

  if (!res.ok) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("CLI failed:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
