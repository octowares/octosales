/**
 * OAuth 2.0 + Graph API asset discovery para Meta Social Direct
 * (Facebook Messenger Pages + Instagram Professional Accounts).
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { graphBaseUrl } from "@/lib/channels/meta/graph-base";
import { logger } from "@/lib/logger";
import type { MetaSocialDirectConfig } from "./config";

export const NOME_DO_VINCULO_SOCIAL = "meta_social_oauth_bind";
export const META_SOCIAL_STATE_TTL_MS = 10 * 60 * 1000;

const TAMANHO_MINIMO_SEGREDO = 16;

export const META_SOCIAL_SCOPES = [
  "pages_messaging",
  "instagram_manage_messages",
  "pages_show_list",
  "instagram_basic",
  "pages_manage_metadata",
] as const;

export const PAGE_WEBHOOK_SUBSCRIBED_FIELDS = [
  "messages",
  "messaging_postbacks",
  "messaging_optins",
  "message_deliveries",
  "message_reads",
  "message_echoes",
  "message_reactions",
] as const;

export interface EstadoOAuthSocial {
  readonly organizationId: string;
  readonly userId: string;
  readonly authSessionId?: string;
  readonly platform?: "instagram" | "facebook";
  readonly nonce: string;
  readonly expiraEmMs: number;
}

export interface AuthorizedMetaAsset {
  readonly platform: "instagram" | "facebook";
  readonly accountId: string;
  readonly displayName: string;
  readonly username: string | null;
  readonly pageId: string;
  readonly pageName: string;
  readonly accessToken: string;
}

export interface DiscoveredMetaAssets {
  readonly fbUserId: string | null;
  readonly assets: AuthorizedMetaAsset[];
}

const statePayloadSchema = z.object({
  organizationId: z.string().min(1),
  userId: z.string().min(1),
  authSessionId: z.string().min(1).optional(),
  platform: z.enum(["instagram", "facebook"]).optional(),
  nonce: z.string().min(8),
  expiraEmMs: z.number().finite().positive(),
});

function exigirSegredo(segredo: string): string {
  const s = segredo?.trim() ?? "";
  if (s.length < TAMANHO_MINIMO_SEGREDO) {
    throw new Error(
      "Segredo ausente ou curto demais para assinar o estado OAuth da Meta.",
    );
  }
  return s;
}

function hmacHex(payload: string, segredo: string): string {
  return createHmac("sha256", segredo).update(payload, "utf8").digest("hex");
}

function hmacIgual(aHex: string, bHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(aHex) || !/^[0-9a-f]{64}$/i.test(bHex)) {
    return false;
  }
  const a = Buffer.from(aHex.toLowerCase(), "hex");
  const b = Buffer.from(bHex.toLowerCase(), "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function emitirEstadoSocial(
  dados: {
    organizationId: string;
    userId: string;
    authSessionId?: string;
    platform?: "instagram" | "facebook";
  },
  opcoes: {
    segredo: string;
    agora: Date;
    nonce?: string;
    validadeMs?: number;
  },
): string {
  const segredo = exigirSegredo(opcoes.segredo);
  const organizationId = dados.organizationId.trim();
  const userId = dados.userId.trim();
  if (!organizationId || !userId) {
    throw new Error("organizationId e userId são obrigatórios no state OAuth.");
  }

  const nonce = opcoes.nonce?.trim() || randomBytes(16).toString("hex");
  const payload = {
    organizationId,
    userId,
    ...(dados.authSessionId ? { authSessionId: dados.authSessionId } : {}),
    ...(dados.platform ? { platform: dados.platform } : {}),
    nonce,
    expiraEmMs: opcoes.agora.getTime() + (opcoes.validadeMs ?? META_SOCIAL_STATE_TTL_MS),
  };

  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = hmacHex(b64, segredo);
  return `${b64}.${sig}`;
}

export function verificarEstadoSocial(
  state: string | null | undefined,
  opcoes: { segredo: string; agora: Date },
): EstadoOAuthSocial | null {
  if (!state) return null;
  const s = opcoes.segredo?.trim() ?? "";
  if (s.length < TAMANHO_MINIMO_SEGREDO) return null;

  const dot = state.indexOf(".");
  if (dot <= 0 || dot >= state.length - 1) return null;

  const b64 = state.slice(0, dot);
  const sigHex = state.slice(dot + 1);
  const expectedHex = hmacHex(b64, s);
  if (!hmacIgual(sigHex, expectedHex)) return null;

  let decoded: unknown;
  try {
    decoded = JSON.parse(Buffer.from(b64, "base64url").toString("utf8"));
  } catch {
    return null;
  }

  const parsed = statePayloadSchema.safeParse(decoded);
  if (!parsed.success) return null;
  if (parsed.data.expiraEmMs <= opcoes.agora.getTime()) return null;

  return parsed.data;
}

export function assinarVinculoSocial(nonce: string, segredo: string): string {
  const key = exigirSegredo(segredo);
  const cleanNonce = nonce.trim();
  if (!cleanNonce) throw new Error("Nonce obrigatório para vínculo OAuth.");
  return `${cleanNonce}.${hmacHex(`bind:${cleanNonce}`, key)}`;
}

export function vinculoSocialConfere(
  cookieValor: string | null | undefined,
  nonce: string,
  segredo: string,
): boolean {
  if (!cookieValor || !nonce) return false;
  const key = segredo?.trim() ?? "";
  if (key.length < TAMANHO_MINIMO_SEGREDO) return false;

  const dot = cookieValor.indexOf(".");
  if (dot <= 0) return false;

  const cookieNonce = cookieValor.slice(0, dot);
  const sigHex = cookieValor.slice(dot + 1);
  if (cookieNonce !== nonce) return false;

  const expectedHex = hmacHex(`bind:${nonce}`, key);
  return hmacIgual(sigHex, expectedHex);
}

export function opcoesCookieVinculoSocial(secure?: boolean) {
  const isSecure =
    secure ??
    (process.env.NEXT_PUBLIC_APP_URL
      ? process.env.NEXT_PUBLIC_APP_URL.startsWith("https://")
      : process.env.NODE_ENV === "production");
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecure,
    path: "/",
    maxAge: 600,
  };
}

export function buildMetaSocialAuthUrl(params: {
  appId: string;
  configId: string | null;
  redirectUri: string;
  state: string;
  graphVersion: string;
}): string {
  const url = new URL(`https://www.facebook.com/${params.graphVersion}/dialog/oauth`);
  url.searchParams.set("client_id", params.appId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("state", params.state);
  url.searchParams.set("response_type", "code");

  if (params.configId) {
    // Facebook Login for Business: config_id define permissões/assets e não
    // deve ser misturado com `scope` manual.
    url.searchParams.set("config_id", params.configId);
    url.searchParams.set("override_default_response_type", "true");
  } else {
    url.searchParams.set("scope", META_SOCIAL_SCOPES.join(","));
  }

  return url.toString();
}

export type FetchLike = typeof fetch;

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  token_type: z.string().optional(),
  expires_in: z.number().optional(),
});

async function lerErroMetaGraph(res: Response): Promise<string> {
  const text = await res.text().catch(() => "");
  try {
    const json = JSON.parse(text) as { error?: { message?: string; code?: number } };
    if (json.error?.message) return json.error.message;
  } catch {
    // mantém texto truncado
  }
  return text.slice(0, 200) || `HTTP ${res.status}`;
}

export async function exchangeCodeForLongLivedToken(params: {
  code: string;
  config: MetaSocialDirectConfig;
  fetchFn?: FetchLike;
}): Promise<string> {
  const fetchFn = params.fetchFn ?? fetch;
  const base = graphBaseUrl(params.config.graphVersion);

  const step1Url = new URL(`${base}/oauth/access_token`);
  step1Url.searchParams.set("client_id", params.config.appId);
  step1Url.searchParams.set("client_secret", params.config.appSecret);
  step1Url.searchParams.set("redirect_uri", params.config.redirectUri);
  step1Url.searchParams.set("code", params.code);

  const step1Res = await fetchFn(step1Url.toString(), {
    method: "GET",
    signal: AbortSignal.timeout(10_000),
  });
  if (!step1Res.ok) {
    const detalhe = await lerErroMetaGraph(step1Res);
    throw new Error(`meta_token_exchange_failed: ${detalhe}`);
  }
  const step1Parsed = tokenResponseSchema.safeParse(await step1Res.json());
  if (!step1Parsed.success) {
    throw new Error("meta_token_exchange_failed: resposta sem access_token");
  }
  const shortToken = step1Parsed.data.access_token;

  const step2Url = new URL(`${base}/oauth/access_token`);
  step2Url.searchParams.set("grant_type", "fb_exchange_token");
  step2Url.searchParams.set("client_id", params.config.appId);
  step2Url.searchParams.set("client_secret", params.config.appSecret);
  step2Url.searchParams.set("fb_exchange_token", shortToken);

  try {
    const step2Res = await fetchFn(step2Url.toString(), {
      method: "GET",
      signal: AbortSignal.timeout(10_000),
    });
    if (!step2Res.ok) {
      logger.warn("[meta_social.oauth] troca para token longo falhou; mantendo token da etapa 1", {
        status: step2Res.status,
      });
      return shortToken;
    }
    const step2Parsed = tokenResponseSchema.safeParse(await step2Res.json());
    return step2Parsed.success ? step2Parsed.data.access_token : shortToken;
  } catch (err) {
    logger.warn("[meta_social.oauth] exceção na troca para token longo; mantendo token curto", {
      error: err instanceof Error ? err.message : String(err),
    });
    return shortToken;
  }
}

const igAccountSchema = z.object({
  id: z.string().min(1),
  username: z.string().optional(),
  name: z.string().optional(),
});

const fbPageItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  access_token: z.string().optional(),
  instagram_business_account: igAccountSchema.optional().nullable(),
});

const accountsPageSchema = z.object({
  data: z.array(fbPageItemSchema).default([]),
  paging: z
    .object({
      next: z.string().optional(),
    })
    .optional(),
});

function mesmoHostDaGraph(candidate: string, base: string): boolean {
  try {
    return new URL(candidate).origin === new URL(base).origin;
  } catch {
    return false;
  }
}

async function fetchFbUserId(
  base: string,
  userAccessToken: string,
  fetchFn: FetchLike,
): Promise<string | null> {
  try {
    const res = await fetchFn(`${base}/me?fields=id`, {
      method: "GET",
      headers: { Authorization: `Bearer ${userAccessToken}` },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { id?: unknown };
    return typeof json.id === "string" && json.id.trim() ? json.id.trim() : null;
  } catch {
    return null;
  }
}

export async function fetchAuthorizedMetaAssets(params: {
  userAccessToken: string;
  graphVersion: string;
  fetchFn?: FetchLike;
}): Promise<DiscoveredMetaAssets> {
  const fetchFn = params.fetchFn ?? fetch;
  const base = graphBaseUrl(params.graphVersion);

  const [fbUserId, firstPageRes] = await Promise.all([
    fetchFbUserId(base, params.userAccessToken, fetchFn),
    fetchFn(
      `${base}/me/accounts?fields=id,name,access_token,instagram_business_account{id,username,name}&limit=100`,
      {
        method: "GET",
        headers: { Authorization: `Bearer ${params.userAccessToken}` },
        signal: AbortSignal.timeout(10_000),
      },
    ),
  ]);

  if (!firstPageRes.ok) {
    const detalhe = await lerErroMetaGraph(firstPageRes);
    throw new Error(`meta_accounts_fetch_failed: ${detalhe}`);
  }

  const assets: AuthorizedMetaAsset[] = [];
  const seenAccountKeys = new Set<string>();

  const coletar = (parsed: z.infer<typeof accountsPageSchema>) => {
    for (const page of parsed.data) {
      const pageToken = page.access_token?.trim();
      if (!pageToken) continue;

      const pageName = page.name?.trim() || `Página ${page.id}`;
      const fbKey = `facebook:${page.id}`;
      if (!seenAccountKeys.has(fbKey)) {
        seenAccountKeys.add(fbKey);
        assets.push({
          platform: "facebook",
          accountId: page.id,
          displayName: pageName,
          username: null,
          pageId: page.id,
          pageName,
          accessToken: pageToken,
        });
      }

      const ig = page.instagram_business_account;
      if (ig?.id) {
        const igKey = `instagram:${ig.id}`;
        if (!seenAccountKeys.has(igKey)) {
          seenAccountKeys.add(igKey);
          const cleanUser = ig.username?.trim() || null;
          assets.push({
            platform: "instagram",
            accountId: ig.id,
            displayName: cleanUser ? `@${cleanUser}` : ig.name?.trim() || pageName,
            username: cleanUser,
            pageId: page.id,
            pageName,
            accessToken: pageToken,
          });
        }
      }
    }
  };

  const firstParsed = accountsPageSchema.safeParse(await firstPageRes.json());
  if (!firstParsed.success) {
    throw new Error("meta_accounts_fetch_failed: resposta inesperada da Graph API");
  }
  let currentPayload = firstParsed.data;
  coletar(currentPayload);

  let nextUrl = currentPayload.paging?.next;
  let hops = 0;
  while (nextUrl && hops < 5 && mesmoHostDaGraph(nextUrl, base)) {
    hops += 1;
    const nextRes = await fetchFn(nextUrl, {
      method: "GET",
      headers: { Authorization: `Bearer ${params.userAccessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!nextRes.ok) break;
    const nextParsed = accountsPageSchema.safeParse(await nextRes.json());
    if (!nextParsed.success) break;
    currentPayload = nextParsed.data;
    coletar(currentPayload);
    nextUrl = currentPayload.paging?.next;
  }

  return { fbUserId, assets };
}

export async function subscribePageWebhooks(params: {
  pageId: string;
  pageAccessToken: string;
  graphVersion: string;
  fetchFn?: FetchLike;
}): Promise<{ ok: boolean; error?: string }> {
  const fetchFn = params.fetchFn ?? fetch;
  const base = graphBaseUrl(params.graphVersion);
  try {
    const res = await fetchFn(
      `${base}/${encodeURIComponent(params.pageId)}/subscribed_apps`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${params.pageAccessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          subscribed_fields: [...PAGE_WEBHOOK_SUBSCRIBED_FIELDS],
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    if (!res.ok) {
      const msg = await lerErroMetaGraph(res);
      logger.warn("[meta_social.oauth] subscribed_apps falhou", {
        page_id: params.pageId,
        error: msg,
      });
      return { ok: false, error: msg };
    }
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn("[meta_social.oauth] exceção em subscribed_apps", {
      page_id: params.pageId,
      error: msg,
    });
    return { ok: false, error: msg };
  }
}

export async function unsubscribePageWebhooks(params: {
  pageId: string;
  pageAccessToken: string;
  graphVersion: string;
  fetchFn?: FetchLike;
}): Promise<{ ok: boolean; error?: string }> {
  const fetchFn = params.fetchFn ?? fetch;
  const base = graphBaseUrl(params.graphVersion);
  try {
    const res = await fetchFn(
      `${base}/${encodeURIComponent(params.pageId)}/subscribed_apps`,
      {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${params.pageAccessToken}`,
        },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (!res.ok) {
      const msg = await lerErroMetaGraph(res);
      logger.warn("[meta_social.oauth] DELETE subscribed_apps falhou", {
        page_id: params.pageId,
        error: msg,
      });
      return { ok: false, error: msg };
    }
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn("[meta_social.oauth] exceção em DELETE subscribed_apps", {
      page_id: params.pageId,
      error: msg,
    });
    return { ok: false, error: msg };
  }
}
