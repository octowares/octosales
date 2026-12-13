/**
 * Ingestão dos eventos normalizados de Meta Social Direct (Instagram DM e Messenger)
 * para contatos, conversas, mensagens, reações e recibos de entrega/leitura.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { audit } from "@/lib/audit";
import { ARCHIVED_AT, queryTolerantToMissingArchived } from "@/lib/channels/archived";
import { extrairAtribuicaoMeta } from "@/lib/channels/atribuicao-de-anuncio-oficial";
import { ehCanalDeConversa } from "@/lib/channels/canais-de-conversa";
import { marcarConversaComMensagem } from "@/lib/channels/marcar-conversa";
import { aplicarEfeitosPosEntrada } from "@/lib/channels/pos-entrada";
import { gravarReacaoDeMensagem } from "@/lib/channels/reacao";
import { contatoDaRedeSocial } from "@/lib/channels/zernio/ingest";
import {
  pausarIaPorAtendimentoManual,
  type FalhaDaPausa,
  type MotivoDaPausaNaoGravada,
} from "@/lib/escalacao/atendimento-manual";
import { estamparAtribuicaoDoContato, metadataDoAnuncio } from "@/lib/leads/atribuicao-de-anuncio";
import { ancoraCtwaDaMensagem } from "@/lib/leads/prova-meta-lead-submitted";
import { logger } from "@/lib/logger";
import { previaDaMensagem } from "@/lib/messaging/previa-da-mensagem";
import { decryptWebhookSecret } from "@/lib/webhooks/secrets";
import type { FetchLike } from "./oauth";
import {
  fetchUserProfileName,
  resolveAndUpgradeContactProfile,
} from "./profile";
import {
  parseMetaSocialWebhook,
  type MetaSocialMessageEvent,
  type MetaSocialNormalizedEvent,
} from "./webhook";

export interface MetaSocialSessionRow {
  readonly id: string;
  readonly organization_id: string;
  readonly provider: string;
  readonly meta_social_account_id: string | null;
  readonly meta_social_token_encrypted: string | null;
  readonly metadata: Record<string, unknown> | null;
  readonly status: string;
}

export interface MetaSocialEventOutcome {
  readonly kind: MetaSocialNormalizedEvent["kind"];
  readonly status: "ingested" | "duplicate" | "ignored" | "unknown_account" | "failed";
  readonly organizationId?: string;
  readonly channelSessionId?: string;
  readonly conversationId?: string;
  readonly messageId?: string;
  readonly reason?: string;
  readonly pausaDaIANaoGravada?: MotivoDaPausaNaoGravada;
}

const JANELA_DO_ECO_CRM_MS = 3 * 60_000;

function mimeDoAnexo(tipo: string | undefined): string | null {
  switch (tipo) {
    case "image":
      return "image/jpeg";
    case "video":
      return "video/mp4";
    case "audio":
      return "audio/ogg";
    default:
      return null;
  }
}

function tipoDaMensagem(ev: MetaSocialMessageEvent): string {
  const first = ev.attachments[0];
  if (first) {
    switch (first.type) {
      case "image":
      case "video":
      case "audio":
      case "sticker":
        return first.type;
      default:
        return "document";
    }
  }
  if (ev.location) return "location";
  return "text";
}

function avisarPausaNaoGravada(falha: FalhaDaPausa): Promise<void> {
  return audit({
    action: "ai.pausa_nao_gravada",
    organizationId: falha.organizationId,
    resourceType: "conversation",
    resourceId: falha.conversationId,
    metadata: {
      canal: falha.canal ?? "meta_social",
      motivo: falha.motivo,
      detalhe: falha.detalhe ?? null,
    },
  });
}

export async function metaDirectSocialSessionByWebhookToken(
  token: string,
): Promise<MetaSocialSessionRow | null> {
  if (!token || token.length < 8) return null;
  const admin = (await import("@/lib/supabase/admin")).createAdminClient();
  const base = () =>
    admin
      .from("channel_sessions")
      .select(
        "id, organization_id, provider, meta_social_account_id, meta_social_token_encrypted, metadata, status",
      )
      .eq("webhook_path_token", token)
      .eq("provider", "meta_social");

  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );
  if (error || !data) return null;
  return data as MetaSocialSessionRow;
}

/**
 * Lookup global (pós-HMAC SHA-256 validado no endpoint `/api/v1/webhooks/meta`)
 * amarrado ao índice único parcial `channel_sessions_meta_social_account_id_ativo_unique`.
 */
