/**
 * Arquivo forense (`webhook_events_log`) para entregas `meta_social`.
 * Compartilhado entre `/api/v1/webhooks/meta` e `/api/v1/webhooks/meta/[token]`.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";

export function sanitizarHeadersWebhook(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower.startsWith("authorization") || lower === "cookie") return;
    out[key] = value;
  });
  return out;
}

export async function abrirArquivoWebhookMetaSocial(
  admin: SupabaseClient,
  input: {
    organizationId?: string | null;
    channelSessionId?: string | null;
    webhookPathToken?: string | null;
    headers: Headers;
    rawBody: string;
    payload: unknown;
    signatureHeader: string | null;
  },
): Promise<string | null> {
  if (typeof admin?.from !== "function") return null;

  const eventType =
    input.payload && typeof input.payload === "object" && !Array.isArray(input.payload)
      ? typeof (input.payload as { object?: unknown }).object === "string"
        ? (input.payload as { object: string }).object
        : "meta_social"
      : "meta_social";

  try {
    const { data, error } = await admin
      .from("webhook_events_log")
      .insert({
        organization_id: input.organizationId ?? null,
        channel_session_id: input.channelSessionId ?? null,
        provider: "meta_social",
        webhook_path_token: input.webhookPathToken ?? null,
        http_method: "POST",
        headers: sanitizarHeadersWebhook(input.headers),
        raw_body: input.rawBody,
        payload_parsed:
          input.payload && typeof input.payload === "object"
            ? (input.payload as Record<string, unknown>)
            : null,
        signature_header: input.signatureHeader,
        valid_signature: true,
        event_type: eventType,
        external_id: null,
        status: "received",
        attempts: 0,
      })
      .select("id")
      .maybeSingle();

    if (error) {
      logger.warn("[meta_social.webhook] falha ao arquivar em webhook_events_log", {
        error: error.message,
      });
      return null;
    }
    return (data as { id?: string } | null)?.id ?? null;
  } catch (err) {
    logger.warn("[meta_social.webhook] exceção ao arquivar em webhook_events_log", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

export async function fecharArquivoWebhookMetaSocial(
  admin: SupabaseClient,
  logId: string | null,
  input: {
    status: "processed" | "error";
    errorMessage?: string | null;
    organizationId?: string | null;
    channelSessionId?: string | null;
  },
): Promise<void> {
  if (!logId || typeof admin?.from !== "function") return;
  try {
    const patch: Record<string, unknown> = {
      status: input.status,
      processed_at: new Date().toISOString(),
      ...(input.errorMessage ? { error_message: input.errorMessage.slice(0, 500) } : {}),
      ...(input.organizationId ? { organization_id: input.organizationId } : {}),
      ...(input.channelSessionId ? { channel_session_id: input.channelSessionId } : {}),
    };
    await admin.from("webhook_events_log").update(patch).eq("id", logId);
  } catch (err) {
    logger.warn("[meta_social.webhook] falha ao atualizar webhook_events_log", {
      log_id: logId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
