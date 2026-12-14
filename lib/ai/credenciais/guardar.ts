/**
 * Camada legada de armazenamento por organização (`ai_provider_credentials`),
 * descontinuada na migration 9714. Todas as credenciais globais de IA agora são
 * gravadas e gerenciadas exclusivamente pelo operador em
 * `lib/ai/plataforma/credenciais.ts` (`platform_ai_credentials`).
 */
import { PROVEDOR_POR_ASSINATURA, type ProvedorComChave } from "@/lib/ai/pontos/provedores";
import type { ServiceProvider } from "@/lib/ai/provider-validators";
import type { createAdminClient } from "@/lib/supabase/admin";

export type ResultadoDeGuardar =
  | { ok: true; id: string; last4: string }
  | {
      ok: false;
      motivo: "cifragem" | "label_em_uso" | "banco" | "assinatura_so_pelo_login";
      detalhe?: string;
    };

export const MENSAGEM_ASSINATURA_SO_PELO_LOGIN =
  "A conta do ChatGPT não é mais vinculada por empresa: as credenciais de IA ficam centralizadas no painel global do operador.";

export type ResultadoDeRotacionar =
  | { ok: true; id: string; last4: string | null; trocouChave: boolean }
  | {
      ok: false;
      motivo: "cifragem" | "label_em_uso" | "nao_encontrada" | "banco";
      detalhe?: string;
    };

export interface PedidoDeGuardar {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  userId: string;
  provider: ProvedorComChave | ServiceProvider;
  label: string;
  apiKey: string;
  baseUrl?: string;
  requestId?: string;
}

export interface PedidoDeRotacionar {
  admin: ReturnType<typeof createAdminClient>;
  orgId: string;
  userId: string | null;
  credentialId: string;
  provider: ProvedorComChave | ServiceProvider;
  apiKey?: string;
  label?: string;
  manterModelos?: boolean;
  requestId?: string;
}

export async function guardarCredencial(p: PedidoDeGuardar): Promise<ResultadoDeGuardar> {
  if (p.provider === PROVEDOR_POR_ASSINATURA) {
    return { ok: false, motivo: "assinatura_so_pelo_login" };
  }
  return { ok: false, motivo: "banco", detalhe: "legacy_byok_removed" };
}

export async function guardarCredencialDoLogin(
  _p: Omit<PedidoDeGuardar, "provider" | "baseUrl">,
): Promise<ResultadoDeGuardar> {
  return { ok: false, motivo: "banco", detalhe: "legacy_byok_removed" };
}

export async function rotacionarCredencial(
  _p: PedidoDeRotacionar,
): Promise<ResultadoDeRotacionar> {
  return { ok: false, motivo: "nao_encontrada" };
}

export async function lerBaseUrlDaCredencial(
  _admin: ReturnType<typeof createAdminClient>,
  _credentialId: string,
  _organizationId: string,
): Promise<string | undefined> {
  return undefined;
}
