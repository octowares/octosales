/**
 * Adapter de saída direta pela Meta Graph API para Instagram Direct e Messenger.
 *
 * Mantém-se estritamente na fronteira de transporte (`lib/channels/adapters/`):
 * valida credencial por sessão, respeita `beforeSend()`, traduz texto e mídia
 * para `/me/messages` e baixa mídias de CDN com proteção SSRF e limite de tamanho.
 */
import { assertDestinoResolvidoSeguro } from "@/lib/automation/outbound-ip";
import { assertSafeOutboundUrl } from "@/lib/automation/outbound-url";
import { MAX_MEDIA_BYTES, MediaTooLargeError } from "@/lib/messaging/media/types";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { graphBaseUrl } from "../meta/graph-base";
import { DETALHE_NAO_RECEBE } from "../defeito-do-numero";
import { FalhaDeEnvioDoCanal, naturezaDoStatusHttp } from "../falha-de-envio";
import { resolveMetaSocialCreds } from "../social/direct/credentials";
import type {
  ChannelAdapter,
  ChannelHealth,
  ChannelTenantScope,
  OutboundEnvelope,
} from "../types";

const META_RATE_LIMIT_CODES = new Set([4, 17, 32, 613, 80001, 80002, 80004, 80006]);
const ALLOWED_OUTBOUND_KINDS = new Set(["text", "image", "video", "audio", "document"]);

function mapAttachmentType(kind: OutboundEnvelope["kind"]): "image" | "video" | "audio" | "file" {
  switch (kind) {
    case "image":
      return "image";
    case "video":
      return "video";
    case "audio":
      return "audio";
    default:
      return "file";
  }
}

