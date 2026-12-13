/**
 * GET    /api/v1/channels/social/direct — status da configuração + canais diretos conectados.
 * POST   /api/v1/channels/social/direct — inicia OAuth direto da Meta (gera URL + cookie de vínculo).
 * DELETE /api/v1/channels/social/direct — desconecta um canal direto da organização.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { mfaEmDivida } from "@/lib/auth/server";
import { lerConfigMetaSocialDirect, metaSocialDirectConfigStatus } from "@/lib/channels/social/direct/config";
import {
  assinarVinculoSocial,
  buildMetaSocialAuthUrl,
  emitirEstadoSocial,
  NOME_DO_VINCULO_SOCIAL,
  opcoesCookieVinculoSocial,
} from "@/lib/channels/social/direct/oauth";
import {
  disconnectDirectSocialChannel,
  listDirectSocialChannels,
  resubscribeDirectSocialChannel,
} from "@/lib/channels/social/direct/store";
import { env } from "@/lib/env";
import { authenticatedSessionId, requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { cookieSecure } from "@/lib/supabase/cookie-secure";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const startSchema = z
  .object({
    platform: z.enum(["instagram", "facebook"]).optional(),
  })
  .optional();

const deleteSchema = z.object({
  sessionId: z.string().uuid(),
});

const patchSchema = z.object({
  action: z.literal("resubscribe"),
  sessionId: z.string().uuid(),
});

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("viewer", { requestId, resource: "channel_sessions" });
  if (!authz.ok) return authz.response;

  const supabase = await createClient();
  const [status, channels] = await Promise.all([
    metaSocialDirectConfigStatus(),
    listDirectSocialChannels(supabase, authz.org.orgId),
  ]);

  return ok(
    {
      configurada: status.configurada,
      faltando: status.faltando,
      redirect_uri: status.redirectUri,
      channels,
    },
    { requestId },
  );
}

export async function POST(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", {
    requestId,
    resource: "channel_sessions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  if (await mfaEmDivida()) {
    return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId });
  }

  const rawBody = await req.json().catch(() => ({}));
  const parsed = startSchema.safeParse(rawBody);
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros inválidos.", 422, { requestId });
  }

  const cfgRes = await lerConfigMetaSocialDirect();
  if (!cfgRes.ok) {
    return fail(
      "service_unavailable",
      `Integração direta ainda não configurada nesta instalação (faltam: ${cfgRes.faltando.join(", ")}).`,
      503,
      { requestId },
    );
  }

  const segredoEstado = env.INTERNAL_SECRET?.trim() || cfgRes.config.appSecret;
  const nonce = randomBytes(16).toString("hex");
  const authSessionId = await authenticatedSessionId().catch(() => undefined);

  const state = emitirEstadoSocial(
    {
      organizationId: authz.org.orgId,
      userId: authz.user.id,
      authSessionId,
      platform: parsed.data?.platform,
    },
    { segredo: segredoEstado, agora: new Date(), nonce },
  );

  const authUrl = buildMetaSocialAuthUrl({
    appId: cfgRes.config.appId,
    configId: cfgRes.config.configId,
    redirectUri: cfgRes.config.redirectUri,
    state,
    graphVersion: cfgRes.config.graphVersion,
  });

  const res = ok(
    {
      authUrl,
      redirectUri: cfgRes.config.redirectUri,
    },
    { requestId },
  );

  res.cookies.set(
    NOME_DO_VINCULO_SOCIAL,
    assinarVinculoSocial(nonce, segredoEstado),
    {
      ...opcoesCookieVinculoSocial(),
      secure: cookieSecure(),
    },
  );

  return res;
}

export async function PATCH(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", {
    requestId,
    resource: "channel_sessions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  if (await mfaEmDivida()) {
    return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId });
  }

  const body = await req.json().catch(() => null);
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Parâmetros inválidos.", 422, { requestId });
  }

  const res = await resubscribeDirectSocialChannel(
    createAdminClient(),
    authz.org.orgId,
    parsed.data.sessionId,
  );

  if (res.notFound) {
    return fail("not_found", "Canal não encontrado.", 404, { requestId });
  }
  if (!res.ok) {
    return fail(
      "bad_gateway",
      res.error || "Não foi possível reativar a assinatura de webhook na Meta.",
      502,
      { requestId },
    );
  }

  await audit({
    action: "channel.social_direct_connected",
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    resourceType: "channel_session",
    resourceId: parsed.data.sessionId,
    metadata: { action: "resubscribe", webhook_subscribed: res.webhookSubscribed },
  });

  return ok({ webhookSubscribed: res.webhookSubscribed }, { requestId });
}

export async function DELETE(req: NextRequest): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const requestId = randomUUID();
  const authz = await requireRole("admin", {
    requestId,
    resource: "channel_sessions",
    allowPlatformAdmin: true,
  });
  if (!authz.ok) return authz.response;
  if (await mfaEmDivida()) {
    return fail("mfa_required", "Confirme a verificação em duas etapas.", 403, { requestId });
  }

  const body = await req.json().catch(() => null);
  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) {
    return fail("validation_failed", "Informe o canal a desconectar.", 422, { requestId });
  }

  const result = await disconnectDirectSocialChannel(
    createAdminClient(),
    authz.org.orgId,
    parsed.data.sessionId,
  );

  if (result.notFound) {
    return fail("not_found", "Canal não encontrado.", 404, { requestId });
  }
  if (!result.ok) {
    return fail("internal_error", "Não foi possível desconectar o canal.", 500, { requestId });
  }

  await audit({
    action: "channel.social_direct_disconnected",
    organizationId: authz.org.orgId,
    actorUserId: authz.user.id,
    resourceType: "channel_session",
    resourceId: parsed.data.sessionId,
    metadata: { unsubscribe_status: result.unsubscribeStatus },
  });

  return ok(
    {
      disconnected: true,
      unsubscribeStatus: result.unsubscribeStatus,
    },
    { requestId },
  );
}
