import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Guardrails } from "@/lib/ai/guardrails-schema";
import type { QueryablePool } from "./credenciais";

/**
 * Padrões globais ao vivo de guardrails, Jev, embeddings, STT, prompts e parâmetros de agentes
 * (`platform_ai_defaults`, singleton id = 1).
 */

export interface PlatformAiDefaultsRow {
  id: number;
  guardrail_promessa_semantica: boolean | null;
  guardrail_jailbreak: boolean | null;
  guardrail_afirmacao_clinica: boolean | null;
  guardrail_restricao_comercial: boolean | null;
  default_guardrails: Guardrails;
  default_agent_system_prompt: string | null;
  default_temperature: number | null;
  default_max_tokens: number | null;
  default_sentiment_threshold: number | null;
  jev_enabled: boolean;
  jev_origin: "typesafe" | "openrouter";
  jev_model: string | null;
  embedding_family: "openai" | "google" | null;
  stt_provider: "auto" | "openai" | "elevenlabs" | null;
  stt_model: string | null;
  updated_by: string | null;
  updated_at: string | null;
}

export const EMPTY_PLATFORM_AI_DEFAULTS: PlatformAiDefaultsRow = {
  id: 1,
  guardrail_promessa_semantica: null,
  guardrail_jailbreak: null,
  guardrail_afirmacao_clinica: null,
  guardrail_restricao_comercial: null,
  default_guardrails: [],
  default_agent_system_prompt: null,
  default_temperature: null,
  default_max_tokens: null,
  default_sentiment_threshold: null,
  jev_enabled: false,
  jev_origin: "typesafe",
  jev_model: null,
  embedding_family: null,
  stt_provider: null,
  stt_model: null,
  updated_by: null,
  updated_at: null,
};

const VALID_GUARDRAIL_KINDS = new Set([
  "regex_output_block",
  "rag_must_hit",
  "regex_input_block",
  "window_check",
  "contact_flag",
]);

function parseGuardrails(raw: unknown): Guardrails {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is Guardrails[number] => {
    if (!item || typeof item !== "object") return false;
    const obj = item as { kind?: unknown; pattern?: unknown };
    if (typeof obj.kind !== "string" || !VALID_GUARDRAIL_KINDS.has(obj.kind)) return false;
    if (obj.kind === "regex_output_block" || obj.kind === "regex_input_block") {
      return typeof obj.pattern === "string" && obj.pattern.length > 0;
    }
    return true;
  });
}

function normalizeDefaultsRow(row: Record<string, unknown> | null | undefined): PlatformAiDefaultsRow {
  if (!row) return { ...EMPTY_PLATFORM_AI_DEFAULTS, default_guardrails: [] };
  return {
    id: 1,
    guardrail_promessa_semantica:
      typeof row.guardrail_promessa_semantica === "boolean"
        ? row.guardrail_promessa_semantica
        : null,
    guardrail_jailbreak:
      typeof row.guardrail_jailbreak === "boolean" ? row.guardrail_jailbreak : null,
    guardrail_afirmacao_clinica:
      typeof row.guardrail_afirmacao_clinica === "boolean" ? row.guardrail_afirmacao_clinica : null,
    guardrail_restricao_comercial:
      typeof row.guardrail_restricao_comercial === "boolean"
        ? row.guardrail_restricao_comercial
        : null,
    default_guardrails: parseGuardrails(row.default_guardrails),
    default_agent_system_prompt:
      typeof row.default_agent_system_prompt === "string" ? row.default_agent_system_prompt : null,
    default_temperature:
      typeof row.default_temperature === "number" ? row.default_temperature : null,
    default_max_tokens: typeof row.default_max_tokens === "number" ? row.default_max_tokens : null,
    default_sentiment_threshold:
      typeof row.default_sentiment_threshold === "number" ? row.default_sentiment_threshold : null,
    jev_enabled: Boolean(row.jev_enabled),
    jev_origin: row.jev_origin === "openrouter" ? "openrouter" : "typesafe",
    jev_model: typeof row.jev_model === "string" ? row.jev_model : null,
    embedding_family:
      row.embedding_family === "openai" || row.embedding_family === "google"
        ? row.embedding_family
        : null,
    stt_provider:
      row.stt_provider === "auto" ||
      row.stt_provider === "openai" ||
      row.stt_provider === "elevenlabs"
        ? row.stt_provider
        : null,
    stt_model: typeof row.stt_model === "string" ? row.stt_model : null,
    updated_by: typeof row.updated_by === "string" ? row.updated_by : null,
    updated_at: typeof row.updated_at === "string" ? row.updated_at : null,
  };
}

