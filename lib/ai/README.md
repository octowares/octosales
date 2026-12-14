# lib/ai/

> Este README aponta para as fontes; não lista modelos nem contagens, que envelhecem.

## Onde o sistema usa IA

A lista única é [`pontos/registro.ts`](pontos/registro.ts): cada chamada de modelo é um **ponto**
(`agent_turn`, `intent_router`, `sentiment_classify`, `transcricao_de_audio`…), agrupado por papel
para a tela e para o painel do operador. `tests/unit/pontos-de-ia-completude.test.ts` reprova nos
dois sentidos: chamada fora do registro e ponto registrado que nenhum código chama. Para ver os pontos:

```bash
grep -nE '^\s*id: "' lib/ai/pontos/registro.ts
```

## Qual modelo, chave e padrões (exclusivo do operador)

A gestão de provedores, credenciais, modelos e guardrails padrão é **exclusiva do operador**
(`/admin/ai/*` e `/api/v1/admin/ai/*`). Organizações (tenants) não possuem UI nem API de BYOK.

- **Credenciais globais**: [`plataforma/credenciais.ts`](plataforma/credenciais.ts) (`platform_ai_credentials`,
  cifrada com AES-256-GCM; view segura `platform_ai_credentials_safe`). Sem credencial ativa no banco,
  o fallback final são as variáveis de ambiente (`.env`).
- **Roteamento global e por plano**: [`plataforma/bindings.ts`](plataforma/bindings.ts) (`platform_ai_bindings`).
  Precedência de resolução:
  `plano + ponto` → `plano + __default__` → `global + ponto` → `global + __default__` → credencial ativa / `.env`.
- **Padrões e guardrails globais**: [`plataforma/padroes.ts`](plataforma/padroes.ts) (`platform_ai_defaults`),
  aplicados no turno do agente (`lib/agent-engine/agent/inbound-turn.ts`), embeddings, Jev e STT.
- **Teto de gasto**: `ai_budgets` + limite do plano (`fn_limite_do_plano`).

## Onde mora cada coisa

| Caminho | O quê |
|---|---|
| `lib/ai/plataforma/` | Credenciais globais, catálogo do operador, bindings por plano/global e defaults ao vivo |
| `lib/agent-engine/` + `workers/agent-worker` | Runtime canônico do agente (turno de entrada, follow-up, roteador) |
| `runtime/` | Runtime antigo, `@deprecated` — não adicionar features |
| `decisao/` | O Jev (System One): tarefas paralelas de decisão — clima, pedidos, manipulação, roteador |
| `rag/`, `knowledge/`, `embeddings/` | Ingestão, indexação e busca na base de conhecimento por organização |
| `workers/media-derive-worker.ts` | Transcrição, visão e PDF → texto para o modelo |
| `workers/ai-sentiment-worker.ts` | Clima da conversa → handoff para humano |
| `workers/voice-agent/` | Agente de voz (AudioSocket/Asterisk) |
| `lib/mcp/` | O CRM exposto via MCP para agentes externos |
