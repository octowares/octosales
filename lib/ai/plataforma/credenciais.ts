import type { SupabaseClient } from "@supabase/supabase-js";

import { bufToBytea, byteaToBuffer, decryptKey, encryptKey } from "@/lib/crypto/aes_gcm";
import { validateProviderKey } from "@/lib/ai/provider-validators";
import type { Database } from "@/lib/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import { logger } from "@/lib/logger";

/**
 * Credenciais globais de IA da plataforma (`platform_ai_credentials`),
 * exclusivas do operador (/admin/ai/credentials). Nenhuma organização vê ou escreve aqui.
 */

export interface PlatformCredentialRow {
  id: string;
  provider: string;
  label: string;
  api_key_last4: string;
  base_url: string | null;
  validated_at: string | null;
  validation_error: string | null;
  models_available: string[];
  is_active: boolean;
  created_by: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface DecryptedPlatformCredential {
  id: string;
  provider: string;
  label: string;
  apiKey: string;
  baseUrl: string | null;
  modelsAvailable: string[];
  validatedAt: string | null;
}

export interface QueryablePool {
  query: <T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ) => Promise<{ rows: T[] }>;
}

const SAFE_SELECT =
  "id, provider, label, api_key_last4, base_url, validated_at, validation_error, models_available, is_active, created_by, updated_by, created_at, updated_at";

const SECRET_SELECT =
  "id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, base_url, validated_at, validation_error, models_available, is_active";

function normalizeSafeRow(row: Record<string, unknown>): PlatformCredentialRow {
  return {
    id: String(row.id ?? ""),
    provider: String(row.provider ?? ""),
    label: String(row.label ?? ""),
    api_key_last4: String(row.api_key_last4 ?? ""),
    base_url: typeof row.base_url === "string" ? row.base_url : null,
    validated_at: typeof row.validated_at === "string" ? row.validated_at : null,
    validation_error: typeof row.validation_error === "string" ? row.validation_error : null,
    models_available: Array.isArray(row.models_available)
      ? row.models_available.map(String)
      : [],
    is_active: Boolean(row.is_active),
    created_by: typeof row.created_by === "string" ? row.created_by : null,
    updated_by: typeof row.updated_by === "string" ? row.updated_by : null,
    created_at: String(row.created_at ?? ""),
    updated_at: String(row.updated_at ?? ""),
  };
}

export async function listarCredenciaisDaPlataforma(
  admin: SupabaseClient<Database> = createAdminClient(),
): Promise<PlatformCredentialRow[]> {
  const { data, error } = await admin
    .from("platform_ai_credentials_safe")
    .select(SAFE_SELECT)
    .order("provider", { ascending: true })
    .order("created_at", { ascending: false });

  if (error) {
    throw new Error(`platform_ai_credentials_safe select failed: ${error.message}`);
  }
  return (data ?? []).map((row) => normalizeSafeRow(row as Record<string, unknown>));
}

export async function salvarCredencialDaPlataforma(
  admin: SupabaseClient<Database>,
  input: {
    provider: string;
    label: string;
    apiKey: string;
    baseUrl?: string | null;
    isActive?: boolean;
    actorUserId: string;
  },
): Promise<{ ok: true; credential: PlatformCredentialRow; models: string[] } | { ok: false; error: string }> {
  const provider = input.provider.trim();
  const label = input.label.trim();
  const baseUrl = input.baseUrl?.trim() || null;

  const validation = await validateProviderKey(provider, input.apiKey, baseUrl ?? undefined);
  if (!validation.ok) {
    return { ok: false, error: validation.error };
  }

  const encrypted = encryptKey(input.apiKey);
  const models = validation.models ?? [];
  const nowIso = new Date().toISOString();

  const { data, error } = await admin
    .from("platform_ai_credentials")
    .insert({
      provider,
      label,
      api_key_encrypted: bufToBytea(encrypted.ciphertext),
      api_key_iv: bufToBytea(encrypted.iv),
      api_key_tag: bufToBytea(encrypted.tag),
      api_key_last4: encrypted.last4,
      base_url: baseUrl,
      validated_at: nowIso,
      validation_error: null,
      models_available: models,
      is_active: input.isActive ?? true,
      created_by: input.actorUserId,
      updated_by: input.actorUserId,
    })
    .select(SAFE_SELECT)
    .single();

  if (error) {
    return { ok: false, error: error.message };
  }

  return {
    ok: true,
    credential: normalizeSafeRow(data as Record<string, unknown>),
    models,
  };
}