export async function sessionByMetaSocialAccountId(
  admin: SupabaseClient,
  accountId: string,
): Promise<MetaSocialSessionRow | null> {
  if (!accountId?.trim()) return null;

  const base = () =>
    admin
      .from("channel_sessions")
      .select(
        "id, organization_id, provider, meta_social_account_id, meta_social_token_encrypted, metadata, status",
      )
      .eq("provider", "meta_social")
      .eq("meta_social_account_id", accountId.trim());

  const { data, error } = await queryTolerantToMissingArchived(
    () => base().is(ARCHIVED_AT, null).maybeSingle(),
    () => base().maybeSingle(),
  );

  if (error) {
    throw new Error(`meta_social_session_lookup_failed: ${error.message}`);
  }
  return (data as MetaSocialSessionRow | null) ?? null;
}

async function resolveSessionForEvent(
  admin: SupabaseClient,
  accountId: string,
  scoped?: { organizationId: string; channelSessionId: string },
): Promise<MetaSocialSessionRow | null> {
  if (scoped) {
    const base = () =>
      admin
        .from("channel_sessions")
        .select(
          "id, organization_id, provider, meta_social_account_id, meta_social_token_encrypted, metadata, status",
        )
        .eq("organization_id", scoped.organizationId)
        .eq("id", scoped.channelSessionId)
        .eq("provider", "meta_social")
        .eq("meta_social_account_id", accountId);

    const { data, error } = await queryTolerantToMissingArchived(
      () => base().is(ARCHIVED_AT, null).maybeSingle(),
      () => base().maybeSingle(),
    );
    if (error) throw new Error(`meta_social_scoped_session_failed: ${error.message}`);
    return (data as MetaSocialSessionRow | null) ?? null;
  }

  return sessionByMetaSocialAccountId(admin, accountId);
}

async function conversaPelaThread(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  participantId: string,
): Promise<{ id: string; contact_id: string } | null> {
  const { data, error } = await admin
    .from("conversations")
    .select("id, contact_id")
    .eq("organization_id", organizationId)
    .eq("channel_session_id", channelSessionId)
    .eq("provider_conversation_id", participantId)
    .maybeSingle();

  if (error && error.code !== "PGRST116") {
    throw new Error(`meta_social_thread_lookup_failed: ${error.message}`);
  }
  const row = data as { id: string; contact_id: string | null } | null;
  return row?.contact_id ? { id: row.id, contact_id: row.contact_id } : null;
}

export async function ehEcoDeEnvioDoCrm(
  admin: SupabaseClient,
  organizationId: string,
  conversationId: string,
  ev: MetaSocialMessageEvent,
): Promise<boolean> {
  if (ev.direction !== "outbound") return false;

  const { data: exactMatch } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("external_id", ev.externalId)
    .limit(1)
    .maybeSingle();

  if (exactMatch) return true;

  const { data: captionRetryMatch } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("conversation_id", conversationId)
    .contains("metadata", { caption_echo_mid: ev.externalId })
    .limit(1)
    .maybeSingle();

  if (captionRetryMatch) return true;

  // Corrida entre resposta HTTP do send (que carimba o external_id) e eco do webhook,
  // e eco da legenda enviada em 2ª chamada por `metaSocialAdapter.send` (mídia + legenda):
  const desde = new Date(Date.now() - JANELA_DO_ECO_CRM_MS).toISOString();
  const { data: recentOutbound } = await admin
    .from("messages")
    .select("id, body, type, external_id, sent_via, metadata")
    .eq("organization_id", organizationId)
    .eq("conversation_id", conversationId)
    .eq("direction", "outbound")
    .in("sent_via", ["user", "ai", "crm", "system", "automation"])
    .gte("created_at", desde)
    .order("created_at", { ascending: false })
    .limit(10);

  if (!Array.isArray(recentOutbound) || recentOutbound.length === 0) return false;

  const ecoTexto = (ev.text ?? "").trim();
  const ecoTipo = tipoDaMensagem(ev);

  for (const row of recentOutbound as Array<{
    id: string;
    body?: string | null;
    type?: string | null;
    external_id?: string | null;
    metadata?: Record<string, unknown> | null;
  }>) {
    const rowMeta =
      row.metadata && typeof row.metadata === "object" && !Array.isArray(row.metadata)
        ? row.metadata
        : {};

    // Eco da legenda de uma mensagem de mídia enviada pelo CRM (mesmo se a
    // corrida acontecer antes de `external_id` da mídia ser gravado).
    if (
      ecoTipo === "text" &&
      ecoTexto.length > 0 &&
      row.type &&
      row.type !== "text" &&
      !rowMeta.caption_echo_mid &&
      (row.body ?? "").trim() === ecoTexto
    ) {
      await admin
        .from("messages")
        .update({
          metadata: { ...rowMeta, caption_echo_mid: ev.externalId },
        })
        .eq("organization_id", organizationId)
        .eq("id", row.id);
      return true;
    }

    if (!row.external_id) {
      const sameMediaType = ecoTipo !== "text" && row.type === ecoTipo;
      const sameText =
        ecoTipo === "text" &&
        row.type === "text" &&
        ecoTexto.length > 0 &&
        (row.body ?? "").trim() === ecoTexto;

      if (sameMediaType || sameText) {
        await admin
          .from("messages")
          .update({ external_id: ev.externalId, status: "sent" })
          .eq("organization_id", organizationId)
          .eq("id", row.id)
          .is("external_id", null);
        return true;
      }
    }
  }

  return false;
}

