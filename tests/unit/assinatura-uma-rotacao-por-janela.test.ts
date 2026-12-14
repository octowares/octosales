/**
 * UMA ROTAÇÃO POR JANELA (#3371, fatia 5).
 *
 * ## O que aconteceu em produção
 *
 * Dois POSTs de refresh com 35 s de intervalo (a trava do banco cobre 30 s) e,
 * depois, ~500 tentativas em ~26 h que a OpenAI passou a recusar todas. O
 * `access_token` da assinatura vive menos que a janela de renovação de 8 dias:
 * a condição de necessidade olhava `renovacaoProxima(expires_at)` — que volta
 * `true` para QUALQUER token com menos de 8 dias de vida —, então o token NOVO,
 * recém-rotacionado, já nascia "próximo de vencer".
 *
 * ## A regra desta fatia
 *
 * A rotação grava o `expires_at` do token NOVO e o marco do fim da janela
 * daquele par (`proxima_renovacao_em`, a última fatia da vida do token). A
 * decisão passa a ser `precisaRenovar(marco lido do banco)`, e a trava de 30 s
 * continua onde está: ela impede dois POSTs SIMULTÂNEOS; o que muda é a
 * CONDIÇÃO DE NECESSIDADE.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  lerLoginCodexRenovandoSeProxima,
} from "@/lib/ai/credenciais/login-codex";
import {
  FRACAO_DA_VIDA_PARA_RENOVAR,
  precisaRenovar,
  proximaRenovacaoEm,
} from "@/lib/ai/pontos/renovacao-da-assinatura";

const ORG = "11111111-1111-4111-8111-111111111111";
const UMA_HORA = 60 * 60 * 1000;

const fetchOriginal = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = fetchOriginal;
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe("o marco da janela, puro", () => {
  it("fim da janela = última fatia da vida do token, com piso de 1 minuto", () => {
    const agora = 1_800_000_000_000;
    expect(FRACAO_DA_VIDA_PARA_RENOVAR).toBe(0.1);
    // Vida de 1 h → renova nos últimos 6 min.
    expect(proximaRenovacaoEm(agora + UMA_HORA, agora)).toBe(agora + 54 * 60 * 1000);
    // Vida de 30 dias → renova nos últimos 3 dias.
    expect(proximaRenovacaoEm(agora + 30 * 24 * UMA_HORA, agora)).toBe(
      agora + 27 * 24 * UMA_HORA,
    );
    // Vida de 30 s → o piso de 1 min responde "pode renovar já".
    expect(proximaRenovacaoEm(agora + 30_000, agora)).toBeLessThanOrEqual(agora);
    // Sem prazo declarado, ninguém inventa janela.
    expect(proximaRenovacaoEm(null, agora)).toBeNull();
  });

  it("precisaRenovar exige as DUAS condições: dentro da janela E marco vencido", () => {
    const agora = 1_800_000_000_000;
    // Token novo (1 h) com marco no futuro: NÃO rotaciona — era o laço de produção.
    expect(
      precisaRenovar(
        { expires_at: agora + UMA_HORA, proxima_renovacao_em: agora + 54 * 60 * 1000 },
        agora,
      ),
    ).toBe(false);
    // Marco vencido, token dentro da janela de 8 dias: rotaciona.
    expect(
      precisaRenovar({ expires_at: agora + 6 * 60 * 1000, proxima_renovacao_em: agora - 1 }, agora),
    ).toBe(true);
    // Par antigo, sem marco: responde pela régua de 8 dias (uma vez).
    expect(precisaRenovar({ expires_at: agora + UMA_HORA }, agora)).toBe(true);
    expect(precisaRenovar({ expires_at: agora + 30 * 24 * UMA_HORA }, agora)).toBe(false);
  });
});

describe("armazenamento por organização aposentado (#20)", () => {
  it("lerLoginCodexRenovandoSeProxima falha fechado sem consultar banco nem chamar fetch", async () => {
    const fetchProibido = vi.fn();
    globalThis.fetch = fetchProibido as never;
    const fromInesperado = vi.fn(() => {
      throw new Error("não deve consultar ai_provider_credentials");
    });

    const tokens = await lerLoginCodexRenovandoSeProxima({
      admin: { from: fromInesperado } as never,
      orgId: ORG,
    });

    expect(tokens).toBeNull();
    expect(fromInesperado).not.toHaveBeenCalled();
    expect(fetchProibido).not.toHaveBeenCalled();
  });
});
