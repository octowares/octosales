/**
 * Normalizador puro de webhooks da Meta para Instagram Direct e Messenger.
 *
 * Aceita `object: "instagram" | "page"`, com eventos em `entry[].messaging[]`
 * (ou `entry[].changes[]` com `field === "messages"`), normalizando:
 *   - mensagens recebidas e ecos de saída (`message.is_echo`)
 *   - postbacks e deleções (`message.is_deleted`)
 *   - atribuição de anúncio (`referral`) e respostas (`reply_to.mid`)
 *   - reações (`reaction`: react / unreact + mapa de emojis da Meta)
 *   - confirmações de entrega (`delivery`) e leitura (`read`)
 */
import { z } from "zod";

export type MetaSocialPlatform = "instagram" | "facebook";

export interface MetaSocialAttachment {
  readonly type: "image" | "video" | "audio" | "sticker" | "document" | "fallback";
  readonly url?: string;
}

export interface MetaSocialLocation {
  readonly latitude: number;
  readonly longitude: number;
}

export interface MetaSocialMessageEvent {
  readonly kind: "message";
  readonly platform: MetaSocialPlatform;
  readonly accountId: string;
  readonly participantId: string;
  readonly externalId: string;
  readonly direction: "inbound" | "outbound";
  readonly text: string | null;
  readonly attachments: readonly MetaSocialAttachment[];
  readonly location: MetaSocialLocation | null;
  readonly referral: Record<string, unknown> | null;
  readonly replyToMid: string | null;
  readonly isDeleted: boolean;
  readonly isUnsupported: boolean;
  readonly sentAt: string;
}

export interface MetaSocialReactionEvent {
  readonly kind: "reaction";
  readonly platform: MetaSocialPlatform;
  readonly accountId: string;
  readonly participantId: string;
  readonly externalId: string;
  readonly targetMid: string;
  readonly direction: "inbound" | "outbound";
  readonly emoji: string | null;
  readonly author: string;
  readonly sentAt: string;
}

export interface MetaSocialDeliveryEvent {
  readonly kind: "delivery";
  readonly platform: MetaSocialPlatform;
  readonly accountId: string;
  readonly participantId: string;
  readonly mids: readonly string[];
  readonly watermark: number | null;
  readonly at: string;
}

export interface MetaSocialReadEvent {
  readonly kind: "read";
  readonly platform: MetaSocialPlatform;
  readonly accountId: string;
  readonly participantId: string;
  readonly watermark: number;
  readonly at: string;
}

export type MetaSocialNormalizedEvent =
  | MetaSocialMessageEvent
  | MetaSocialReactionEvent
  | MetaSocialDeliveryEvent
  | MetaSocialReadEvent;

const NAMED_META_REACTIONS: Record<string, string> = {
  love: "❤️",
  heart: "❤️",
  like: "👍",
  thumbs_up: "👍",
  laugh: "😂",
  haha: "😂",
  smile: "😄",
  wow: "😮",
  sad: "😢",
  angry: "😡",
  dislike: "👎",
};

const participantRefSchema = z.object({ id: z.string().min(1) });

const attachmentSchema = z.object({
  type: z.string().optional(),
  payload: z
    .object({
      url: z.string().optional(),
      sticker_id: z.union([z.string(), z.number()]).optional(),
      coordinates: z
        .object({
          lat: z.number().optional(),
          long: z.number().optional(),
        })
        .optional(),
    })
    .passthrough()
    .optional(),
});

const rawMessageSchema = z
  .object({
    mid: z.string().min(1).optional(),
    text: z.string().optional(),
    is_echo: z.boolean().optional(),
    is_deleted: z.boolean().optional(),
    is_unsupported: z.boolean().optional(),
    sticker_id: z.union([z.string(), z.number()]).optional(),
    attachments: z.array(attachmentSchema).optional(),
    reply_to: z
      .object({
        mid: z.string().optional(),
      })
      .passthrough()
      .optional(),
    referral: z.record(z.string(), z.unknown()).optional(),
    quick_reply: z.object({ payload: z.string().optional() }).optional(),
  })
  .passthrough();

