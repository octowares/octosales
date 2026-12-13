/**
 * Persistência das conexões Meta Social Direct (`channel_sessions.provider = 'meta_social'`).
 */
import { randomBytes, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { canalDesativado } from "@/lib/channels/desativado";
import { resolverSaudeDaConexaoRemovida } from "@/lib/channels/health";
import { graphVersion } from "@/lib/graph-version";
import { logger } from "@/lib/logger";
import { decryptWebhookSecret, encryptWebhookSecret } from "@/lib/webhooks/secrets";
import {
  subscribePageWebhooks,
  unsubscribePageWebhooks,
  type AuthorizedMetaAsset,
  type FetchLike,
} from "./oauth";

export interface ConnectedMetaSocialAssetResult {
  readonly sessionId: string;
  readonly platform: "instagram" | "facebook";
  readonly accountId: string;
  readonly displayName: string;
  readonly created: boolean;
  readonly webhookSubscribed: boolean;
}

export interface FailedMetaSocialAssetResult {
  readonly platform: "instagram" | "facebook";
  readonly accountId: string;
  readonly displayName: string;
  readonly motivo: string;
}

export interface DirectSocialChannelRow {
  readonly id: string;
  readonly platform: "instagram" | "facebook";
  readonly accountId: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly pageId: string | null;
  readonly pageName: string | null;
  readonly status: string;
  readonly disabled: boolean;
  readonly webhookSubscribed: boolean;
  readonly createdAt: string;
  readonly lastConnectedAt: string | null;
  readonly lastError: string | null;
}

interface ExistingSessionRow {
  id: string;
  display_name: string | null;
  metadata: Record<string, unknown> | null;
  archived_at?: string | null;
}

function asMeta(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

export async function connectDirectMetaAssets(params: {
  admin: SupabaseClient;
  organizationId: string;
  userId: string;
  fbUserId: string | null;
  assets: readonly AuthorizedMetaAsset[];
  graphVersion?: string;
  fetchFn?: FetchLike;
}): Promise<{
  connected: ConnectedMetaSocialAssetResult[];
  failed: FailedMetaSocialAssetResult[];
}> {
  const { admin, organizationId, fbUserId, assets } = params;
  const ver = params.graphVersion ?? graphVersion();
  const connected: ConnectedMetaSocialAssetResult[] = [];
  const failed: FailedMetaSocialAssetResult[] = [];

  if (assets.length === 0) {
    return { connected, failed };
  }

  const now = new Date().toISOString();
  const pendingAssets: Array<{
    asset: AuthorizedMetaAsset;
    sessionId: string;
    displayName: string;
    created: boolean;
    metaBase: Record<string, unknown>;
  }> = [];

  // 1. Grava/reativa primeiro no banco para respeitar trava de plano (PT402) e
  //    unicidade entre organizações (23505) ANTES de assinar webhooks na Meta.
  for (const asset of assets) {
    const encryptedToken = await encryptWebhookSecret(admin, asset.accessToken);
    if (!encryptedToken) {
      failed.push({
        platform: asset.platform,
        accountId: asset.accountId,
        displayName: asset.displayName,
        motivo: "criptografia_indisponivel",
      });
      continue;
    }

    const base = () =>
      admin
        .from("channel_sessions")
        .select("id, display_name, metadata, archived_at")
        .eq("organization_id", organizationId)
        .eq("provider", "meta_social")
        .eq("meta_social_account_id", asset.accountId);

    const activeRes = await queryTolerantToMissingArchived(
      () => base().is(ARCHIVED_AT, null).maybeSingle(),
      () => base().maybeSingle(),
    );
    let existingRaw: unknown = activeRes.data;
    const lookupError = activeRes.error;

    if (!lookupError && !existingRaw) {
      const archivedLookup = admin
        .from("channel_sessions")
        .select("id, display_name, metadata, archived_at, meta_social_account_id")
        .eq("organization_id", organizationId)
        .eq("provider", "meta_social");
      const withNot =
        typeof (archivedLookup as { not?: unknown }).not === "function"
          ? (archivedLookup as { not: (c: string, op: string, v: null) => typeof archivedLookup }).not(
              ARCHIVED_AT,
              "is",
              null,
            )
          : null;
      if (withNot) {
        const ordered =
          typeof (withNot as { order?: unknown }).order === "function"
            ? (withNot as { order: (c: string, o: { ascending: boolean }) => typeof withNot }).order(
                "created_at",
                { ascending: false },
              )
            : withNot;
        const { data: archivedList } = (await ordered) as {
          data?: Array<ExistingSessionRow & { meta_social_account_id?: string | null }> | null;
        };
        existingRaw =
          (archivedList ?? []).find((r) => r.meta_social_account_id === asset.accountId) ?? null;
      }
    }

    if (lookupError) {
      failed.push({
        platform: asset.platform,
        accountId: asset.accountId,
        displayName: asset.displayName,
        motivo: `consulta_falhou:${lookupError.code ?? "erro"}`,
      });
      continue;
    }

    const existing = existingRaw as ExistingSessionRow | null;
    const prevMeta = asMeta(existing?.metadata);
    const metaBase: Record<string, unknown> = {
      ...prevMeta,
      social_platform: asset.platform,
      porta: "direta",
      meta_page_id: asset.pageId,
      meta_page_name: asset.pageName,
      social_username: asset.username,
      webhook_subscribed: prevMeta.webhook_subscribed === true,
      last_connected_at: now,
    };

    if (existing) {
      const resolvedDisplayName = existing.display_name || asset.displayName;
      const { error: updateErr } = await admin
        .from("channel_sessions")
        .update({
          archived_at: null,
          status: "WORKING",
          display_name: resolvedDisplayName,
          meta_social_token_encrypted: encryptedToken,
          meta_social_fb_user_id: fbUserId,
          metadata: metaBase,
          last_status_change_at: now,
          status_reason: null,
        })
        .eq("organization_id", organizationId)
        .eq("id", existing.id);

      if (updateErr) {
        const motivo =
          updateErr.code === "PT402"
            ? "limite_do_plano_atingido"
            : updateErr.code === "23505"
              ? "conta_em_uso_em_outra_organizacao"
              : `atualizacao_falhou:${updateErr.code ?? "erro"}`;
        failed.push({
          platform: asset.platform,
          accountId: asset.accountId,
          displayName: asset.displayName,
          motivo,
        });
        continue;
      }

      pendingAssets.push({
        asset,
        sessionId: existing.id,
        displayName: resolvedDisplayName,
        created: false,
        metaBase,
      });
      continue;
    }

    const webhookSecretEncrypted = await encryptWebhookSecret(
      admin,
      randomBytes(32).toString("hex"),
    );
    if (!webhookSecretEncrypted) {
      failed.push({
        platform: asset.platform,
        accountId: asset.accountId,
        displayName: asset.displayName,
        motivo: "criptografia_webhook_indisponivel",
      });
      continue;
    }

    const { data: inserted, error: insertErr } = await admin
      .from("channel_sessions")
      .insert({
        organization_id: organizationId,
        provider: "meta_social",
        meta_social_account_id: asset.accountId,
        meta_social_token_encrypted: encryptedToken,
        meta_social_fb_user_id: fbUserId,
        webhook_secret_encrypted: webhookSecretEncrypted,
        display_name: asset.displayName,
        status: "WORKING",
        webhook_path_token: randomUUID().replace(/-/g, ""),
        metadata: metaBase,
        last_status_change_at: now,
        status_reason: null,
      })
      .select("id")
      .single();

    if (insertErr || !inserted) {
      const motivo =
        insertErr?.code === "23505"
          ? "conta_em_uso_em_outra_organizacao"
          : insertErr?.code === "PT402"
            ? "limite_do_plano_atingido"
            : `insercao_falhou:${insertErr?.code ?? "erro"}`;
      failed.push({
        platform: asset.platform,
        accountId: asset.accountId,
        displayName: asset.displayName,
        motivo,
      });
      continue;
    }

    pendingAssets.push({
      asset,
      sessionId: (inserted as { id: string }).id,
      displayName: asset.displayName,
      created: true,
      metaBase,
    });
  }

  // 2. Assina webhooks na Graph API uma única vez por Página só para os ativos persistidos.
  const subscriptionByPageId = new Map<string, { ok: boolean; error?: string }>();
  for (const item of pendingAssets) {
    if (!subscriptionByPageId.has(item.asset.pageId)) {
      const subRes = await subscribePageWebhooks({
        pageId: item.asset.pageId,
        pageAccessToken: item.asset.accessToken,
        graphVersion: ver,
        fetchFn: params.fetchFn,
      });
      subscriptionByPageId.set(item.asset.pageId, subRes);
    }

    const sub = subscriptionByPageId.get(item.asset.pageId) ?? { ok: false };
    const finalMeta: Record<string, unknown> = {
      ...item.metaBase,
      webhook_subscribed: sub.ok,
      ...(sub.ok ? { webhook_subscribed_at: now } : {}),
    };

    if (typeof (admin.from("channel_sessions") as { update?: unknown }).update === "function") {
      await admin
        .from("channel_sessions")
        .update({
          metadata: finalMeta,
          status_reason: sub.ok ? null : sub.error ?? null,
        })
        .eq("organization_id", organizationId)
        .eq("id", item.sessionId);
    }

    connected.push({
      sessionId: item.sessionId,
      platform: item.asset.platform,
      accountId: item.asset.accountId,
      displayName: item.displayName,
      created: item.created,
      webhookSubscribed: sub.ok,
    });
  }

  return { connected, failed };
}

export async function listDirectSocialChannels(
  supabase: SupabaseClient,
  organizationId: string,
): Promise<DirectSocialChannelRow[]> {
  const base = () =>
    supabase
      .from("channel_sessions")
      .select(
        "id, display_name, status, meta_social_account_id, metadata, created_at, last_status_change_at, status_reason",
      )
      .eq("organization_id", organizationId)
      .eq("provider", "meta_social")
      .order("created_at", { ascending: true });

  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null),
    () => base(),
  );

  if (error || !data) {
    if (error) {
      logger.warn("[meta_social.store] falha ao listar canais diretos", {
        organization_id: organizationId,
        error: error.message,
      });
    }
    return [];
  }

  return (data as Array<Record<string, unknown>>).flatMap((row) => {
    const accountId =
      typeof row.meta_social_account_id === "string" ? row.meta_social_account_id : "";
    if (!accountId) return [];
    const meta = asMeta(row.metadata);
    const platform =
      meta.social_platform === "instagram" || meta.social_platform === "facebook"
        ? meta.social_platform
        : "facebook";

    return [
      {
        id: String(row.id),
        platform,
        accountId,
        displayName:
          typeof row.display_name === "string" && row.display_name.trim()
            ? row.display_name
            : accountId,
        username: typeof meta.social_username === "string" ? meta.social_username : null,
        pageId: typeof meta.meta_page_id === "string" ? meta.meta_page_id : null,
        pageName: typeof meta.meta_page_name === "string" ? meta.meta_page_name : null,
        status: typeof row.status === "string" ? row.status : "STOPPED",
        disabled: canalDesativado(meta),
        webhookSubscribed: meta.webhook_subscribed === true,
        createdAt: String(row.created_at ?? ""),
        lastConnectedAt:
          typeof meta.last_connected_at === "string"
            ? meta.last_connected_at
            : typeof row.last_status_change_at === "string"
              ? row.last_status_change_at
              : null,
        lastError: typeof row.status_reason === "string" ? row.status_reason : null,
      } satisfies DirectSocialChannelRow,
    ];
  });
}