async function resolveReplyTargetId(
  admin: SupabaseClient,
  organizationId: string,
  channelSessionId: string,
  replyToMid: string | null,
): Promise<string | null> {
  if (!replyToMid) return null;
  const { data } = await admin
    .from("messages")
    .select("id")
    .eq("organization_id", organizationId)
    .eq("channel_session_id", channelSessionId)
    .eq("external_id", replyToMid)
    .limit(1)
    .maybeSingle();
  return (data as { id?: string } | null)?.id ?? null;
}

async function pedirPersistenciaDaMidia(
  admin: SupabaseClient,
  organizationId: string,
  conversationId: string,
  messageId: string,
): Promise<void> {
  const { error } = await admin.rpc(
    "emit_event" as never,
    {
      p_event_type: "media.persist_requested",
      p_entity_kind: "message",
      p_entity_id: messageId,
      p_payload: { message_id: messageId, conversation_id: conversationId },
      p_metadata: { source: "meta_social_webhook" },
      p_organization_id: organizationId,
    } as never,
  );
  if (error) {
    logger.warn("[meta_social.ingest] emit media.persist_requested falhou", {
      message_id: messageId,
      detail: error.message,
    });
  }
}

async function ingestMessageEvent(
  admin: SupabaseClient,
  session: MetaSocialSessionRow,
  ev: MetaSocialMessageEvent,
  opts: { requestId?: string; fetchFn?: FetchLike },
): Promise<MetaSocialEventOutcome> {
  const orgId = session.organization_id;

  if (ev.isDeleted) {
    const { data: revoked } = await admin
      .from("messages")
      .update({ revoked_at: ev.sentAt })
      .eq("organization_id", orgId)
      .eq("channel_session_id", session.id)
      .eq("external_id", ev.externalId)
      .select("id, conversation_id");
    const hit = (revoked as Array<{ id: string; conversation_id: string }> | null)?.[0];
    return hit
      ? {
          kind: "message",
          status: "ingested",
          conversationId: hit.conversation_id,
          messageId: hit.id,
        }
      : { kind: "message", status: "ignored", reason: "deleted_target_not_found" };
  }

  const decryptedToken = session.meta_social_token_encrypted
    ? await decryptWebhookSecret(admin, session.meta_social_token_encrypted)
    : null;

  const existingThread = await conversaPelaThread(
    admin,
    orgId,
    session.id,
    ev.participantId,
  );

  let contactId: string;
  let conversationId: string;
  let contactName: string | null = null;

  if (existingThread) {
    contactId = existingThread.contact_id;
    conversationId = existingThread.id;
    contactName = await resolveAndUpgradeContactProfile({
      admin,
      organizationId: orgId,
      contactId,
      participantId: ev.participantId,
      platform: ev.platform,
      accessToken: decryptedToken,
      fetchFn: opts.fetchFn,
    });
  } else {
    const fetchedProfile = decryptedToken
      ? await fetchUserProfileName({
          userId: ev.participantId,
          platform: ev.platform,
          accessToken: decryptedToken,
          fetchFn: opts.fetchFn,
        })
      : { displayName: null, username: null, avatarUrl: null };

    const socialIdentity = `${ev.platform}:${ev.accountId}:${ev.participantId}`;
    contactId = await contatoDaRedeSocial(
      admin,
      orgId,
      socialIdentity,
      fetchedProfile.displayName,
      { platform: ev.platform, participantId: ev.participantId },
    );

    if (fetchedProfile.displayName || fetchedProfile.avatarUrl) {
      contactName = await resolveAndUpgradeContactProfile({
        admin,
        organizationId: orgId,
        contactId,
        participantId: ev.participantId,
        platform: ev.platform,
        accessToken: decryptedToken,
        fetchFn: opts.fetchFn,
        prefetchedProfile: fetchedProfile,
      });
    }

    const { data: convIdRaw, error: convErr } = await admin.rpc("fn_upsert_wa_conversation", {
      p_org: orgId,
      p_contact: contactId,
      p_session: session.id,
    });
    if (convErr || !convIdRaw) {
      throw new Error(`meta_social_conversation_upsert_failed: ${convErr?.message ?? "empty"}`);
    }
    conversationId = convIdRaw as string;

    const convPatch: Record<string, unknown> = {
      provider_conversation_id: ev.participantId,
    };
    if (ehCanalDeConversa(ev.platform)) {
      convPatch.channel = ev.platform;
    }
    const { error: convUpdateErr } = await admin
      .from("conversations")
      .update(convPatch)
      .eq("organization_id", orgId)
      .eq("id", conversationId);
    if (convUpdateErr) {
      throw new Error(`meta_social_conversation_update_failed: ${convUpdateErr.message}`);
    }
  }

  if (ev.direction === "outbound" && (await ehEcoDeEnvioDoCrm(admin, orgId, conversationId, ev))) {
    return { kind: "message", status: "duplicate", conversationId };
  }

  const msgType = tipoDaMensagem(ev);
  const firstAttachment = ev.attachments[0];
  const atribuicao = ev.direction === "inbound" ? extrairAtribuicaoMeta(ev.referral) : null;
  const replyToMessageId = await resolveReplyTargetId(
    admin,
    orgId,
    session.id,
    ev.replyToMid,
  );

  const { data: insertedRow, error: insertErr } = await admin
    .from("messages")
    .insert({
      organization_id: orgId,
      conversation_id: conversationId,
      contact_id: contactId,
      channel_session_id: session.id,
      external_id: ev.externalId,
      direction: ev.direction,
      sent_via: ev.direction === "outbound" ? "external_device" : "crm",
      status: ev.direction === "outbound" ? "sent" : "delivered",
      type: msgType,
      body: ev.location
        ? `https://maps.google.com/?q=${ev.location.latitude},${ev.location.longitude}`
        : ev.text,
      sent_at: ev.sentAt,
      ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
      ...(firstAttachment?.url
        ? { media_url: firstAttachment.url, media_mime: mimeDoAnexo(firstAttachment.type) }
        : {}),
      metadata: {
        ...(ev.attachments.length > 0 ? { provider_attachments: ev.attachments } : {}),
        ...(ev.location ? { location: ev.location } : {}),
        ...metadataDoAnuncio(atribuicao),
        ...(atribuicao ? ancoraCtwaDaMensagem(atribuicao) : {}),
      },
    })
    .select("id")
    .single();

  if (insertErr) {
    if (insertErr.code === "23505") {
      return { kind: "message", status: "duplicate", conversationId };
    }
    throw new Error(`meta_social_message_insert_failed: ${insertErr.message}`);
  }

  const messageId = (insertedRow as { id: string }).id;
  const preview = previaDaMensagem(ev.text, msgType);

  await marcarConversaComMensagem(admin, {
    organizationId: orgId,
    conversationId,
    direction: ev.direction,
    preview,
    at: ev.sentAt,
    canal: "meta_social",
  });

  if (firstAttachment?.url) {
    await pedirPersistenciaDaMidia(admin, orgId, conversationId, messageId);
  }

  if (atribuicao) {
    await estamparAtribuicaoDoContato(admin, orgId, contactId, atribuicao);
  }

  let pausaDaIANaoGravada: MotivoDaPausaNaoGravada | undefined;
  if (ev.direction === "outbound") {
    await pausarIaPorAtendimentoManual(admin, {
      organizationId: orgId,
      conversationId,
      canal: "meta_social",
      avisar: (falha) => {
        pausaDaIANaoGravada = falha.motivo;
        return avisarPausaNaoGravada(falha);
      },
    });
  } else {
    await aplicarEfeitosPosEntrada(admin, {
      organizationId: orgId,
      contactId,
      conversationId,
      messageId,
      channelSessionId: session.id,
      texto: ev.text ?? "",
      nomeDoContato: contactName,
      requestId: opts.requestId,
      origem: "meta_social",
      canal: ev.platform,
    });
  }

  return {
    kind: "message",
    status: "ingested",
    conversationId,
    messageId,
    ...(pausaDaIANaoGravada ? { pausaDaIANaoGravada } : {}),
  };
}