async function postGraphMessage(
  baseUrl: string,
  accessToken: string,
  payload: Record<string, unknown>,
): Promise<{ messageId: string | null }> {
  const res = await fetch(`${baseUrl}/me/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15_000),
  });

  const body = (await res.json().catch(() => ({}))) as {
    message_id?: string;
    error?: { code?: number; message?: string; error_subcode?: number };
  };

  if (!res.ok || body.error) {
    const errorCode = body.error?.code;
    const msg = body.error?.message ?? `http_${res.status}`;
    const isRateLimited =
      res.status === 429 || (errorCode !== undefined && META_RATE_LIMIT_CODES.has(errorCode));

    if (isRateLimited) {
      throw new FalhaDeEnvioDoCanal(
        `meta_social_throttled: ${msg}`,
        "transitoria",
        429,
        "meta_social_throttled",
      );
    }

    const natureza = naturezaDoStatusHttp(res.status);
    throw new FalhaDeEnvioDoCanal(
      `meta_social_${errorCode ?? res.status}: ${msg}`,
      natureza,
      res.status,
      errorCode !== undefined ? String(errorCode) : undefined,
    );
  }

  return { messageId: body.message_id ?? null };
}

export const metaSocialAdapter: ChannelAdapter = {
  provider: "meta_social",

  resolveRecipient(input) {
    return input.isGroup ? null : "provider-thread";
  },

  isConfigured() {
    return true;
  },

  codes: {
    notConfigured: "meta_social_not_configured",
    sendFailed: "meta_social_error",
    unknownError: "meta_social_unknown",
  },

  async checkHealth(
    input: ChannelTenantScope & { sessionRef: string },
  ): Promise<ChannelHealth> {
    const creds = await resolveMetaSocialCreds(createAdminClient(), {
      organizationId: input.organizationId,
      accountId: input.sessionRef,
    });
    if (!creds) {
      return { reachable: true, status: "FAILED", detail: "credencial_indisponivel" };
    }

    try {
      const base = graphBaseUrl(creds.graphVersion);
      const res = await fetch(
        `${base}/${encodeURIComponent(creds.accountId)}?fields=id`,
        {
          headers: { Authorization: `Bearer ${creds.accessToken}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      const body = (await res.json().catch(() => ({}))) as {
        error?: { message?: string; code?: number };
      };
      if (res.status === 401 || res.status === 403 || !res.ok || body.error) {
        return {
          reachable: true,
          status: "FAILED",
          detail: body.error?.message?.slice(0, 200) ?? `http_${res.status}`,
        };
      }
      if (creds.pageId) {
        const subRes = await fetch(
          `${base}/${encodeURIComponent(creds.pageId)}/subscribed_apps?fields=id`,
          {
            headers: { Authorization: `Bearer ${creds.accessToken}` },
            signal: AbortSignal.timeout(8_000),
          },
        ).catch(() => null);
        if (subRes?.ok) {
          const subBody = (await subRes.json().catch(() => ({}))) as { data?: unknown[] };
          if (Array.isArray(subBody.data) && subBody.data.length === 0) {
            return { reachable: true, status: "WORKING", detail: DETALHE_NAO_RECEBE };
          }
        }
      }
      return { reachable: true, status: "WORKING", detail: null };
    } catch (err) {
      return {
        reachable: false,
        status: null,
        detail: (err instanceof Error ? err.message : "erro_desconhecido").slice(0, 200),
      };
    }
  },

  async fetchInboundMedia(input): Promise<{ buffer: Buffer; mime: string }> {
    const url = new URL(input.url);
    assertSafeOutboundUrl(url.toString());
    await assertDestinoResolvidoSeguro(url.hostname);

    const graphOrigin = new URL(graphBaseUrl()).origin;
    const headers: Record<string, string> = {};
    if (url.origin === graphOrigin) {
      const creds = await resolveMetaSocialCreds(createAdminClient(), {
        organizationId: input.organizationId,
        accountId: input.sessionRef,
      });
      if (!creds) throw new Error("meta_social_not_configured: credencial indisponível.");
      headers.Authorization = `Bearer ${creds.accessToken}`;
    }

    const response = await fetch(url.toString(), {
      redirect: "error",
      headers,
      signal: AbortSignal.timeout(20_000),
    });

    if (!response.ok) {
      throw new Error(`Falha ao baixar mídia (HTTP ${response.status}).`);
    }
    if (Number(response.headers.get("content-length") ?? 0) > MAX_MEDIA_BYTES) {
      await response.body?.cancel();
      throw new MediaTooLargeError();
    }

    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = response.body?.getReader();
    if (!reader) throw new Error("A mídia retornou um corpo vazio.");

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_MEDIA_BYTES) {
          await reader.cancel();
          throw new MediaTooLargeError();
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }

    return {
      buffer: Buffer.concat(chunks),
      mime:
        response.headers.get("content-type")?.split(";")[0]?.trim() ||
        input.hintMime ||
        "application/octet-stream",
    };
  },

  async sendTemplate() {
    throw new Error("Esta rede não usa modelos de WhatsApp.");
  },

  async send(envelope: OutboundEnvelope): Promise<{ externalId: string | null }> {
    if (!envelope.providerConversationId) {
      throw new FalhaDeEnvioDoCanal(
        "Aguarde uma mensagem do cliente para responder nesta rede.",
        "permanente",
      );
    }
    if (!ALLOWED_OUTBOUND_KINDS.has(envelope.kind)) {
      throw new FalhaDeEnvioDoCanal(
        "Este tipo de mensagem ainda não é suportado nesta rede.",
        "permanente",
      );
    }
    const textBody = (envelope.body ?? "").trim();
    if (!envelope.media && !textBody) {
      throw new FalhaDeEnvioDoCanal(
        "Mensagem vazia não pode ser enviada.",
        "permanente",
      );
    }

    const creds = await resolveMetaSocialCreds(createAdminClient(), {
      organizationId: envelope.organizationId,
      accountId: envelope.sessionRef,
    });
    if (!creds) {
      throw new FalhaDeEnvioDoCanal(
        "meta_social_not_configured: Reconecte esta conta em Redes sociais.",
        "permanente",
      );
    }

    await envelope.beforeSend?.();

    const base = graphBaseUrl(creds.graphVersion);
    const recipient = { id: envelope.providerConversationId };

    if (envelope.media && envelope.kind !== "text") {
      const sent = await postGraphMessage(base, creds.accessToken, {
        messaging_type: "RESPONSE",
        recipient,
        message: {
          attachment: {
            type: mapAttachmentType(envelope.kind),
            payload: {
              url: envelope.media.url,
              is_reusable: true,
            },
          },
        },
      });

      const caption = envelope.media.caption?.trim();
      if (caption) {
        await postGraphMessage(base, creds.accessToken, {
          messaging_type: "RESPONSE",
          recipient,
          message: { text: caption },
        }).catch((err) => {
          logger.warn("[meta_social.adapter] falha ao enviar legenda após mídia", {
            organization_id: envelope.organizationId,
            session_ref: envelope.sessionRef,
            media_message_id: sent.messageId,
            error: err instanceof Error ? err.message : String(err),
          });
        });
      }

      return { externalId: sent.messageId };
    }

    const sent = await postGraphMessage(base, creds.accessToken, {
      messaging_type: "RESPONSE",
      recipient,
      message: { text: textBody },
    });

    return { externalId: sent.messageId };
  },
};