async function outraSessaoUsaMesmaPagina(
  admin: SupabaseClient,
  organizationId: string,
  excludeSessionId: string,
  pageId: string,
): Promise<boolean> {
  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, metadata")
      .eq("organization_id", organizationId)
      .eq("provider", "meta_social")
      .neq("id", excludeSessionId);

  const { data } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null),
    () => base(),
  );

  for (const row of (data as Array<{ metadata?: unknown }> | null) ?? []) {
    const meta = asMeta(row.metadata);
    if (meta.meta_page_id === pageId) return true;
  }
  return false;
}

export async function desconectarCanalSocialDiretoNoProvedor(
  admin: SupabaseClient,
  organizationId: string,
  sessionId: string,
  fetchFn?: FetchLike,
): Promise<"desfeito" | "nada_a_desfazer" | "sem_credencial" | "falhou"> {
  const { data, error } = await admin
    .from("channel_sessions")
    .select("id, meta_social_token_encrypted, metadata")
    .eq("organization_id", organizationId)
    .eq("provider", "meta_social")
    .eq("id", sessionId)
    .maybeSingle();

  if (error || !data) return "nada_a_desfazer";

  const row = data as {
    id: string;
    meta_social_token_encrypted?: string | null;
    metadata?: Record<string, unknown> | null;
  };
  const meta = asMeta(row.metadata);
  const pageId =
    typeof meta.meta_page_id === "string" && meta.meta_page_id.trim()
      ? meta.meta_page_id.trim()
      : null;

  if (!pageId) return "nada_a_desfazer";

  const compartilhada = await outraSessaoUsaMesmaPagina(
    admin,
    organizationId,
    sessionId,
    pageId,
  );
  if (compartilhada) return "nada_a_desfazer";

  if (!row.meta_social_token_encrypted) return "sem_credencial";
  const token = await decryptWebhookSecret(admin, row.meta_social_token_encrypted);
  if (!token) return "sem_credencial";

  const res = await unsubscribePageWebhooks({
    pageId,
    pageAccessToken: token,
    graphVersion: graphVersion(),
    fetchFn,
  });
  return res.ok ? "desfeito" : "falhou";
}

