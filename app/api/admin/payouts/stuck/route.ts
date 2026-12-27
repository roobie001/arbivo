import { NextRequest, NextResponse } from "next/server";
import {
  authenticateAdminRequest,
  enforceAdminRateLimit,
  listStuckPayouts,
} from "@/lib/admin-payouts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const rateLimitRes = enforceAdminRateLimit(request, "stuck");
  if (rateLimitRes) return rateLimitRes;

  const auth = authenticateAdminRequest(request);
  if (!auth.ok) return auth.response;

  const result = await listStuckPayouts(auth.actedBy);
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store, max-age=0" },
  });
}
