import { PROVEDORES, PROVEDORES_DE_DECISAO, rotuloDoProvedor } from "@/lib/ai/pontos/provedores";
import { PROVEDORES_DE_SERVICO } from "@/lib/ai/pontos/provedores-de-servico";
import { PONTOS_DE_IA, type PontoDeIa } from "@/lib/ai/pontos/registro";

/**
 * Catálogo de provedores, finalidades principais e pontos avançados usados
 * no Painel do Operador (`/admin/ai/*`) e no runtime global de IA.
 */

export const PLATFORM_PROVIDERS = [
  ...PROVEDORES.filter((p) => p.id !== "openai-assinatura").map((p) => ({
    id: p.id,
    rotulo: p.rotulo,
    requiresBaseUrl: p.id === "custom",
    defaultBaseUrl:
      p.id === "vercel_ai_gateway" ? "https://ai-gateway.vercel.sh/v1" : (null as string | null),
    isService: false,
  })),
  ...PROVEDORES_DE_SERVICO.map((p) => ({
    id: p.id,
    rotulo: p.rotulo,
    requiresBaseUrl: false,
    defaultBaseUrl: null as string | null,
    isService: true,
  })),
] as const;

export const PLATFORM_CREDENTIAL_PROVIDERS = [
  ...PLATFORM_PROVIDERS,
  ...PROVEDORES_DE_DECISAO.map((p) => ({
    id: p.id,
    rotulo: p.rotulo,
    requiresBaseUrl: false,
    defaultBaseUrl: null as string | null,
    isService: true,
  })),
] as const;

export type PlatformProviderId = (typeof PLATFORM_PROVIDERS)[number]["id"];
export type PlatformCredentialProviderId = (typeof PLATFORM_CREDENTIAL_PROVIDERS)[number]["id"];

export const DEFAULT_PURPOSE = "__default__" as const;
export type PlatformBindingPurpose = typeof DEFAULT_PURPOSE | PontoDeIa["id"];

export interface PlatformBindingGroup {
  key: "conversational" | "classifier_jev" | "embeddings" | "audio_stt" | "advanced";
  label: string;
  description: string;
  purposes: readonly PlatformBindingPurpose[];
}

export const PLATFORM_MAIN_BINDING_GROUPS: readonly PlatformBindingGroup[] = [
  {
    key: "conversational",
    label: "Agente conversacional padrão",
    description: "Usado em todos os atendimentos e retomadas quando não há exceção por ponto.",
    purposes: [DEFAULT_PURPOSE, "agent_turn", "followup_turn", "operator_turn"],
  },
  {
    key: "classifier_jev",
    label: "Classificador rápido / Jev",
    description: "Classificação leve de sentimento, roteamento e etapas do funil.",
    purposes: ["sentiment_classify", "intent_router", "stage_classifier"],
  },
  {
    key: "embeddings",
    label: "Embeddings (base de conhecimento e memória)",
    description: "Vetorização dos documentos do acervo e da memória da organização.",
    purposes: ["embedding_indexar", "embedding_consultar"],
  },
  {
    key: "audio_stt",
    label: "Áudio e transcrição (STT)",
    description: "Transcrição de mensagens de voz recebidas nos atendimentos.",
    purposes: ["transcricao_de_audio"],
  },
];

export const VALID_PLATFORM_PURPOSES: ReadonlySet<string> = new Set([
  DEFAULT_PURPOSE,
  ...PONTOS_DE_IA.map((p) => p.id),
]);

export function rotuloDoProvedorDaPlataforma(providerId: string): string {
  return (
    PLATFORM_CREDENTIAL_PROVIDERS.find((p) => p.id === providerId)?.rotulo ??
    rotuloDoProvedor(providerId) ??
    providerId
  );
}

export function isPlatformProviderSupported(providerId: string): boolean {
  return PLATFORM_PROVIDERS.some((p) => p.id === providerId);
}

export function isPlatformCredentialProviderSupported(providerId: string): boolean {
  return PLATFORM_CREDENTIAL_PROVIDERS.some((p) => p.id === providerId);
}
