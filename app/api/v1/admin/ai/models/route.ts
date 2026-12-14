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
import {
  isPlatformProviderSupported,
  VALID_PLATFORM_PURPOSES,
} from "@/lib/ai/plataforma/catalogo";
import { validarParProvedorModelo } from "@/lib/ai/par-provedor-modelo";
import {
  listarBindingsDaPlataforma,
  salvarBindingsDaPlataforma,
} from "@/lib/ai/plataforma/bindings";
import { listarCredenciaisDaPlataforma } from "@/lib/ai/plataforma/credenciais";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const AUDIT_BINDINGS_RESOURCE_ID = "00000000-0000-4000-8000-000000000020";

const bindingEntrySchema = z
  .object({
    plan_id: z.string().uuid().nullable(),
    purpose: z.string().trim().min(1).max(80),
    provider: z.string().trim().min(1).max(80).optional(),
    credential_id: z.string().uuid().nullable().optional(),
    model_id: z.string().trim().min(1).max(200).optional(),
    base_url: z
      .string()
      .trim()
      .url()
      .refine((v) => /^https?:\/\//i.test(v), "endpoint precisa usar http:// ou https://")
      .nullable()
      .optional(),
    is_enabled: z.boolean().optional(),
    clear: z.boolean().optional(),
  })
  .strict();

const putModelsSchema = z
  .object({
    bindings: z.array(bindingEntrySchema).min(1).max(100),
  })
  .strict();

export async function GET(req: NextRequest) {
  const requestId = randomUUID();
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const planParam = req.nextUrl.searchParams.get("plan_id");
  const admin = createAdminClient();

  try {
    const [bindings, credentials, plansRes, catalogRes] = await Promise.all([
      listarBindingsDaPlataforma(admin, planParam === "global" ? null : planParam ?? undefined),
      listarCredenciaisDaPlataforma(admin),
      admin
        .from("cobranca_planos")
        .select("id, nome, intervalo, preco_cents, moeda, arquivado_em")
        .is("arquivado_em", null)
        .order("preco_cents", { ascending: true }),
      admin
        .from("ai_models")
        .select("provider, model_id, display_name, is_default_for_provider, supports_tools, supports_embedding, supports_vision")
        .is("deprecated_at", null)
        .order("provider", { ascending: true })
        .order("model_id", { ascending: true }),
    ]);

    return ok(
      {
        bindings,
        credentials,
        plans: plansRes.data ?? [],
        catalog: catalogRes.data ?? [],
      },
      { requestId },
    );
  } catch {
    return fail("internal_error", "Não foi possível carregar o roteamento global de IA.", 500, {
      requestId,
    });
  }
}

export async function PUT(req: NextRequest) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const parsed = putModelsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Configuração de roteamento inválida.", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  for (const entry of parsed.data.bindings) {
    if (!VALID_PLATFORM_PURPOSES.has(entry.purpose)) {
      return fail("validation_failed", `Ponto "${entry.purpose}" não é reconhecido.`, 400, {
        requestId,
      });
    }
    if (!entry.clear) {
      if (!entry.provider || !entry.model_id) {
        return fail(
          "validation_failed",
          `Informe provedor e modelo para "${entry.purpose}".`,
          400,
          { requestId },
        );
      }
      if (!isPlatformProviderSupported(entry.provider)) {
        return fail("validation_failed", `Provedor "${entry.provider}" não é suportado.`, 400, {
          requestId,
        });
      }
      const pairCheck = validarParProvedorModelo(entry.provider, entry.model_id);
      if (!pairCheck.valido) {
        return fail("validation_failed", pairCheck.motivo, 422, { requestId });
      }
    }
  }

  const admin = createAdminClient();
  try {
    const bindings = await salvarBindingsDaPlataforma(admin, adminCtx.user.id, parsed.data.bindings);
    void audit({
      action: "platform_ai.bindings_updated",
      actorUserId: adminCtx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "platform_ai_binding",
      resourceId: AUDIT_BINDINGS_RESOURCE_ID,
      requestId,
      metadata: {
        count: parsed.data.bindings.length,
        purposes: parsed.data.bindings.map((b) => b.purpose),
      },
    });
    return ok({ bindings }, { requestId });
  } catch (err) {
    return fail(
      "validation_failed",
      err instanceof Error ? err.message : "Erro ao gravar bindings globais.",
      400,
      { requestId },
    );
  }
}
