/**
 * Armazenamento por organização de tokens de assinatura Codex foi aposentado
 * junto com o BYOK de empresas (migration 9714 removeu `ai_provider_credentials`).
 *
 * Todas as credenciais de provedor passam exclusivamente pelo Painel do Operador
 * (`platform_ai_credentials`). As funções abaixo falham fechado sem consultar a
 * tabela removida.
 */
import type { TokensDoCodex } from "@/lib/ai/pontos/pkce-da-assinatura";
import type { createAdminClient } from "@/lib/supabase/admin";

type Admin = ReturnType<typeof createAdminClient>;

export const ROTULO_DO_LOGIN_CODEX = "Assinatura do ChatGPT";
export const JANELA_DA_TRAVA_MS = 30_000;

export type ResultadoDeGuardarLogin =
  | { ok: true; id: string }
  | { ok: false; motivo: "cifragem" | "label_em_uso" | "banco" | "modulo_desligado" };

export async function guardarLoginCodex(_p: {
  admin: Admin;
  orgId: string;
  userId: string;
  tokens: TokensDoCodex;
  requestId?: string;
}): Promise<ResultadoDeGuardarLogin> {
  return { ok: false, motivo: "modulo_desligado" };
}

export async function lerLoginCodex(_p: {
  admin: Admin;
  orgId: string;
}): Promise<TokensDoCodex | null> {
  return null;
}

export async function desconectarLoginCodex(_p: {
  admin: Admin;
  orgId: string;
}): Promise<boolean> {
  return true;
}

export type ResultadoDaRenovacao =
  | { ok: true; tokens: TokensDoCodex }
  | {
      ok: false;
      motivo: "em_curso" | "nao_encontrada" | "falha" | "modulo_desligado";
      motivoDetalhe?: string;
    };

export async function renovarComTravaDeBanco(_p: {
  admin: Admin;
  orgId: string;
  credentialId: string;
  userId: string | null;
  renovar: (tokensAtuais: TokensDoCodex) => Promise<TokensDoCodex>;
}): Promise<ResultadoDaRenovacao> {
  return { ok: false, motivo: "modulo_desligado" };
}

export async function renovarAssinaturaNoTurno(_p: {
  admin: Admin;
  orgId: string;
}): Promise<ResultadoDaRenovacao> {
  return { ok: false, motivo: "nao_encontrada" };
}

export async function lerLoginCodexRenovandoSeProxima(_p: {
  admin: Admin;
  orgId: string;
  agora?: number;
}): Promise<TokensDoCodex | null> {
  return null;
}
