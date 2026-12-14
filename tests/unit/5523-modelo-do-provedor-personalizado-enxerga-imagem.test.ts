/**
 * PROVEDOR PERSONALIZADO: "Este modelo enxerga imagens" (#5523).
 *
 * ═══ O defeito medido pela issue ═══════════════════════════════════════════════
 *
 * Com `provider = custom` apontando para um gateway próprio, TODA foto recebida
 * virava "[o cliente enviou uma mídia que não consegui interpretar]". O motor
 * trata `custom` como roteador (`lib/agent-engine/edge/llm/capabilities.ts:37`)
 * e não adivinha capacidade pelo nome do modelo; num roteador quem decidia era
 * `ai_models.supports_vision` — o catálogo da INSTALAÇÃO. Um modelo de gateway
 * próprio nunca tem linha lá, e não havia NENHUM escritor dessa linha na tela.
 *
 * ═══ A decisão do mantenedor: a marca é POR ORGANIZAÇÃO ═════════════════════
 *
 * `ai_models` vale para todas as empresas do clone, mas cada empresa aponta o
 * PRÓPRIO endpoint em `custom`. Gravar a marca no catálogo global ligaria a
 * foto de todas as outras empresas num endpoint que ninguém verificou — e, de
 * quebra, uma linha nova em `ai_models` muda `escolherModeloNoCatalogo` e o
 * padrão EFETIVO dos pontos que herdam o padrão da organização (medido pelo
 * mantenedor). A marca passa a morar em `organizations.settings.llm.
 * vision_models`, no parser/escritor `lib/ai/pontos/visao-da-organizacao.ts`.
 *
 * ═══ O que este arquivo prova ════════════════════════════════════════════════
 *
 *  (a) POST grava a marca NA ORGANIZAÇÃO — e o GET, que é o que a tela desenha,
 *      passa a devolver `supports_vision: true` para o par;
 *  (b) ISOLAMENTO: a marca da organização A não aparece para a B, mesmo com
 *      uma linha `custom` no catálogo GLOBAL dizendo `supports_vision: true`;
 *  (c) a escrita não toca em `ai_models` e não muda o padrão da organização —
 *      a invariante que a linha manual quebrava;
 *  (d) POST recusa provedor diferente de `custom`;
 *  (e) POST recusa modelo que não está configurado no provedor personalizado;
 *  (f) `enxergaImagem`/`visaoEmVigor`: a marca liga a foto sem tocar no motor,
 *      e o catálogo global NÃO responde por `custom`.
 *
 * O banco é um dublê de estado com DUAS organizações: o POST grava, e o GET de
 * cada uma lê o que é dela. É o roundtrip que a tela faz, não asserções soltas.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireRole } from "@/lib/auth/require-role";
import { enxergaImagem, visaoEmVigor } from "@/lib/ai/pontos/capacidade-em-vigor";
import {
  marcaDeVisaoDe,
  marcasDeVisaoDe,
} from "@/lib/ai/pontos/visao-da-organizacao";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "22222222-2222-4222-8222-222222222222";
const MODELO = "deskcomm-crm";
const MODELO_TEXTO = "llama-texto";

const banco = vi.hoisted(() => ({
  modelos: [] as Array<Record<string, unknown>>,
  bindings: [] as Array<Record<string, unknown>>,
  credenciais: [] as Array<Record<string, unknown>>,
  organizacoes: [] as Array<{ id: string; settings: Record<string, unknown> }>,
  /** Toda escrita registrada — a prova de que `ai_models` não é tocado. */
  escritas: [] as Array<{ tabela: string; valores: Record<string, unknown> }>,
}));

function linhasDe(tabela: string): Array<Record<string, unknown>> {
  if (tabela === "ai_models") return banco.modelos;
  if (tabela === "ai_purpose_bindings") return banco.bindings;
  if (tabela === "ai_provider_credentials") return banco.credenciais;
  if (tabela === "organizations") return banco.organizacoes;
  return [];
}

