import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdmin,
  requirePlatformAdminEscrita,
  type PlatformAdminContext,
} from "@/lib/auth/requirePlatformAdmin";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { isPlatformCredentialProviderSupported } from "@/lib/ai/plataforma/catalogo";
import {
  listarCredenciaisDaPlataforma,
  salvarCredencialDaPlataforma,
} from "@/lib/ai/plataforma/credenciais";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const createCredentialSchema = z
  .object({
    provider: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(120),
    api_key: z.string().trim().min(1).max(4096),
    base_url: z
      .string()
      .trim()
      .url()
      .refine((v) => /^https?:\/\//i.test(v), "endpoint precisa usar http:// ou https://")
      .nullable()
      .optional(),
    is_active: z.boolean().optional(),
  })
  .strict();

export async function GET() {
  const requestId = randomUUID();
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  try {
    const admin = createAdminClient();
    const credentials = await listarCredenciaisDaPlataforma(admin);
    return ok({ credentials }, { requestId });
  } catch {
    return fail("internal_error", "Não foi possível carregar as credenciais globais de IA.", 500, {
      requestId,
    });
  }
}

export async function POST(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const parsed = createCredentialSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Dados da credencial inválidos.", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const input = parsed.data;
  if (!isPlatformCredentialProviderSupported(input.provider)) {
    return fail("validation_failed", `Provedor "${input.provider}" não é suportado.`, 422, {
      requestId,
    });
  }
  if (input.provider === "custom" && !input.base_url) {
    return fail(
      "validation_failed",
      "Provedor personalizado exige URL base (http:// ou https://).",
      400,
      { requestId },
    );
  }

  const admin = createAdminClient();
  const result = await salvarCredencialDaPlataforma(admin, {
    provider: input.provider,
    label: input.label,
    apiKey: input.api_key,
    baseUrl: input.base_url ?? null,
    isActive: input.is_active ?? true,
    actorUserId: adminCtx.user.id,
  });

  if (!result.ok) {
    return fail(
      "validation_failed",
      `Falha ao validar chave com o provedor (${result.error}).`,
      422,
      { requestId },
    );
  }

  void audit({
    action: "platform_ai.credential_created",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "platform_ai_credential",
    resourceId: result.credential.id,
    requestId,
    metadata: {
      provider: result.credential.provider,
      label: result.credential.label,
      models_count: result.models.length,
    },
  });

  return ok({ credential: result.credential }, { status: 201, requestId });
}
