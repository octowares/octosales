import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_PURPOSE } from "./catalogo";
import type { QueryablePool } from "./credenciais";

/**
 * Roteamento global (`plan_id IS NULL`) e por plano (`plan_id = cobranca_planos.id`)
 * armazenado em `platform_ai_bindings`.
 *
 * Precedência de leitura:
 *   1. Plano da org (`plan_id = planoId`, `purpose = ponto`)
 *   2. Plano da org default (`plan_id = planoId`, `purpose = '__default__'`)
 *   3. Global (`plan_id IS NULL`, `purpose = ponto`)
 *   4. Global default (`plan_id IS NULL`, `purpose = '__default__'`)
 */

export interface PlatformBindingRow {
  id: string;
  plan_id: string | null;
  purpose: string;
  provider: string;
  credential_id: string | null;
  model_id: string;
  base_url: string | null;
  is_enabled: boolean;
  updated_at: string;
}

export type PlatformBindingSource =
  | "plan_purpose"
  | "plan_default"
  | "global_purpose"
  | "global_default";

export interface ResolvedPlatformBinding {
  binding: PlatformBindingRow;
  source: PlatformBindingSource;
  planId: string | null;
}

export interface SavePlatformBindingInput {
  plan_id: string | null;
  purpose: string;
  provider?: string;
  credential_id?: string | null;
  model_id?: string;
  base_url?: string | null;
  is_enabled?: boolean;
  clear?: boolean;
}

const SELECT_COLUMNS =
  "id, plan_id, purpose, provider, credential_id, model_id, base_url, is_enabled, updated_at";

function normalizeBindingRow(row: Record<string, unknown>): PlatformBindingRow {
  return {
    id: String(row.id ?? ""),
    plan_id: typeof row.plan_id === "string" ? row.plan_id : null,
    purpose: String(row.purpose ?? ""),
    provider: String(row.provider ?? ""),
    credential_id: typeof row.credential_id === "string" ? row.credential_id : null,
    model_id: String(row.model_id ?? ""),
    base_url: typeof row.base_url === "string" ? row.base_url : null,
    is_enabled: Boolean(row.is_enabled),
    updated_at: String(row.updated_at ?? ""),
  };
}

export async function listarBindingsDaPlataforma(
  admin: SupabaseClient<Database> = createAdminClient(),
  planId?: string | null,
): Promise<PlatformBindingRow[]> {
  let q = admin
    .from("platform_ai_bindings")
    .select(SELECT_COLUMNS)
    .order("plan_id", { ascending: true, nullsFirst: true })
    .order("purpose", { ascending: true });

  if (planId === null) {
    q = q.is("plan_id", null);
  } else if (typeof planId === "string" && planId.length > 0) {
    q = q.eq("plan_id", planId);
  }

  const { data, error } = await q;
  if (error) {
    throw new Error(`platform_ai_bindings select failed: ${error.message}`);
  }
  return (data ?? []).map((r) => normalizeBindingRow(r as Record<string, unknown>));
}

export async function salvarBindingsDaPlataforma(
  admin: SupabaseClient<Database>,
  actorUserId: string,
  entries: readonly SavePlatformBindingInput[],
): Promise<PlatformBindingRow[]> {
  for (const entry of entries) {
    const planId = entry.plan_id ?? null;

    if (entry.clear) {
      let del = admin.from("platform_ai_bindings").delete().eq("purpose", entry.purpose);
      del = planId === null ? del.is("plan_id", null) : del.eq("plan_id", planId);
      const { error } = await del;
      if (error) {
        throw new Error(`platform_ai_bindings delete failed: ${error.message}`);
      }
      continue;
    }

    if (!entry.provider || !entry.model_id) {
      throw new Error(`provider and model_id are required for purpose "${entry.purpose}"`);
    }

    let existingQuery = admin
      .from("platform_ai_bindings")
      .select("id")
      .eq("purpose", entry.purpose);
    existingQuery =
      planId === null ? existingQuery.is("plan_id", null) : existingQuery.eq("plan_id", planId);

    const { data: existing, error: existingErr } = await existingQuery.maybeSingle();
    if (existingErr) {
      throw new Error(`platform_ai_bindings lookup failed: ${existingErr.message}`);
    }

    const payload = {
      plan_id: planId,
      purpose: entry.purpose,
      provider: entry.provider.trim(),
      credential_id: entry.credential_id ?? null,
      model_id: entry.model_id.trim(),
      base_url: entry.base_url?.trim() || null,
      is_enabled: entry.is_enabled ?? true,
      updated_by: actorUserId,
    };

    if (existing) {
      const { error: updateErr } = await admin
        .from("platform_ai_bindings")
        .update(payload)
        .eq("id", existing.id);
      if (updateErr) {
        throw new Error(`platform_ai_bindings update failed: ${updateErr.message}`);
      }
    } else {
      const { error: insertErr } = await admin.from("platform_ai_bindings").insert(payload);
      if (insertErr) {
        throw new Error(`platform_ai_bindings insert failed: ${insertErr.message}`);
      }
    }
  }

  return listarBindingsDaPlataforma(admin);
}

