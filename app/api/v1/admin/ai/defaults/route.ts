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
import { guardrailsSchema } from "@/lib/ai/guardrails-schema";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { lerPadroesDaPlataforma, salvarPadroesDaPlataforma } from "@/lib/ai/plataforma/padroes";
import {
  lerPlaybookDaPlataforma,
  publicarPlaybookDaPlataforma,
  reverterPlaybookDaPlataforma,
} from "@/lib/ai/plataforma/playbook";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const AUDIT_DEFAULTS_RESOURCE_ID = "00000000-0000-4000-8000-000000000021";

const putDefaultsSchema = z
  .object({
    defaults: z
      .object({
        guardrail_promessa_semantica: z.boolean().nullable().optional(),
        guardrail_jailbreak: z.boolean().nullable().optional(),
        guardrail_afirmacao_clinica: z.boolean().nullable().optional(),
        guardrail_restricao_comercial: z.boolean().nullable().optional(),
        default_guardrails: guardrailsSchema.optional(),
        default_agent_system_prompt: z.string().max(20000).nullable().optional(),
        default_temperature: z.number().min(0).max(2).nullable().optional(),
        default_max_tokens: z.number().int().min(64).max(4096).nullable().optional(),
        default_sentiment_threshold: z.number().min(0).max(1).nullable().optional(),
        jev_enabled: z.boolean().optional(),
        jev_origin: z.enum(["typesafe", "openrouter"]).optional(),
        jev_model: z.string().trim().min(1).max(200).nullable().optional(),
        embedding_family: z.enum(["openai", "google"]).nullable().optional(),
        stt_provider: z.enum(["auto", "openai", "elevenlabs"]).nullable().optional(),
        stt_model: z.string().trim().min(1).max(200).nullable().optional(),
      })
      .strict()
      .optional(),
    playbook_content: z.string().max(40000).optional(),
    revert_playbook_version_id: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (d) =>
      d.defaults !== undefined ||
      d.playbook_content !== undefined ||
      d.revert_playbook_version_id !== undefined,
    "Informe ao menos defaults, playbook_content ou revert_playbook_version_id.",
  );

export async function GET() {
  const requestId = randomUUID();
  try {
    await requirePlatformAdmin();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  try {
    const admin = createAdminClient();
    const [defaults, playbook] = await Promise.all([
      lerPadroesDaPlataforma({ admin }),
      lerPlaybookDaPlataforma(admin),
    ]);
    return ok({ defaults, playbook }, { requestId });
  } catch {
    return fail("internal_error", "Não foi possível carregar os padrões globais de IA.", 500, {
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

  const parsed = putDefaultsSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Configuração padrão inválida.", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  for (const rule of parsed.data.defaults?.default_guardrails ?? []) {
    if (rule.kind === "regex_output_block" || rule.kind === "regex_input_block") {
      try {
        new RegExp(rule.pattern, rule.flags);
      } catch {
        return fail("validation_failed", `Expressão regular inválida no guardrail: "${rule.pattern}".`, 400, {
          requestId,
        });
      }
    }
  }

  const admin = createAdminClient();
  try {
    const defaults = parsed.data.defaults
      ? await salvarPadroesDaPlataforma(admin, adminCtx.user.id, parsed.data.defaults)
      : await lerPadroesDaPlataforma({ admin });

    let playbook = await lerPlaybookDaPlataforma(admin);
    if (parsed.data.revert_playbook_version_id) {
      playbook = await reverterPlaybookDaPlataforma(
        admin,
        adminCtx.user.id,
        parsed.data.revert_playbook_version_id,
      );
    } else if (parsed.data.playbook_content !== undefined) {
      playbook = await publicarPlaybookDaPlataforma(
        admin,
        adminCtx.user.id,
        parsed.data.playbook_content,
      );
    }

    void audit({
      action: "platform_ai.defaults_updated",
      actorUserId: adminCtx.user.id,
      actingAsPlatformAdmin: true,
      bypassedRls: true,
      resourceType: "platform_ai_defaults",
      resourceId: AUDIT_DEFAULTS_RESOURCE_ID,
      requestId,
      metadata: {
        updated_defaults: Boolean(parsed.data.defaults),
        updated_playbook:
          parsed.data.playbook_content !== undefined ||
          Boolean(parsed.data.revert_playbook_version_id),
      },
    });

    return ok({ defaults, playbook }, { requestId });
  } catch (err) {
    if (err instanceof Error && err.message === "playbook_version_not_found") {
      return fail("not_found", "Versão do playbook global não encontrada.", 404, { requestId });
    }
    return fail(
      "validation_failed",
      err instanceof Error ? err.message : "Erro ao salvar padrões globais.",
      400,
      { requestId },
    );
  }
}
