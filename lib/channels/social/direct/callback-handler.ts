/**
 * Handler compartilhado do retorno OAuth da Meta (`/api/v1/channels/social/direct/callback`
 * e `/integrations/callback` — o alias curto usado na URL do ngrok / Meta App).
 *
 * A ordem dos passos é contrato de segurança:
 *   1. Cancelamento explícito (`error` na query) antes de tudo;
 *   2. Verificação HMAC + expiração do `state`;
 *   3. Verificação do cookie SameSite=Lax vinculado ao nonce;
 *   4. Bloqueio de escrita em modo suporte read-only (`supportCallbackWriteAllowed`);
 *   5. Queima atômica do nonce em `meta_social_oauth_nonces` ANTES da troca do `code`;
 *   6. Troca do `code` por token longo + descoberta das Páginas e contas Instagram;
 *   7. Criptografia dos tokens e assinatura dos webhooks das Páginas conectadas;
 *   8. Auditoria e retorno pela página-ponte `SameSite=Strict`-safe.
 */
import type { NextRequest } from "next/server";
import { audit } from "@/lib/audit";
import { respostaDePonte } from "@/lib/auth/ponte-de-volta";
import { safeNext } from "@/lib/auth/safe-next";
import { marcaDaSaida } from "@/lib/branding/saida";
import { env } from "@/lib/env";
import { supportCallbackWriteAllowed } from "@/lib/impersonate/support";
import { logger } from "@/lib/logger";
import { createAdminClient } from "@/lib/supabase/admin";
import { cookieSecure } from "@/lib/supabase/cookie-secure";
import { lerConfigMetaSocialDirect } from "./config";
import {
  exchangeCodeForLongLivedToken,
  fetchAuthorizedMetaAssets,
  NOME_DO_VINCULO_SOCIAL,
  verificarEstadoSocial,
  vinculoSocialConfere,
  type FetchLike,
} from "./oauth";
import { connectDirectMetaAssets } from "./store";

async function respostaVoltandoParaConexoes(
  req: NextRequest,
  query: string,
  mensagem: string,
): Promise<Response> {
  const destino = safeNext(`/app/connections?aba=sociais&${query}`, "/app/connections");
  const marca = (await marcaDaSaida(null)).nome;
  const ponte = respostaDePonte(destino, marca, mensagem);

  const headers = new Headers(ponte.headers);
  const secureFlag = cookieSecure() ? "; Secure" : "";
  headers.append(
    "Set-Cookie",
    `${NOME_DO_VINCULO_SOCIAL}=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax${secureFlag}`,
  );

  return new Response(ponte.body, {
    status: ponte.status,
    headers,
  });
}