export async function atualizarCredencialDaPlataforma(
  admin: SupabaseClient<Database>,
  id: string,
  input: {
    label?: string;
    isActive?: boolean;
    baseUrl?: string | null;
    apiKey?: string;
    actorUserId: string;
  },
): Promise<{ ok: true; credential: PlatformCredentialRow } | { ok: false; error: string; status: number }> {
  const { data: existing, error: fetchError } = await admin
    .from("platform_ai_credentials")
    .select(SECRET_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (fetchError) {
    return { ok: false, error: fetchError.message, status: 500 };
  }
  if (!existing) {
    return { ok: false, error: "not_found", status: 404 };
  }

  const patch: Database["public"]["Tables"]["platform_ai_credentials"]["Update"] = {
    updated_by: input.actorUserId,
  };
  if (input.label !== undefined) patch.label = input.label.trim();
  if (input.isActive !== undefined) patch.is_active = input.isActive;
  const nextBaseUrl = input.baseUrl !== undefined ? input.baseUrl?.trim() || null : existing.base_url;
  if (existing.provider === "custom" && !nextBaseUrl) {
    return {
      ok: false,
      error: "Provedor personalizado exige URL base (http:// ou https://).",
      status: 400,
    };
  }
  if (input.baseUrl !== undefined) patch.base_url = nextBaseUrl;

  if (input.apiKey !== undefined) {
    const validation = await validateProviderKey(existing.provider, input.apiKey, nextBaseUrl ?? undefined);
    if (!validation.ok) {
      return { ok: false, error: validation.error, status: 422 };
    }
    const encrypted = encryptKey(input.apiKey);
    patch.api_key_encrypted = bufToBytea(encrypted.ciphertext);
    patch.api_key_iv = bufToBytea(encrypted.iv);
    patch.api_key_tag = bufToBytea(encrypted.tag);
    patch.api_key_last4 = encrypted.last4;
    patch.validated_at = new Date().toISOString();
    patch.validation_error = null;
    patch.models_available = validation.models ?? [];
  }

  const { data: updated, error: updateError } = await admin
    .from("platform_ai_credentials")
    .update(patch)
    .eq("id", id)
    .select(SAFE_SELECT)
    .single();

  if (updateError) {
    return { ok: false, error: updateError.message, status: 400 };
  }
  return { ok: true, credential: normalizeSafeRow(updated as Record<string, unknown>) };
}

export async function removerCredencialDaPlataforma(
  admin: SupabaseClient<Database>,
  id: string,
): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
  const { data: bindings } = await admin
    .from("platform_ai_bindings")
    .select("id")
    .eq("credential_id", id)
    .limit(1);

  if (bindings && bindings.length > 0) {
    await admin
      .from("platform_ai_bindings")
      .update({ credential_id: null })
      .eq("credential_id", id);
  }

  const { data, error } = await admin
    .from("platform_ai_credentials")
    .delete()
    .eq("id", id)
    .select("id")
    .maybeSingle();

  if (error) return { ok: false, error: error.message, status: 500 };
  if (!data) return { ok: false, error: "not_found", status: 404 };
  return { ok: true };
}