export function patchLimpezaSocialDireta(): Record<string, unknown> {
  return {
    waha_session_name: null,
    meta_social_token_encrypted: null,
    webhook_path_token: randomUUID().replace(/-/g, ""),
  };
}

export async function resubscribeDirectSocialChannel(
  admin: SupabaseClient,
  organizationId: string,
  sessionId: string,
  fetchFn?: FetchLike,
): Promise<{ ok: boolean; notFound?: boolean; webhookSubscribed: boolean; error?: string }> {
  const base = () =>
    admin
      .from("channel_sessions")
      .select("id, meta_social_token_encrypted, metadata")
      .eq("organization_id", organizationId)
      .eq("provider", "meta_social")
      .eq("id", sessionId);

  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );

  if (error || !data) {
    return { ok: false, notFound: true, webhookSubscribed: false, error: "canal_nao_encontrado" };
  }

  const row = data as {
    id: string;
    meta_social_token_encrypted?: string | null;
    metadata?: Record<string, unknown> | null;
  };
  const meta = asMeta(row.metadata);
  const pageId =
    typeof meta.meta_page_id === "string" && meta.meta_page_id.trim()
      ? meta.meta_page_id.trim()
      : null;

  if (!pageId || !row.meta_social_token_encrypted) {
    return { ok: false, webhookSubscribed: false, error: "credencial_indisponivel" };
  }

  const token = await decryptWebhookSecret(admin, row.meta_social_token_encrypted);
  if (!token) {
    return { ok: false, webhookSubscribed: false, error: "credencial_indisponivel" };
  }

  const subRes = await subscribePageWebhooks({
    pageId,
    pageAccessToken: token,
    graphVersion: graphVersion(),
    fetchFn,
  });

  const now = new Date().toISOString();
  const sibBase = () =>
    admin
      .from("channel_sessions")
      .select("id, metadata")
      .eq("organization_id", organizationId)
      .eq("provider", "meta_social");
  const { data: siblings } = await queryTolerantToMissingArchived(
    () => sibBase().is(ARCHIVED_AT, null),
    () => sibBase(),
  );

  for (const sib of (siblings as Array<{ id: string; metadata?: unknown }> | null) ?? []) {
    const sibMeta = asMeta(sib.metadata);
    if (sib.id !== sessionId && sibMeta.meta_page_id !== pageId) continue;
    await admin
      .from("channel_sessions")
      .update({
        metadata: {
          ...sibMeta,
          webhook_subscribed: subRes.ok,
          ...(subRes.ok ? { webhook_subscribed_at: now } : {}),
        },
        status_reason: subRes.ok ? null : subRes.error ?? null,
      })
      .eq("organization_id", organizationId)
      .eq("id", sib.id);
  }

  return {
    ok: subRes.ok,
    webhookSubscribed: subRes.ok,
    ...(subRes.error ? { error: subRes.error } : {}),
  };
}

