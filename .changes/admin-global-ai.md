---
impacto: exige_acao
secao: alterado
titulo: IA centralizada exclusivamente no Painel do Operador (BYOK por empresa removido)
---

O gerenciamento de chaves de provedores de IA, seleção de modelos por finalidade (`__default__` e pontos específicos) e padrões/guardrails globais passou a ser exclusivo do **operador da plataforma** em **Admin › IA Global** (`/admin/ai/credentials`, `/admin/ai/models` e `/admin/ai/defaults`).

O que mudou na prática:

- **Painel único para o operador:** agora é possível cadastrar múltiplas chaves globais (incluindo **Vercel AI Gateway**, provedores diretos, **ElevenLabs** e **Jev/TypeSafe**), testar conexão ao vivo, rotear modelos globalmente ou por plano pago (`cobranca_planos`, com ação **Copiar do Global**) e ativar guardrails semânticos, parâmetros de geração e prompt inicial em tempo real.
- **Remoção completa do BYOK de organizações:** as telas `/app/ai/credentials` e `/app/ai/providers`, os seletores de provedor/modelo/credencial no editor de agentes e onboarding e as tabelas legadas (`ai_provider_credentials`, `ai_provider_credentials_safe`, `ai_purpose_bindings`, coluna `ai_agent_versions.credential_id` e função `fn_molde_de_ia_na_org_nova`) foram removidos. Os endpoints `/api/v1/ai/credentials*` e `/api/v1/ai/providers*` passam a responder `410 Gone`.
- **Resolução em produção:** a ordem passa a ser `Binding do plano + ponto` → `Binding do plano + __default__` → `Binding global + ponto` → `Binding global + __default__` → credencial global ativa do provedor → variáveis de ambiente (`.env`).

## Requer atenção

Após atualizar, acesse **/admin/ai/credentials** (e **/admin/ai/models**) como administrador da plataforma para conferir ou cadastrar as chaves globais dos provedores (ou garantir que as variáveis de ambiente `.env` estejam preenchidas) e definir o roteamento global e por plano.