async function ingestDeliveryOrRead(
  admin: SupabaseClient,
  session: MetaSocialSessionRow,
  ev: Extract<MetaSocialNormalizedEvent, { kind: "delivery" | "read" }>,
): Promise<MetaSocialEventOutcome> {
  const orgId = session.organization_id;

  if (ev.kind === "delivery") {
    if (ev.mids.length > 0) {
      await admin
        .from("messages")
        .update({ status: "delivered", delivered_at: ev.at })
        .eq("organization_id", orgId)
        .eq("channel_session_id", session.id)
        .eq("direction", "outbound")
        .in("external_id", [...ev.mids])
        .is("delivered_at", null);
    }
    return { kind: "delivery", status: "ingested" };
  }

  const thread = await conversaPelaThread(admin, orgId, session.id, ev.participantId);
  if (!thread) {
    return { kind: "read", status: "ignored", reason: "conversa_nao_encontrada" };
  }

  await admin
    .from("messages")
    .update({ status: "read", read_at: ev.at })
    .eq("organization_id", orgId)
    .eq("conversation_id", thread.id)
    .eq("direction", "outbound")
    .lte("sent_at", ev.at)
    .is("read_at", null);

  return { kind: "read", status: "ingested", conversationId: thread.id };
}

export async function ingestMetaSocialPayload(
  admin: SupabaseClient,
  payload: unknown,
  opts: {
    organizationId?: string;
    channelSessionId?: string;
    requestId?: string;
    fetchFn?: FetchLike;
  } = {},
): Promise<{
  readonly processed: number;
  readonly outcomes: MetaSocialEventOutcome[];
}> {
  const events = parseMetaSocialWebhook(payload);
  if (events.length === 0) {
    return { processed: 0, outcomes: [] };
  }

  const scoped =
    opts.organizationId && opts.channelSessionId
      ? { organizationId: opts.organizationId, channelSessionId: opts.channelSessionId }
      : undefined;

  const sessionCache = new Map<string, MetaSocialSessionRow | null>();
  const outcomes: MetaSocialEventOutcome[] = [];

  for (const ev of events) {
    try {
      if (!sessionCache.has(ev.accountId)) {
        sessionCache.set(ev.accountId, await resolveSessionForEvent(admin, ev.accountId, scoped));
      }
      const session = sessionCache.get(ev.accountId) ?? null;
      if (!session) {
        outcomes.push({
          kind: ev.kind,
          status: "unknown_account",
          reason: `account:${ev.accountId}`,
        });
        continue;
      }

      if (ev.kind === "reaction") {
        const outcome = await gravarReacaoDeMensagem(admin, {
          organizationId: session.organization_id,
          channelSessionId: session.id,
          externalId: ev.externalId,
          alvoExternalId: ev.targetMid,
          candidatosDoAlvo: [ev.targetMid],
          sufixoDoAlvo: null,
          emoji: ev.emoji,
          author: ev.author,
          direction: ev.direction,
          sentAt: ev.sentAt,
          sentVia: ev.direction === "outbound" ? "external_device" : null,
          canal: "meta_social",
        });

        outcomes.push({
          kind: "reaction",
          organizationId: session.organization_id,
          channelSessionId: session.id,
          status:
            outcome.status === "gravada" || outcome.status === "removida"
              ? "ingested"
              : outcome.status === "duplicada"
                ? "duplicate"
                : "ignored",
          ...(outcome.status === "gravada" || outcome.status === "removida"
            ? { conversationId: outcome.conversationId }
            : { reason: outcome.status }),
        });
        continue;
      }

      if (ev.kind === "delivery" || ev.kind === "read") {
        const res = await ingestDeliveryOrRead(admin, session, ev);
        outcomes.push({
          ...res,
          organizationId: session.organization_id,
          channelSessionId: session.id,
        });
        continue;
      }

      const res = await ingestMessageEvent(admin, session, ev, opts);
      outcomes.push({
        ...res,
        organizationId: session.organization_id,
        channelSessionId: session.id,
      });
    } catch (err) {
      logger.error("[meta_social.ingest] falha ao processar evento individual", {
        request_id: opts.requestId,
        kind: ev.kind,
        account_id: ev.accountId,
        error: err instanceof Error ? err.message : String(err),
      });
      outcomes.push({
        kind: ev.kind,
        status: "failed",
        reason: err instanceof Error ? err.message.slice(0, 120) : "event_processing_failed",
      });
    }
  }

  return {
    processed: outcomes.filter((o) => o.status === "ingested").length,
    outcomes,
  };
}
