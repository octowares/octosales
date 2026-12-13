/**
 * Resolução de credenciais do canal social direto (Meta Graph API:
 * Instagram Direct e Facebook Messenger).
 *
 * O Page Access Token mora cifrado em `channel_sessions.meta_social_token_encrypted`
 * via `fn_encrypt_oauth` / `fn_decrypt_oauth`.
 * Toda consulta filtra explicitamente `organization_id`, `meta_social_account_id`
 * e `archived_at is null` via `queryTolerantToMissingArchived`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { graphVersion } from "@/lib/graph-version";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";

export interface MetaSocialCredentials {
  readonly accountId: string;
  readonly pageId: string | null;
  readonly platform: "instagram" | "facebook";
  readonly accessToken: string;
  readonly graphVersion: string;
}

export interface MetaSocialCredsLookup {
  readonly organizationId: string;
  readonly accountId: string;
}

export async function resolveMetaSocialCreds(
  admin: SupabaseClient,
  lookup: MetaSocialCredsLookup,
): Promise<MetaSocialCredentials | null> {
  const { organizationId, accountId } = lookup;
  if (!organizationId || !accountId) return null;

  const base = () =>
    admin
      .from("channel_sessions")
      .select("meta_social_account_id, meta_social_token_encrypted, metadata")
      .eq("organization_id", organizationId)
      .eq("provider", "meta_social")
      .eq("meta_social_account_id", accountId);

  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );

  if (error) {
    throw new Error(
      `meta_social_creds_lookup_failed: ${error.code ?? "sem_codigo"} ${error.message ?? ""}`.trim(),
    );
  }

  const row = data as {
    meta_social_account_id?: string | null;
    meta_social_token_encrypted?: string | null;
    metadata?: Record<string, unknown> | null;
  } | null;

  const cifrado = row?.meta_social_token_encrypted;
  if (!row || !cifrado) return null;

  const token = await decryptWebhookSecret(admin, cifrado);
  if (!token) return null;

  const meta = row.metadata ?? {};
  const platform =
    meta.social_platform === "instagram" || meta.social_platform === "facebook"
      ? meta.social_platform
      : "facebook";
  const pageId =
    typeof meta.meta_page_id === "string" && meta.meta_page_id.trim()
      ? meta.meta_page_id.trim()
      : null;

  return {
    accountId: row.meta_social_account_id || accountId,
    pageId,
    platform,
    accessToken: token,
    graphVersion: graphVersion(),
  };
}