export async function revalidarCredencialDaPlataforma(
  admin: SupabaseClient<Database>,
  id: string,
  actorUserId: string,
): Promise<{ ok: true; credential: PlatformCredentialRow } | { ok: false; error: string; status: number }> {
  const { data: row, error: fetchError } = await admin
    .from("platform_ai_credentials")
    .select(SECRET_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (fetchError) return { ok: false, error: fetchError.message, status: 500 };
  if (!row) return { ok: false, error: "not_found", status: 404 };

  let plaintext: string;
  try {
    plaintext = decryptKey({
      ciphertext: byteaToBuffer(row.api_key_encrypted),
      iv: byteaToBuffer(row.api_key_iv),
      tag: byteaToBuffer(row.api_key_tag),
    });
  } catch (err) {
    logger.warn("platform_ai_credential_decrypt_failed", {
      err: err instanceof Error ? err.name : typeof err,
      credentialId: id,
    });
    return { ok: false, error: "decrypt_failed", status: 500 };
  }

  const validation = await validateProviderKey(row.provider, plaintext, row.base_url ?? undefined);
  const nowIso = new Date().toISOString();

  const patch = validation.ok
    ? {
        validated_at: nowIso,
        validation_error: null,
        models_available: validation.models ?? [],
        updated_by: actorUserId,
      }
    : {
        validated_at: null,
        validation_error: validation.error,
        updated_by: actorUserId,
      };

  const { data: updated, error: updateError } = await admin
    .from("platform_ai_credentials")
    .update(patch)
    .eq("id", id)
    .select(SAFE_SELECT)
    .single();

  if (updateError) return { ok: false, error: updateError.message, status: 500 };

  if (!validation.ok) {
    return { ok: false, error: validation.error, status: 422 };
  }
  return { ok: true, credential: normalizeSafeRow(updated as Record<string, unknown>) };
}

interface SecretRow {
  id: string;
  provider: string;
  label: string;
  api_key_encrypted: unknown;
  api_key_iv: unknown;
  api_key_tag: unknown;
  base_url: string | null;
  validated_at: string | null;
  models_available: string[] | null;
  is_active: boolean;
}

function decryptSecretRow(row: SecretRow): DecryptedPlatformCredential | null {
  try {
    const apiKey = decryptKey({
      ciphertext: byteaToBuffer(row.api_key_encrypted),
      iv: byteaToBuffer(row.api_key_iv),
      tag: byteaToBuffer(row.api_key_tag),
    });
    return {
      id: row.id,
      provider: row.provider,
      label: row.label,
      apiKey,
      baseUrl: row.base_url,
      modelsAvailable: Array.isArray(row.models_available) ? row.models_available : [],
      validatedAt: row.validated_at,
    };
  } catch (err) {
    logger.warn("platform_ai_decrypt_failed", {
      err: err instanceof Error ? err.name : typeof err,
      credentialId: row.id,
      provider: row.provider,
    });
    return null;
  }
}

/**
 * Resolve uma credencial ativa e validada da plataforma pelo ID ou provedor.
 * Aceita Supabase admin OU pool SQL (worker / agent-engine).
 */
export async function resolverCredencialAtivaDaPlataforma(opts: {
  admin?: SupabaseClient<Database>;
  pool?: QueryablePool;
  provider?: string;
  credentialId?: string | null;
}): Promise<DecryptedPlatformCredential | null> {
  if (opts.pool) {
    if (opts.credentialId) {
      const { rows } = await opts.pool.query<SecretRow & Record<string, unknown>>(
        `select id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, base_url, validated_at, models_available, is_active
           from public.platform_ai_credentials
          where id = $1 and is_active = true and validated_at is not null
          limit 1`,
        [opts.credentialId],
      );
      if (rows[0]) return decryptSecretRow(rows[0]);
      if (!opts.provider) return null;
    }
    if (!opts.provider) return null;
    const { rows } = await opts.pool.query<SecretRow & Record<string, unknown>>(
      `select id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, base_url, validated_at, models_available, is_active
         from public.platform_ai_credentials
        where provider = $1 and is_active = true and validated_at is not null
        order by updated_at desc, created_at desc
        limit 1`,
      [opts.provider],
    );
    return rows[0] ? decryptSecretRow(rows[0]) : null;
  }

  const admin = opts.admin ?? createAdminClient();
  if (opts.credentialId) {
    const { data, error } = await admin
      .from("platform_ai_credentials")
      .select(SECRET_SELECT)
      .eq("id", opts.credentialId)
      .eq("is_active", true)
      .not("validated_at", "is", null)
      .maybeSingle();
    if (error) {
      logger.warn("platform_ai_credential_lookup_failed", {
        credentialId: opts.credentialId,
        provider: opts.provider,
        err: error.name ?? "PostgrestError",
      });
    }
    if (data) return decryptSecretRow(data as unknown as SecretRow);
    if (!opts.provider) return null;
  }

  if (!opts.provider) return null;
  const { data, error } = await admin
    .from("platform_ai_credentials")
    .select(SECRET_SELECT)
    .eq("provider", opts.provider)
    .eq("is_active", true)
    .not("validated_at", "is", null)
    .order("updated_at", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    logger.warn("platform_ai_credential_lookup_failed", {
      provider: opts.provider,
      err: error.name ?? "PostgrestError",
    });
    return null;
  }

  return data ? decryptSecretRow(data as unknown as SecretRow) : null;
}

export async function temCredencialAtivaDaPlataforma(opts: {
  admin?: SupabaseClient<Database>;
  pool?: QueryablePool;
  provider?: string;
}): Promise<boolean> {
  if (opts.pool) {
    const query = opts.provider
      ? `select 1 from public.platform_ai_credentials where provider = $1 and is_active = true and validated_at is not null limit 1`
      : `select 1 from public.platform_ai_credentials where is_active = true and validated_at is not null limit 1`;
    const { rows } = await opts.pool.query(query, opts.provider ? [opts.provider] : []);
    return rows.length > 0;
  }

  const admin = opts.admin ?? createAdminClient();
  let q = admin
    .from("platform_ai_credentials_safe")
    .select("id")
    .eq("is_active", true)
    .not("validated_at", "is", null)
    .limit(1);

  if (opts.provider) {
    q = q.eq("provider", opts.provider);
  }
  const { data } = await q;
  return (data?.length ?? 0) > 0;
}

export async function listarProvedoresAtivosDaPlataforma(
  admin: SupabaseClient<Database> = createAdminClient(),
): Promise<string[]> {
  const { data } = await admin
    .from("platform_ai_credentials_safe")
    .select("provider")
    .eq("is_active", true)
    .not("validated_at", "is", null);

  return [...new Set((data ?? []).map((r) => String(r.provider ?? "")).filter(Boolean))];
}