export async function handleMetaSocialOAuthCallback(
  req: NextRequest,
  opts: { fetchFn?: FetchLike } = {},
): Promise<Response> {
  const sp = req.nextUrl.searchParams;
  const oauthError = sp.get("error");
  if (oauthError) {
    return respostaVoltandoParaConexoes(
      req,
      "erro=autorizacao_cancelada",
      "Voltando para as conexões…",
    );
  }

  const code = sp.get("code")?.trim();
  const state = sp.get("state")?.trim();
  if (!code || !state) {
    return respostaVoltandoParaConexoes(
      req,
      "erro=retorno_incompleto",
      "Retorno da Meta incompleto. Voltando para as conexões…",
    );
  }

  const cfgRes = await lerConfigMetaSocialDirect();
  if (!cfgRes.ok) {
    return respostaVoltandoParaConexoes(
      req,
      "erro=app_meta_nao_configurado",
      "Aplicativo da Meta não configurado. Voltando para as conexões…",
    );
  }

  const segredoEstado = env.INTERNAL_SECRET?.trim() || cfgRes.config.appSecret;
  const estado = verificarEstadoSocial(state, {
    segredo: segredoEstado,
    agora: new Date(),
  });
  if (!estado) {
    return respostaVoltandoParaConexoes(
      req,
      "erro=estado_invalido",
      "Sessão de autorização expirada. Voltando para as conexões…",
    );
  }

  const cookieVinculo = req.cookies.get(NOME_DO_VINCULO_SOCIAL)?.value;
  if (!vinculoSocialConfere(cookieVinculo, estado.nonce, segredoEstado)) {
    return respostaVoltandoParaConexoes(
      req,
      "erro=sessao_nao_conferida",
      "Não foi possível confirmar a origem do retorno. Voltando para as conexões…",
    );
  }

  const permitida = await supportCallbackWriteAllowed(
    estado.organizationId,
    estado.userId,
    estado.authSessionId,
  );
  if (!permitida) {
    return respostaVoltandoParaConexoes(
      req,
      "erro=modo_suporte_leitura",
      "Acesso em modo suporte somente leitura. Voltando para as conexões…",
    );
  }

  const admin = createAdminClient();

  const { error: nonceErr } = await admin.from("meta_social_oauth_nonces").insert({
    nonce: estado.nonce,
    organization_id: estado.organizationId,
    user_id: estado.userId,
    expira_em: new Date(estado.expiraEmMs).toISOString(),
  });

  if (nonceErr) {
    await audit({
      action: "channel.social_direct_oauth_failed",
      organizationId: estado.organizationId,
      actorUserId: estado.userId,
      metadata: {
        reason: nonceErr.code === "23505" ? "state_reutilizado" : "nonce_indisponivel",
      },
    });
    return respostaVoltandoParaConexoes(
      req,
      "erro=estado_reutilizado",
      "Solicitação já processada. Voltando para as conexões…",
    );
  }

  let longLivedToken: string;
  try {
    longLivedToken = await exchangeCodeForLongLivedToken({
      code,
      config: cfgRes.config,
      fetchFn: opts.fetchFn,
    });
  } catch (err) {
    const detalhe = err instanceof Error ? err.message : String(err);
    logger.warn("[meta_social.callback] troca de código falhou", {
      organization_id: estado.organizationId,
      error: detalhe,
    });
    await audit({
      action: "channel.social_direct_oauth_failed",
      organizationId: estado.organizationId,
      actorUserId: estado.userId,
      metadata: { reason: "token_exchange_failed" },
    });
    return respostaVoltandoParaConexoes(
      req,
      "erro=troca_de_codigo_falhou",
      "Não foi possível concluir a autorização na Meta. Voltando…",
    );
  }

  let discovered;
  try {
    discovered = await fetchAuthorizedMetaAssets({
      userAccessToken: longLivedToken,
      graphVersion: cfgRes.config.graphVersion,
      fetchFn: opts.fetchFn,
    });
  } catch (err) {
    const detalhe = err instanceof Error ? err.message : String(err);
    logger.warn("[meta_social.callback] busca de páginas/contas falhou", {
      organization_id: estado.organizationId,
      error: detalhe,
    });
    await audit({
      action: "channel.social_direct_oauth_failed",
      organizationId: estado.organizationId,
      actorUserId: estado.userId,
      metadata: { reason: "assets_fetch_failed" },
    });
    return respostaVoltandoParaConexoes(
      req,
      "erro=busca_de_paginas_falhou",
      "Não foi possível listar as Páginas do Facebook autorizadas. Voltando…",
    );
  }

  if (discovered.assets.length === 0) {
    await audit({
      action: "channel.social_direct_oauth_failed",
      organizationId: estado.organizationId,
      actorUserId: estado.userId,
      metadata: { reason: "no_authorized_pages" },
    });
    return respostaVoltandoParaConexoes(
      req,
      "erro=nenhuma_pagina_autorizada",
      "Nenhuma Página ou Instagram vinculado foi selecionado. Voltando…",
    );
  }

  const result = await connectDirectMetaAssets({
    admin,
    organizationId: estado.organizationId,
    userId: estado.userId,
    fbUserId: discovered.fbUserId,
    assets: discovered.assets,
    graphVersion: cfgRes.config.graphVersion,
    fetchFn: opts.fetchFn,
  });

  await audit({
    action: "channel.social_direct_connected",
    organizationId: estado.organizationId,
    actorUserId: estado.userId,
    metadata: {
      connected_count: result.connected.length,
      failed_count: result.failed.length,
      platforms: result.connected.map((c) => c.platform),
      accounts: result.connected.map((c) => c.accountId),
    },
  });

  if (result.connected.length === 0) {
    const primeiroMotivo = result.failed[0]?.motivo ?? "conexao_falhou";
    return respostaVoltandoParaConexoes(
      req,
      `erro=${encodeURIComponent(primeiroMotivo)}`,
      "Não foi possível ativar as contas selecionadas. Voltando…",
    );
  }

  return respostaVoltandoParaConexoes(
    req,
    `conectado=${result.connected.length}`,
    "Contas conectadas com sucesso! Voltando para as conexões…",
  );
}