export async function disconnectDirectSocialChannel(
  admin: SupabaseClient,
  organizationId: string,
  sessionId: string,
  fetchFn?: FetchLike,
): Promise<{
  ok: boolean;
  notFound?: boolean;
  unsubscribeStatus: "desfeito" | "nada_a_desfazer" | "sem_credencial" | "falhou";
}> {
  const activeBase = () =>
    admin
      .from("channel_sessions")
      .select("id")
      .eq("organization_id", organizationId)
      .eq("provider", "meta_social")
      .eq("id", sessionId);

  const { data: activeRow, error: lookupErr } = await queryTolerantToMissingArchived(
    () => activeBase().is(ARCHIVED_AT, null).maybeSingle(),
    () => activeBase().maybeSingle(),
  );
  if (lookupErr) {
    return { ok: false, unsubscribeStatus: "nada_a_desfazer" };
  }
  if (!activeRow) {
    return { ok: false, notFound: true, unsubscribeStatus: "nada_a_desfazer" };
  }

  const unsubscribeStatus = await desconectarCanalSocialDiretoNoProvedor(
    admin,
    organizationId,
    sessionId,
    fetchFn,
  );

  const now = new Date().toISOString();
  const { error } = await admin
    .from("channel_sessions")
    .update({
      archived_at: now,
      status: "STOPPED",
      waha_session_name: null,
      meta_social_token_encrypted: null,
      webhook_path_token: randomUUID().replace(/-/g, ""),
      last_status_change_at: now,
    })
    .eq("organization_id", organizationId)
    .eq("provider", "meta_social")
    .eq("id", sessionId);

  if (!error) {
    await resolverSaudeDaConexaoRemovida(admin, {
      id: sessionId,
      organization_id: organizationId,
      status: "STOPPED",
    }).catch(() => undefined);
  }

  return { ok: !error, unsubscribeStatus };
}