const rawReactionSchema = z
  .object({
    mid: z.string().min(1),
    action: z.enum(["react", "unreact"]).optional(),
    reaction: z.string().optional(),
    emoji: z.string().optional(),
  })
  .passthrough();

const rawPostbackSchema = z
  .object({
    mid: z.string().optional(),
    title: z.string().optional(),
    payload: z.string().optional(),
    referral: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const rawDeliverySchema = z
  .object({
    mids: z.array(z.string()).optional(),
    watermark: z.number().optional(),
  })
  .passthrough();

const rawReadSchema = z
  .object({
    watermark: z.number(),
  })
  .passthrough();

const messagingItemSchema = z
  .object({
    sender: participantRefSchema.optional(),
    recipient: participantRefSchema.optional(),
    timestamp: z.union([z.number(), z.string()]).optional(),
    message: rawMessageSchema.optional(),
    reaction: rawReactionSchema.optional(),
    postback: rawPostbackSchema.optional(),
    delivery: rawDeliverySchema.optional(),
    read: rawReadSchema.optional(),
    referral: z.record(z.string(), z.unknown()).optional(),
  })
  .passthrough();

const entrySchema = z
  .object({
    id: z.string().min(1),
    time: z.union([z.number(), z.string()]).optional(),
    messaging: z.array(messagingItemSchema).optional(),
    changes: z
      .array(
        z.object({
          field: z.string().optional(),
          value: z.unknown().optional(),
        }),
      )
      .optional(),
  })
  .passthrough();

const webhookEnvelopeSchema = z
  .object({
    object: z.enum(["instagram", "page"]),
    entry: z.array(entrySchema).default([]),
  })
  .passthrough();

function toIsoTimestamp(raw: number | string | undefined, fallback?: number | string): string {
  const candidate = raw ?? fallback;
  if (typeof candidate === "number" && Number.isFinite(candidate)) {
    const ms = candidate > 1_000_000_000_000 ? candidate : candidate * 1000;
    return new Date(ms).toISOString();
  }
  if (typeof candidate === "string" && candidate.trim()) {
    const num = Number(candidate);
    if (Number.isFinite(num)) {
      const ms = num > 1_000_000_000_000 ? num : num * 1000;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

function rawTsKey(raw: number | string | undefined, fallback?: number | string): string {
  const val = raw ?? fallback;
  return val !== undefined ? String(val) : String(Date.now());
}

function normalizeAttachmentType(raw: string | undefined, hasStickerId: boolean): MetaSocialAttachment["type"] {
  if (hasStickerId || raw === "sticker") return "sticker";
  switch (raw) {
    case "image":
      return "image";
    case "video":
    case "ig_reel":
    case "reel":
      return "video";
    case "audio":
      return "audio";
    case "file":
    case "document":
      return "document";
    default:
      return raw === "fallback" ? "fallback" : "document";
  }
}

function resolveEmoji(reaction: z.infer<typeof rawReactionSchema>): string | null {
  if (reaction.action === "unreact") return null;
  const direct = reaction.emoji?.trim();
  if (direct) return direct;
  const named = reaction.reaction?.trim().toLowerCase();
  if (named && NAMED_META_REACTIONS[named]) {
    return NAMED_META_REACTIONS[named];
  }
  return reaction.reaction?.trim() || null;
}

function parseMessagingItem(
  item: z.infer<typeof messagingItemSchema>,
  platform: MetaSocialPlatform,
  accountId: string,
  entryTime?: number | string,
): MetaSocialNormalizedEvent | null {
  const senderId = item.sender?.id?.trim();
  const recipientId = item.recipient?.id?.trim();
  const sentAt = toIsoTimestamp(item.timestamp, entryTime);
  const tsKey = rawTsKey(item.timestamp, entryTime);

  if (item.reaction) {
    if (!senderId) return null;
    const isEcho = senderId === accountId;
    const participantId = isEcho ? recipientId : senderId;
    if (!participantId) return null;

    const emoji = resolveEmoji(item.reaction);
    return {
      kind: "reaction",
      platform,
      accountId,
      participantId,
      externalId: `reaction:${item.reaction.mid}:${senderId}:${tsKey}:${emoji || "unreact"}`,
      targetMid: item.reaction.mid,
      direction: isEcho ? "outbound" : "inbound",
      emoji,
      author: senderId,
      sentAt,
    };
  }

  if (item.delivery) {
    if (!senderId) return null;
    const participantId = senderId === accountId ? recipientId : senderId;
    if (!participantId) return null;
    return {
      kind: "delivery",
      platform,
      accountId,
      participantId,
      mids: item.delivery.mids ?? [],
      watermark: typeof item.delivery.watermark === "number" ? item.delivery.watermark : null,
      at: item.delivery.watermark ? toIsoTimestamp(item.delivery.watermark) : sentAt,
    };
  }

  if (item.read) {
    if (!senderId) return null;
    const participantId = senderId === accountId ? recipientId : senderId;
    if (!participantId) return null;
    return {
      kind: "read",
      platform,
      accountId,
      participantId,
      watermark: item.read.watermark,
      at: toIsoTimestamp(item.read.watermark),
    };
  }

  if (item.message) {
    const msg = item.message;
    const isEcho = msg.is_echo === true || (Boolean(senderId) && senderId === accountId);
    const participantId = isEcho ? recipientId : senderId;
    if (!participantId) return null;

    const attachments: MetaSocialAttachment[] = [];
    let location: MetaSocialLocation | null = null;

    for (const att of msg.attachments ?? []) {
      const coords = att.payload?.coordinates;
      if (
        att.type === "location" &&
        typeof coords?.lat === "number" &&
        typeof coords?.long === "number"
      ) {
        location = { latitude: coords.lat, longitude: coords.long };
        continue;
      }
      const hasSticker =
        msg.sticker_id !== undefined || att.payload?.sticker_id !== undefined;
      const url = att.payload?.url?.trim();
      const mappedType = normalizeAttachmentType(att.type, hasSticker);
      if (mappedType === "fallback" && !url) continue;
      attachments.push({
        type: mappedType,
        ...(url ? { url } : {}),
      });
    }

    const externalId = msg.mid ?? `meta:${accountId}:${participantId}:${tsKey}`;
    const text =
      msg.text?.trim() ||
      (msg.is_unsupported ? "[Mensagem não suportada pela plataforma]" : null);

    return {
      kind: "message",
      platform,
      accountId,
      participantId,
      externalId,
      direction: isEcho ? "outbound" : "inbound",
      text,
      attachments,
      location,
      referral: msg.referral ?? item.referral ?? null,
      replyToMid: msg.reply_to?.mid ?? null,
      isDeleted: msg.is_deleted === true,
      isUnsupported: msg.is_unsupported === true,
      sentAt,
    };
  }

  if (item.postback && senderId) {
    const text = item.postback.title?.trim() || item.postback.payload?.trim() || null;
    if (!text) return null;
    return {
      kind: "message",
      platform,
      accountId,
      participantId: senderId,
      externalId: item.postback.mid || `pb:${accountId}:${senderId}:${tsKey}`,
      direction: "inbound",
      text,
      attachments: [],
      location: null,
      referral: item.postback.referral ?? item.referral ?? null,
      replyToMid: null,
      isDeleted: false,
      isUnsupported: false,
      sentAt,
    };
  }

  return null;
}

export function parseMetaSocialWebhook(payload: unknown): MetaSocialNormalizedEvent[] {
  const envelope = webhookEnvelopeSchema.safeParse(payload);
  if (!envelope.success) return [];

  const platform: MetaSocialPlatform =
    envelope.data.object === "instagram" ? "instagram" : "facebook";
  const events: MetaSocialNormalizedEvent[] = [];

  for (const entry of envelope.data.entry) {
    const accountId = entry.id.trim();

    for (const item of entry.messaging ?? []) {
      const normalized = parseMessagingItem(item, platform, accountId, entry.time);
      if (normalized) events.push(normalized);
    }

    for (const change of entry.changes ?? []) {
      if (change.field !== "messages" || !change.value) continue;
      const parsedItem = messagingItemSchema.safeParse(change.value);
      if (!parsedItem.success) continue;
      const normalized = parseMessagingItem(parsedItem.data, platform, accountId, entry.time);
      if (normalized) events.push(normalized);
    }
  }

  return events;
}
