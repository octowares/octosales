/**
 * GET|POST /api/v1/webhooks/meta — endpoint global de webhooks sociais (Instagram + Messenger).
 *
 * GET  → handshake (`hub.mode=subscribe`, `hub.verify_token`, resposta `hub.challenge` em texto puro).
 * POST → exige `X-Hub-Signature-256` válido contra `appSecret`, ingere mensagens/ecos/reações/recibos.
 */
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { comIdDaRequisicao, fail } from "@/lib/api/wrappers";
import { env } from "@/lib/env";
import { appDaMeta } from "@/lib/channels/meta/app";
import { verificationChallenge, verifyMetaSignature } from "@/lib/channels/meta/webhook";
import { ingestMetaSocialPayload } from "@/lib/channels/social/direct/ingest";
import {
  abrirArquivoWebhookMetaSocial,
  fecharArquivoWebhookMetaSocial,
} from "@/lib/channels/social/direct/webhook-log";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<NextResponse> {
  const { verifyToken } = await appDaMeta();
  const effectiveVerifyToken = verifyToken || env.META_WEBHOOK_SECRET.trim() || "";
  const challenge = verificationChallenge(req.nextUrl.searchParams, effectiveVerifyToken);
  if (challenge === null) {
    return comIdDaRequisicao(new NextResponse("forbidden", { status: 403 }), req);
  }
  return comIdDaRequisicao(
    new NextResponse(challenge, {
      status: 200,
      headers: { "content-type": "text/plain" },
    }),
    req,
  );
}

export async function POST(req: NextRequest): Promise<NextResponse> {
  const requestId = randomUUID();
  const rawBody = await req.text();
  const sigHeader = req.headers.get("x-hub-signature-256");
  const { appSecret } = await appDaMeta();

  if (!verifyMetaSignature(rawBody, sigHeader, appSecret ?? "")) {
    return fail("unauthorized", "invalid_signature", 401, { requestId });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return fail("invalid_request", "invalid_json", 400, { requestId });
  }

  const admin = createAdminClient();
  const logId = await abrirArquivoWebhookMetaSocial(admin, {
    headers: req.headers,
    rawBody,
    payload,
    signatureHeader: sigHeader,
  });

  try {
    const res = await ingestMetaSocialPayload(admin, payload, { requestId });
    const resolvedOrgs = new Set(
      res.outcomes.map((o) => o.organizationId).filter((v): v is string => Boolean(v)),
    );
    const resolvedSessions = new Set(
      res.outcomes.map((o) => o.channelSessionId).filter((v): v is string => Boolean(v)),
    );
    const singleOrgId = resolvedOrgs.size === 1 ? Array.from(resolvedOrgs)[0] : null;
    const singleSessionId = resolvedSessions.size === 1 ? Array.from(resolvedSessions)[0] : null;
    const failedOutcomes = res.outcomes.filter((o) => o.status === "failed");

    if (failedOutcomes.length > 0) {
      await fecharArquivoWebhookMetaSocial(admin, logId, {
        status: "error",
        errorMessage: failedOutcomes.map((o) => o.reason ?? o.kind).join("; "),
        organizationId: singleOrgId,
        channelSessionId: singleSessionId,
      });
      return fail("internal_error", "webhook_processing_failed", 500, { requestId });
    }

    await fecharArquivoWebhookMetaSocial(admin, logId, {
      status: "processed",
      organizationId: singleOrgId,
      channelSessionId: singleSessionId,
    });

    return NextResponse.json(
      {
        received: true,
        processed: res.processed,
        outcomes: res.outcomes,
      },
      { status: 200, headers: { "X-Request-Id": requestId } },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await fecharArquivoWebhookMetaSocial(admin, logId, {
      status: "error",
      errorMessage: msg,
    });
    logger.error("[social.direct.webhook] falha inesperada ao processar evento", {
      request_id: requestId,
      error: msg,
    });
    return fail("internal_error", "webhook_processing_failed", 500, { requestId });
  }
}
