/**
 * GET /api/v1/webhooks/meta/data-deletion/status?code=... — consulta de status da exclusão.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { readMetaDataDeletionStatus } from "@/lib/channels/social/direct/compliance";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const ip = ipDoCliente(req.headers) ?? "anon";
  const limite = await checkRateLimit(`meta_data_deletion_status:${ip}`, 60, 60);
  if (!limite.allowed) {
    return fail("rate_limited", "Too many requests.", 429, {
      requestId,
      headers: { "Retry-After": "60" },
    });
  }

  const code = req.nextUrl.searchParams.get("code")?.trim();
  if (!code) {
    return fail("validation_failed", "missing_confirmation_code", 400, { requestId });
  }

  const status = await readMetaDataDeletionStatus(createAdminClient(), code);
  if (!status) {
    return fail("not_found", "confirmation_code_not_found", 404, { requestId });
  }

  return NextResponse.json(status, {
    status: 200,
    headers: { "X-Request-Id": requestId },
  });
}
