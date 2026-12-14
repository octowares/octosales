---
impacto: exige_acao
secao: alterado
titulo: IA centralizada exclusivamente no Painel do Operador (BYOK por empresa removido)
---

O gerenciamento de chaves de provedores de IA, seleção do modelo padrão da plataforma, roteamento para funções específicas e padrões/guardrails globais passou a ser exclusivo do **operador da plataforma** em **Admin › IA Global** (`/admin/ai/credentials`, `/admin/ai/models` e `/admin/ai/defaults`).

O que mudou na prática:

- **Painel único para o operador:** agora é possível cadastrar múltiplas chaves globais (incluindo **Vercel AI Gateway**, provedores diretos, **ElevenLabs** e **Jev/TypeSafe**), testar conexão ao vivo, rotear modelos globalmente ou por plano pago (com ação **Copiar do Global**) e ativar guardrails semânticos, parâmetros de geração e prompt inicial em tempo real.
- **Remoção completa do BYOK de organizações:** as telas por organização de chaves e provedores (`/app/ai/credentials` e `/app/ai/providers`), os seletores de provedor/modelo/credencial no editor de agentes e onboarding e as tabelas legadas por empresa foram removidos. Os endpoints legados por organização passaram a responder `410 Gone`.
- **Resolução em produção:** a ordem passa a ser `Binding do plano + função` → `Binding do plano (padrão geral)` → `Binding global + função` → `Binding global (padrão geral)` → credencial global ativa do provedor → variáveis configuradas na instalação.

## Requer atenção

Após atualizar, acesse **/admin/ai/credentials** e **/admin/ai/models** como administrador da plataforma para cadastrar ou conferir as chaves globais dos provedores e definir o modelo padrão da plataforma.