async function lerPlanoDaOrganizacao(opts: {
  admin?: SupabaseClient<Database>;
  pool?: QueryablePool;
  organizationId: string;
}): Promise<string | null> {
  if (!opts.organizationId) return null;

  if (opts.pool) {
    const { rows } = await opts.pool.query<{ plano_id?: string | null; estado?: string | null }>(
      `select plano_id, estado
         from public.cobranca_assinaturas
        where organization_id = $1
        limit 1`,
      [opts.organizationId],
    );
    if (rows[0]?.estado === "cancelada") return null;
    return typeof rows[0]?.plano_id === "string" ? rows[0].plano_id : null;
  }

  const admin = opts.admin ?? createAdminClient();
  const { data } = await admin
    .from("cobranca_assinaturas")
    .select("plano_id, estado")
    .eq("organization_id", opts.organizationId)
    .maybeSingle();

  if (data?.estado === "cancelada") return null;
  return typeof data?.plano_id === "string" ? data.plano_id : null;
}

export function escolherMelhorBinding(
  rows: readonly PlatformBindingRow[],
  purpose: string,
  planId: string | null,
): ResolvedPlatformBinding | null {
  const active = rows.filter((r) => r.is_enabled);
  const candidates: Array<{ match: PlatformBindingRow | undefined; source: PlatformBindingSource }> = [
    ...(planId
      ? [
          {
            match: active.find((r) => r.plan_id === planId && r.purpose === purpose),
            source: "plan_purpose" as const,
          },
          {
            match: active.find((r) => r.plan_id === planId && r.purpose === DEFAULT_PURPOSE),
            source: "plan_default" as const,
          },
        ]
      : []),
    {
      match: active.find((r) => r.plan_id === null && r.purpose === purpose),
      source: "global_purpose" as const,
    },
    {
      match: active.find((r) => r.plan_id === null && r.purpose === DEFAULT_PURPOSE),
      source: "global_default" as const,
    },
  ];

  for (const item of candidates) {
    if (item.match) {
      return { binding: item.match, source: item.source, planId };
    }
  }
  return null;
}

/**
 * Resolve o binding efetivo de um propósito para uma organização:
 *   1. Plano da org (`plan_id = plano_id`, `purpose = ponto`)
 *   2. Plano da org default (`plan_id = plano_id`, `purpose = '__default__'`)
 *   3. Global (`plan_id IS NULL`, `purpose = ponto`)
 *   4. Global default (`plan_id IS NULL`, `purpose = '__default__'`)
 */
export async function resolverBindingParaOrg(opts: {
  admin?: SupabaseClient<Database>;
  pool?: QueryablePool;
  organizationId: string;
  purpose: string;
}): Promise<ResolvedPlatformBinding | null> {
  const planId = await lerPlanoDaOrganizacao(opts);
  const purposes = opts.purpose === DEFAULT_PURPOSE ? [DEFAULT_PURPOSE] : [opts.purpose, DEFAULT_PURPOSE];

  if (opts.pool) {
    const { rows } = await opts.pool.query<Record<string, unknown>>(
      `select ${SELECT_COLUMNS}
         from public.platform_ai_bindings
        where is_enabled = true
          and purpose = any($1)
          and (plan_id is null or ($2::uuid is not null and plan_id = $2::uuid))`,
      [purposes, planId],
    );
    const normalized = rows.map(normalizeBindingRow);
    return escolherMelhorBinding(normalized, opts.purpose, planId);
  }

  const admin = opts.admin ?? createAdminClient();
  let q = admin
    .from("platform_ai_bindings")
    .select(SELECT_COLUMNS)
    .eq("is_enabled", true)
    .in("purpose", purposes);

  q = planId ? q.or(`plan_id.is.null,plan_id.eq.${planId}`) : q.is("plan_id", null);

  const { data } = await q;
  const normalized = (data ?? []).map((r) => normalizeBindingRow(r as Record<string, unknown>));
  return escolherMelhorBinding(normalized, opts.purpose, planId);
}