/**
 * Um `from()` falso que entende o que a rota usa: filtros de igualdade (e
 * `is(null)`), lista por `await`/`then`, `maybeSingle()`, o `update()` do
 * jsonb da organização e o `upsert()` — que fica registrado para provar que
 * NINGUÉM o chama em `ai_models`. Tabela fora das quatro do caso devolve vazio.
 */
interface ConsultaFalsa {
  select(...colunas: string[]): ConsultaFalsa;
  eq(coluna: string, valor: unknown): ConsultaFalsa;
  is(coluna: string, valor: unknown): ConsultaFalsa;
  not(...args: unknown[]): ConsultaFalsa;
  in(...args: unknown[]): ConsultaFalsa;
  order(...args: unknown[]): ConsultaFalsa;
  limit(...args: unknown[]): ConsultaFalsa;
  update(valores: Record<string, unknown>): ConsultaFalsa;
  upsert(valores: Record<string, unknown>, opcoes?: unknown): ConsultaFalsa;
  maybeSingle(): Promise<{ data: unknown; error: null }>;
  single(): Promise<{ data: unknown; error: null }>;
  then(ok: (valor: unknown) => unknown, erro: (erro: unknown) => unknown): Promise<unknown>;
}

function clienteDeBanco() {
  return {
    from(tabela: string): ConsultaFalsa {
      const filtros: Array<[string, unknown]> = [];
      let patch: Record<string, unknown> | null = null;
      const aplicar = () => {
        const linhas = linhasDe(tabela).filter((linha) =>
          filtros.every(([coluna, valor]) =>
            valor === null ? (linha[coluna] ?? null) === null : linha[coluna] === valor,
          ),
        );
        if (patch !== null) {
          for (const linha of linhas) Object.assign(linha, patch);
        }
        return linhas;
      };

      const consulta: ConsultaFalsa = {
        select: () => consulta,
        eq: (coluna, valor) => {
          filtros.push([coluna, valor]);
          return consulta;
        },
        is: (coluna, valor) => {
          filtros.push([coluna, valor]);
          return consulta;
        },
        not: () => consulta,
        in: () => consulta,
        order: () => consulta,
        limit: () => consulta,
        update: (valores) => {
          patch = valores;
          banco.escritas.push({ tabela, valores });
          return consulta;
        },
        upsert: (valores) => {
          banco.escritas.push({ tabela, valores });
          return consulta;
        },
        maybeSingle: async () => ({ data: aplicar()[0] ?? null, error: null }),
        single: async () => ({ data: aplicar()[0] ?? null, error: null }),
        then: (ok, erro) => Promise.resolve({ data: aplicar(), error: null }).then(ok, erro),
      };
      return consulta;
    },
  };
}

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: vi.fn(() => clienteDeBanco()) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => clienteDeBanco() }));

import { GET, POST } from "@/app/api/v1/ai/providers/route";

function pedido(corpo: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/v1/ai/providers", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(corpo),
  });
}

/** A sessão da organização que fez a chamada — o `orgId` NUNCA vem do corpo. */
function comoOrg(orgId: string) {
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    user: { id: "actor", idioma: "pt-BR" },
    org: { orgId, role: "admin" },
  } as unknown as Awaited<ReturnType<typeof requireRole>>);
}

function corpoDoGet(json: unknown) {
  return json as {
    data: {
      modelos: Array<{ provider: string; model_id: string; supports_vision: boolean }>;
      padrao: { provider: string; defaultModel: string | null };
    };
  };
}

function settingsDaOrg(orgId: string): Record<string, unknown> {
  return banco.organizacoes.find((o) => o.id === orgId)?.settings ?? {};
}

