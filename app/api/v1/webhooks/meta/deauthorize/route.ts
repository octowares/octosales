/**
 * POST /api/v1/webhooks/meta/deauthorize — callback App Review de desautorização.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { appDaMeta } from "@/lib/channels/meta/app";
import { handleMetaDeauthorize } from "@/lib/channels/social/direct/compliance";
import {
  extractSignedRequestFromBody,
  parseMetaSignedRequest,
} from "@/lib/channels/social/direct/signed-request";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const ip = ipDoCliente(req.headers) ?? "anon";
  const limite = await checkRateLimit(`meta_deauthorize:${ip}`, 60, 60);
  if (!limite.allowed) {
    return fail("rate_limited", "Too many requests.", 429, {
      requestId,
      headers: { "Retry-After": "60" },
    });
  }

  const signedRequest = await extractSignedRequestFromBody(req);
  const { appSecret } = await appDaMeta();

  const payload = parseMetaSignedRequest<{ user_id?: string }>(signedRequest, appSecret);
  if (!payload || typeof payload.user_id !== "string" || !payload.user_id.trim()) {
    return fail("unauthorized", "invalid_signed_request", 401, { requestId });
  }

  const res = await handleMetaDeauthorize(createAdminClient(), payload.user_id);
  return NextResponse.json(
    {
      ok: true,
      deactivated_sessions: res.deactivatedSessions,
    },
    { status: 200, headers: { "X-Request-Id": requestId } },
  );
}