export async function lerPadroesDaPlataforma(opts?: {
  admin?: SupabaseClient<Database>;
  pool?: QueryablePool;
}): Promise<PlatformAiDefaultsRow> {
  if (opts?.pool) {
    const { rows } = await opts.pool.query<Record<string, unknown>>(
      `select id, guardrail_promessa_semantica, guardrail_jailbreak, guardrail_afirmacao_clinica,
              guardrail_restricao_comercial, default_guardrails, default_agent_system_prompt,
              default_temperature, default_max_tokens, default_sentiment_threshold,
              jev_enabled, jev_origin, jev_model, embedding_family, stt_provider, stt_model,
              updated_by, updated_at
         from public.platform_ai_defaults
        where id = 1
        limit 1`,
    );
    return normalizeDefaultsRow(rows[0]);
  }

  const admin = opts?.admin ?? createAdminClient();
  const { data } = await admin
    .from("platform_ai_defaults")
    .select("*")
    .eq("id", 1)
    .maybeSingle();

  return normalizeDefaultsRow(data as Record<string, unknown> | null);
}

export async function salvarPadroesDaPlataforma(
  admin: SupabaseClient<Database>,
  actorUserId: string,
  patch: Partial<Omit<PlatformAiDefaultsRow, "id" | "updated_by" | "updated_at">>,
): Promise<PlatformAiDefaultsRow> {
  const atual = await lerPadroesDaPlataforma({ admin });
  const merged = {
    id: 1,
    guardrail_promessa_semantica:
      patch.guardrail_promessa_semantica !== undefined
        ? patch.guardrail_promessa_semantica
        : atual.guardrail_promessa_semantica,
    guardrail_jailbreak:
      patch.guardrail_jailbreak !== undefined ? patch.guardrail_jailbreak : atual.guardrail_jailbreak,
    guardrail_afirmacao_clinica:
      patch.guardrail_afirmacao_clinica !== undefined
        ? patch.guardrail_afirmacao_clinica
        : atual.guardrail_afirmacao_clinica,
    guardrail_restricao_comercial:
      patch.guardrail_restricao_comercial !== undefined
        ? patch.guardrail_restricao_comercial
        : atual.guardrail_restricao_comercial,
    default_guardrails:
      patch.default_guardrails !== undefined ? patch.default_guardrails : atual.default_guardrails,
    default_agent_system_prompt:
      patch.default_agent_system_prompt !== undefined
        ? patch.default_agent_system_prompt
        : atual.default_agent_system_prompt,
    default_temperature:
      patch.default_temperature !== undefined ? patch.default_temperature : atual.default_temperature,
    default_max_tokens:
      patch.default_max_tokens !== undefined ? patch.default_max_tokens : atual.default_max_tokens,
    default_sentiment_threshold:
      patch.default_sentiment_threshold !== undefined
        ? patch.default_sentiment_threshold
        : atual.default_sentiment_threshold,
    jev_enabled: patch.jev_enabled !== undefined ? patch.jev_enabled : atual.jev_enabled,
    jev_origin: patch.jev_origin !== undefined ? patch.jev_origin : atual.jev_origin,
    jev_model: patch.jev_model !== undefined ? patch.jev_model : atual.jev_model,
    embedding_family:
      patch.embedding_family !== undefined ? patch.embedding_family : atual.embedding_family,
    stt_provider: patch.stt_provider !== undefined ? patch.stt_provider : atual.stt_provider,
    stt_model: patch.stt_model !== undefined ? patch.stt_model : atual.stt_model,
    updated_by: actorUserId,
  };

  const { data, error } = await admin
    .from("platform_ai_defaults")
    .upsert(merged, { onConflict: "id" })
    .select("*")
    .single();

  if (error) {
    throw new Error(`platform_ai_defaults upsert failed: ${error.message}`);
  }
  return normalizeDefaultsRow(data as Record<string, unknown>);
}
