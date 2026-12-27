import { NextRequest, NextResponse } from "next/server";
import {
  authenticateAdminRequest,
  enforceAdminRateLimit,
  retryOrderPayout,
} from "@/lib/admin-payouts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const rateLimitRes = enforceAdminRateLimit(request, "retry", id);
  if (rateLimitRes) return rateLimitRes;

  const auth = authenticateAdminRequest(request);
  if (!auth.ok) return auth.response;

  const result = await retryOrderPayout(id, auth.actedBy);
  return NextResponse.json(result.body, { status: result.status });
}
