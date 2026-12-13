/**
 * Callbacks de conformidade exigidos pelo Meta App Review:
 *   - Deauthorize (desconexão pelo usuário nas configurações do Facebook)
 *   - Data Deletion Request + endpoint público de status por confirmation_code
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { audit } from "@/lib/audit";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { resolverSaudeDaConexaoRemovida } from "@/lib/channels/health";
import { logger } from "@/lib/logger";
import { desconectarCanalSocialDiretoNoProvedor } from "./store";

export interface MetaDeauthorizeResult {
  readonly deactivatedSessions: number;
  readonly organizationIds: string[];
  readonly sessionRefs: Array<{ readonly id: string; readonly organizationId: string }>;
}

export interface MetaDataDeletionResult {
  readonly url: string;
  readonly confirmation_code: string;
  readonly deactivatedSessions: number;
}

export interface MetaDataDeletionStatus {
  readonly confirmation_code: string;
  readonly status: string;
  readonly requested_at: string;
  readonly completed_at: string | null;
}

export async function handleMetaDeauthorize(
  admin: SupabaseClient,
  fbUserId: string,
): Promise<MetaDeauthorizeResult> {
  const cleanUserId = fbUserId.trim();
  if (!cleanUserId) {
    return { deactivatedSessions: 0, organizationIds: [], sessionRefs: [] };
  }

  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, organization_id, meta_social_account_id, meta_social_token_encrypted")
      .eq("provider", "meta_social")
      .eq("meta_social_fb_user_id", cleanUserId);

  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null),
    () => base(),
  );

  if (error) {
    throw new Error(`meta_deauthorize_lookup_failed: ${error.message}`);
  }

  const rows = (data as Array<{
    id: string;
    organization_id: string;
    meta_social_account_id?: string | null;
    meta_social_token_encrypted?: string | null;
  }> | null) ?? [];

  if (rows.length === 0) {
    return { deactivatedSessions: 0, organizationIds: [], sessionRefs: [] };
  }

  const now = new Date().toISOString();
  const orgs = new Set<string>();
  const sessionRefs: Array<{ readonly id: string; readonly organizationId: string }> = [];
  let deactivatedSessions = 0;

  for (const row of rows) {
    if (row.meta_social_token_encrypted) {
      await desconectarCanalSocialDiretoNoProvedor(
        admin,
        row.organization_id,
        row.id,
      ).catch(() => undefined);
    }

    const { error: updateErr } = await admin
      .from("channel_sessions")
      .update({
        archived_at: now,
        status: "STOPPED",
        waha_session_name: null,
        meta_social_token_encrypted: null,
        webhook_path_token: randomUUID().replace(/-/g, ""),
        last_status_change_at: now,
      })
      .eq("organization_id", row.organization_id)
      .eq("id", row.id);

    if (updateErr) {
      logger.warn("[meta_social.compliance] falha ao desativar sessão em deauthorize", {
        organization_id: row.organization_id,
        session_id: row.id,
        error: updateErr.message,
      });
      continue;
    }

    await resolverSaudeDaConexaoRemovida(admin, {
      id: row.id,
      organization_id: row.organization_id,
      status: "STOPPED",
    }).catch(() => undefined);

    deactivatedSessions += 1;
    orgs.add(row.organization_id);
    sessionRefs.push({ id: row.id, organizationId: row.organization_id });

    await audit({
      action: "channel.social_direct_deauthorized",
      organizationId: row.organization_id,
      resourceType: "channel_session",
      resourceId: row.id,
      metadata: {
        account_id: row.meta_social_account_id ?? null,
      },
    });
  }

  return {
    deactivatedSessions,
    organizationIds: Array.from(orgs),
    sessionRefs,
  };
}

export async function handleMetaDataDeletion(
  admin: SupabaseClient,
  params: { fbUserId: string; appBaseUrl: string },
): Promise<MetaDataDeletionResult> {
  const cleanUserId = params.fbUserId.trim();
  const fbUserIdHash = createHash("sha256").update(cleanUserId, "utf8").digest("hex");
  const deauth = await handleMetaDeauthorize(admin, cleanUserId);

  for (const ref of deauth.sessionRefs) {
    await admin
      .from("channel_sessions")
      .update({ meta_social_fb_user_id: null })
      .eq("organization_id", ref.organizationId)
      .eq("id", ref.id);
  }

  const confirmationCode = `del_${randomBytes(12).toString("hex")}`;
  const now = new Date().toISOString();

  const { error } = await admin.from("meta_data_deletion_requests").insert({
    confirmation_code: confirmationCode,
    fb_user_id_hash: fbUserIdHash,
    status: "completed",
    affected_sessions_count: deauth.deactivatedSessions,
    completed_at: now,
    created_at: now,
  });

  if (error) {
    throw new Error(`meta_data_deletion_record_failed: ${error.message}`);
  }

  for (const orgId of deauth.organizationIds) {
    await audit({
      action: "channel.social_direct_data_deletion",
      organizationId: orgId,
      resourceType: "channel_session",
      metadata: {
        confirmation_code: confirmationCode,
        deactivated_sessions: deauth.deactivatedSessions,
      },
    });
  }

  const base = params.appBaseUrl.replace(/\/+$/, "");
  return {
    url: `${base}/api/v1/webhooks/meta/data-deletion/status?code=${encodeURIComponent(confirmationCode)}`,
    confirmation_code: confirmationCode,
    deactivatedSessions: deauth.deactivatedSessions,
  };
}

export async function readMetaDataDeletionStatus(
  admin: SupabaseClient,
  confirmationCode: string,
): Promise<MetaDataDeletionStatus | null> {
  const clean = confirmationCode.trim();
  if (!clean || clean.length > 128) return null;

  const { data, error } = await admin
    .from("meta_data_deletion_requests")
    .select("confirmation_code, status, created_at, completed_at")
    .eq("confirmation_code", clean)
    .maybeSingle();

  if (error || !data) return null;
  const row = data as {
    confirmation_code: string;
    status: string;
    created_at: string;
    completed_at: string | null;
  };
  return {
    confirmation_code: row.confirmation_code,
    status: row.status,
    requested_at: row.created_at,
    completed_at: row.completed_at,
  };
}
