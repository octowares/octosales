/**
 * POST /api/v1/webhooks/meta/data-deletion — callback App Review de exclusão de dados (LGPD / Meta).
 * Retorna JSON exigido pela Meta: `{ url, confirmation_code }`.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { checkRateLimit } from "@/lib/ai/dispatcher/rate-limit";
import { fail } from "@/lib/api/wrappers";
import { appDaMeta } from "@/lib/channels/meta/app";
import { handleMetaDataDeletion } from "@/lib/channels/social/direct/compliance";
import {
  extractSignedRequestFromBody,
  parseMetaSignedRequest,
} from "@/lib/channels/social/direct/signed-request";
import { env } from "@/lib/env";
import { ipDoCliente } from "@/lib/http/ip-do-cliente";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function resolvePublicBaseUrl(req: NextRequest): string {
  const candidates = [env.META_WEBHOOK_BASE_URL, env.NEXT_PUBLIC_APP_URL];
  for (const raw of candidates) {
    const clean = raw?.trim();
    if (!clean || clean.includes("placeholder.invalid") || clean.includes("localhost")) continue;
    return clean;
  }
  const forwardedHost = req.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const forwardedProto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  if (forwardedHost) {
    return `${forwardedProto}://${forwardedHost}`;
  }
  const configured = env.META_WEBHOOK_BASE_URL?.trim() || env.NEXT_PUBLIC_APP_URL.trim();
  if (configured && !configured.includes("placeholder.invalid")) return configured;
  return req.nextUrl.origin;
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();
  const ip = ipDoCliente(req.headers) ?? "anon";
  const limite = await checkRateLimit(`meta_data_deletion:${ip}`, 60, 60);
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

  const appBaseUrl = resolvePublicBaseUrl(req);

  const res = await handleMetaDataDeletion(createAdminClient(), {
    fbUserId: payload.user_id,
    appBaseUrl,
  });

  return NextResponse.json(
    {
      url: res.url,
      confirmation_code: res.confirmation_code,
    },
    { status: 200, headers: { "X-Request-Id": requestId } },
  );
}
