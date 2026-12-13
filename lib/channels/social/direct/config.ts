/**
 * Configuração do OAuth direto da Meta (Instagram Direct + Facebook Messenger).
 *
 * Precedência (idêntica a `lib/channels/meta/app.ts` e `lib/agenda/google/config.ts`):
 * banco (`platform_meta_app`) primeiro quando existir; `.env` como piso de rollback.
 * Nunca lança: devolve diagnóstico explícito de campos ausentes.
 */
import { env } from "@/lib/env";
import { appDaMetaComOrigem } from "@/lib/channels/meta/app";
import { graphVersion } from "@/lib/graph-version";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";

export interface MetaSocialDirectConfig {
  readonly appId: string;
  readonly appSecret: string;
  readonly configId: string | null;
  readonly redirectUri: string;
  readonly graphVersion: string;
  readonly verifyToken: string | null;
}

export type MetaSocialDirectConfigResult =
  | { readonly ok: true; readonly config: MetaSocialDirectConfig }
  | {
      readonly ok: false;
      readonly faltando: readonly string[];
      readonly redirectUri: string;
    };

function texto(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

function redirectPadrao(): string {
  const base = (texto(env.META_WEBHOOK_BASE_URL) || texto(env.NEXT_PUBLIC_APP_URL)).replace(
    /\/+$/,
    "",
  );
  return base ? `${base}/api/v1/channels/social/direct/callback` : "";
}

async function lerCamposPublicosDoAppNoBanco(): Promise<{
  appId: string | null;
  configId: string | null;
}> {
  try {
    const { data, error } = await createAdminClient()
      .from("platform_meta_app")
      .select("app_id, config_id")
      .eq("id", 1)
      .abortSignal(new AbortController().signal)
      .maybeSingle();

    if (error || !data) return { appId: null, configId: null };
    const row = data as {
      app_id?: string | null;
      config_id?: string | null;
    };
    return {
      appId: texto(row.app_id) || null,
      configId: texto(row.config_id) || null,
    };
  } catch (err) {
    logger.warn("[meta_social.config] leitura de platform_meta_app falhou; usando .env", {
      error: err instanceof Error ? err.message : String(err),
    });
    return { appId: null, configId: null };
  }
}

export async function lerConfigMetaSocialDirect(): Promise<MetaSocialDirectConfigResult> {
  const appCreds = await appDaMetaComOrigem();
  // Só lê app_id/config_id do banco quando o par cifrado do banco está em vigor
  // (decifrou com sucesso) — nunca mistura app_id do banco com app_secret do .env.
  const usarBanco = appCreds.origem === "banco";
  const dbPublic = usarBanco
    ? await lerCamposPublicosDoAppNoBanco()
    : { appId: null, configId: null };

  const envAppId = texto(process.env.META_APP_ID) || texto(env.META_APP_ID);
  const envConfigId = texto(process.env.META_OAUTH_CONFIG_ID) || texto(env.META_OAUTH_CONFIG_ID);
  const envRedirectUri =
    texto(process.env.META_OAUTH_REDIRECT_URI) || texto(env.META_OAUTH_REDIRECT_URI);
  const envVerifyToken = texto(process.env.META_WEBHOOK_SECRET) || texto(env.META_WEBHOOK_SECRET);

  const appId = usarBanco ? dbPublic.appId || envAppId : envAppId;
  const appSecret = texto(appCreds.appSecret) || texto(process.env.META_APP_SECRET);
  const configId = usarBanco ? dbPublic.configId || envConfigId || null : envConfigId || null;
  const redirectUri = envRedirectUri || redirectPadrao();
  const verifyToken = texto(appCreds.verifyToken) || envVerifyToken || null;

  const faltando: string[] = [];
  if (!appId) faltando.push("META_APP_ID");
  if (!appSecret) faltando.push("META_APP_SECRET");
  if (!redirectUri) faltando.push("META_OAUTH_REDIRECT_URI");

  if (faltando.length > 0) {
    return { ok: false, faltando, redirectUri };
  }

  return {
    ok: true,
    config: {
      appId,
      appSecret,
      configId,
      redirectUri,
      graphVersion: graphVersion(),
      verifyToken,
    },
  };
}

export async function metaSocialDirectConfigStatus(): Promise<{
  readonly configurada: boolean;
  readonly faltando: readonly string[];
  readonly redirectUri: string;
}> {
  const res = await lerConfigMetaSocialDirect();
  if (res.ok) {
    return {
      configurada: true,
      faltando: [],
      redirectUri: res.config.redirectUri,
    };
  }
  return {
    configurada: false,
    faltando: res.faltando,
    redirectUri: res.redirectUri,
  };
}