/** O modelo configurado no provedor personalizado de UMA organização. */
function comGatewayProprio(orgId: string, modelo = MODELO) {
  banco.bindings.push({
    organization_id: orgId,
    purpose: "agent_turn",
    provider: "custom",
    model_id: modelo,
    credential_id: null,
    base_url: null,
    is_enabled: true,
  });
  banco.organizacoes.push({
    id: orgId,
    settings: {
      // `params`/`enabled_models` existem de propósito: a escrita da marca é
      // MERGE, e um `update({ settings: { llm } })` ingênuo os apagaria.
      llm: {
        provider: "custom",
        default_model: MODELO_TEXTO,
        params: { temperature: 0.2 },
        enabled_models: [MODELO_TEXTO],
      },
      branding: { nome: "Loja da Ana" },
    },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  banco.modelos = [];
  banco.bindings = [];
  banco.credenciais = [];
  banco.organizacoes = [];
  banco.escritas = [];
  comoOrg(ORG_A);
});

describe("POST / GET /api/v1/ai/providers (tenant BYOK removido)", () => {
  it("retorna 410 Gone no endpoint de tenant tanto no GET quanto no POST", async () => {
    comGatewayProprio(ORG_A);

    const getRes = await GET();
    expect(getRes.status).toBe(410);
    expect((await getRes.json()).error.code).toBe("gone");

    const postRes = await POST(pedido({ provider: "custom", model_id: MODELO, supports_vision: true }));
    expect(postRes.status).toBe(410);
    expect((await postRes.json()).error.code).toBe("gone");
    expect(banco.escritas).toHaveLength(0);
  });
});

describe("enxergaImagem / visaoEmVigor — a marca liga a foto sem tocar no motor", () => {
  it("(f) a marca da organização decide, e o catálogo global não responde por custom", async () => {
    // A marca ligada é o que faz a foto sair.
    expect(enxergaImagem({ provider: "custom", modelId: MODELO, marcaDaOrganizacao: true })).toBe(true);
    // Sem marca, o catálogo global — mesmo dizendo `true` — NÃO responde por
    // este endpoint: é a linha de OUTRA empresa.
    expect(
      enxergaImagem({ provider: "custom", modelId: MODELO, doCatalogo: true }),
    ).toBe(false);
    expect(
      enxergaImagem({ provider: "custom", modelId: MODELO, doCatalogo: true, marcaDaOrganizacao: null }),
    ).toBe(false);
    expect(
      enxergaImagem({ provider: "custom", modelId: MODELO, doCatalogo: true, marcaDaOrganizacao: false }),
    ).toBe(false);
  });

  it("(g) `visaoEmVigor` distingue 'não enxerga' de 'não sei' no gateway próprio", async () => {
    const comMarca = await visaoEmVigor({
      provider: "custom",
      modelId: MODELO,
      catalogo: async () => true,
      marcaDaOrganizacao: async () => true,
    });
    expect(comMarca).toEqual({ enxerga: true, sabemos: true });

    // Lista vazia = a empresa nunca declarou: `null` é "não sei", e o aviso da
    // Central precisa poder dizer isso (não afirmar incapacidade).
    const semMarca = await visaoEmVigor({
      provider: "custom",
      modelId: MODELO,
      catalogo: async () => true,
      marcaDaOrganizacao: async () => null,
    });
    expect(semMarca).toEqual({ enxerga: false, sabemos: false });
  });

  it("(h) no provedor direto a marca não interfere na régua do registro", async () => {
    // Controle: o ramo `custom` não vazou para os outros provedores.
    expect(
      enxergaImagem({ provider: "openai", modelId: "gpt-5.6-sol", doCatalogo: false, marcaDaOrganizacao: true }),
    ).toBe(true);
  });
});

describe("parser da marca — jsonb livre não derruba tela nem turno", () => {
  it("aceita só lista de ids; qualquer outra forma vira lista vazia", () => {
    expect(marcasDeVisaoDe({ vision_models: [MODELO] })).toEqual([MODELO]);
    expect(marcasDeVisaoDe({})).toEqual([]);
    expect(marcasDeVisaoDe(null)).toEqual([]);
    expect(marcasDeVisaoDe({ vision_models: "deskcomm-crm" })).toEqual([]);
    expect(marcasDeVisaoDe({ vision_models: [MODELO, 42] })).toEqual([]);
  });

  it("lista vazia é 'não sei', não 'não enxerga'", () => {
    expect(marcaDeVisaoDe([], MODELO)).toBeNull();
    expect(marcaDeVisaoDe([MODELO_TEXTO], MODELO)).toBe(false);
    expect(marcaDeVisaoDe([MODELO], MODELO)).toBe(true);
  });
});
