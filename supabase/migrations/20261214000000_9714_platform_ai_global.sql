-- manifest: cria tabelas globais de IA da plataforma (platform_ai_credentials, platform_ai_bindings, platform_ai_defaults) e remove tabelas legadas de BYOK por tenant (ai_provider_credentials, ai_purpose_bindings)

-- ============================================================================
-- 1. Credenciais globais de IA da plataforma (BYOK exclusivo do operador)
-- ============================================================================
create table if not exists public.platform_ai_credentials (
  id                uuid        primary key default gen_random_uuid(),
  provider          text        not null,
  label             text        not null,
  api_key_encrypted bytea       not null,
  api_key_iv        bytea       not null,
  api_key_tag       bytea       not null,
  api_key_last4     text        not null,
  base_url          text,
  validated_at      timestamptz,
  validation_error  text,
  models_available  text[]      not null default '{}',
  is_active         boolean     not null default true,
  created_by        uuid        references auth.users(id) on delete set null,
  updated_by        uuid        references auth.users(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint platform_ai_credentials_provider_nao_vazio check (length(btrim(provider)) > 0),
  constraint platform_ai_credentials_label_nao_vazio check (length(btrim(label)) > 0),
  constraint platform_ai_credentials_base_url_http check (base_url is null or base_url ~* '^https?://'),
  constraint platform_ai_credentials_provider_label_unique unique (provider, label)
);

comment on table public.platform_ai_credentials is
  'Credenciais de provedores de IA da PLATAFORMA (BYOK exclusivo do operador, cifradas com AES-256-GCM). Nenhuma organização vê ou escreve aqui; RLS sem policy, acesso apenas via service_role.';

create index if not exists platform_ai_credentials_active_provider_idx
  on public.platform_ai_credentials (provider, created_at desc)
  where is_active and validated_at is not null;

drop trigger if exists trg_platform_ai_credentials_touch on public.platform_ai_credentials;
create trigger trg_platform_ai_credentials_touch
  before update on public.platform_ai_credentials
  for each row execute function public.fn_touch_updated_at();

alter table public.platform_ai_credentials enable row level security;
revoke all on table public.platform_ai_credentials from public, anon, authenticated;
grant select, insert, update, delete on table public.platform_ai_credentials to service_role;

create or replace view public.platform_ai_credentials_safe
  with (security_invoker = true) as
select
  id,
  provider,
  label,
  api_key_last4,
  base_url,
  validated_at,
  validation_error,
  models_available,
  is_active,
  created_by,
  updated_by,
  created_at,
  updated_at
from public.platform_ai_credentials;

revoke all on public.platform_ai_credentials_safe from public, anon, authenticated;
grant select on public.platform_ai_credentials_safe to service_role;

-- ============================================================================
-- 2. Roteamento global e por plano de modelos/funções (platform_ai_bindings)
-- ============================================================================
create table if not exists public.platform_ai_bindings (
  id            uuid        primary key default gen_random_uuid(),
  plan_id       uuid        references public.cobranca_planos(id) on delete cascade,
  purpose       text        not null,
  provider      text        not null,
  credential_id uuid        references public.platform_ai_credentials(id) on delete set null,
  model_id      text        not null,
  base_url      text,
  is_enabled    boolean     not null default true,
  updated_by    uuid        references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint platform_ai_bindings_purpose_nao_vazio check (length(btrim(purpose)) > 0),
  constraint platform_ai_bindings_provider_nao_vazio check (length(btrim(provider)) > 0),
  constraint platform_ai_bindings_model_nao_vazio check (length(btrim(model_id)) > 0),
  constraint platform_ai_bindings_base_url_http check (base_url is null or base_url ~* '^https?://')
);

comment on table public.platform_ai_bindings is
  'Roteamento global (plan_id null) ou por plano (plan_id = cobranca_planos.id) de provedor/modelo/credencial por propósito de IA (__default__ ou id em PONTOS_DE_IA). Acesso apenas via service_role.';

create unique index if not exists platform_ai_bindings_global_purpose_uidx
  on public.platform_ai_bindings (purpose)
  where plan_id is null;

create unique index if not exists platform_ai_bindings_plan_purpose_uidx
  on public.platform_ai_bindings (plan_id, purpose)
  where plan_id is not null;

create index if not exists platform_ai_bindings_lookup_idx
  on public.platform_ai_bindings (plan_id, purpose)
  where is_enabled;

drop trigger if exists trg_platform_ai_bindings_touch on public.platform_ai_bindings;
create trigger trg_platform_ai_bindings_touch
  before update on public.platform_ai_bindings
  for each row execute function public.fn_touch_updated_at();

alter table public.platform_ai_bindings enable row level security;
revoke all on table public.platform_ai_bindings from public, anon, authenticated;
grant select, insert, update, delete on table public.platform_ai_bindings to service_role;

-- ============================================================================
-- 3. Padrões globais ao vivo de guardrails, Jev, embeddings, STT e prompts
-- ============================================================================
create table if not exists public.platform_ai_defaults (
  id                             smallint     primary key default 1,
  guardrail_promessa_semantica   boolean,
  guardrail_jailbreak            boolean,
  guardrail_afirmacao_clinica    boolean,
  guardrail_restricao_comercial  boolean,
  default_guardrails             jsonb        not null default '[]'::jsonb,
  default_agent_system_prompt    text,
  default_temperature            numeric(3,2),
  default_max_tokens             integer,
  default_sentiment_threshold    numeric(3,2),
  jev_enabled                    boolean      not null default false,
  jev_origin                     text         not null default 'typesafe',
  jev_model                      text,
  embedding_family               text,
  stt_provider                   text,
  stt_model                      text,
  updated_by                     uuid         references auth.users(id) on delete set null,
  updated_at                     timestamptz  not null default now(),
  constraint platform_ai_defaults_singleton check (id = 1),
  constraint platform_ai_defaults_guardrails_array check (jsonb_typeof(default_guardrails) = 'array'),
  constraint platform_ai_defaults_temperature_range check (default_temperature is null or (default_temperature >= 0 and default_temperature <= 2)),
  constraint platform_ai_defaults_max_tokens_range check (default_max_tokens is null or (default_max_tokens >= 64 and default_max_tokens <= 4096)),
  constraint platform_ai_defaults_sentiment_range check (default_sentiment_threshold is null or (default_sentiment_threshold >= 0 and default_sentiment_threshold <= 1)),
  constraint platform_ai_defaults_jev_origin check (jev_origin in ('typesafe', 'openrouter')),
  constraint platform_ai_defaults_embedding_family check (embedding_family is null or embedding_family in ('openai', 'google')),
  constraint platform_ai_defaults_stt_provider check (stt_provider is null or stt_provider in ('auto', 'openai', 'elevenlabs'))
);

comment on table public.platform_ai_defaults is
  'Padrões globais ao vivo de guardrails, Jev, embeddings, STT e prompts padrão da plataforma (linha única id=1). Acesso apenas via service_role.';

drop trigger if exists trg_platform_ai_defaults_touch on public.platform_ai_defaults;
create trigger trg_platform_ai_defaults_touch
  before update on public.platform_ai_defaults
  for each row execute function public.fn_touch_updated_at();

alter table public.platform_ai_defaults enable row level security;
revoke all on table public.platform_ai_defaults from public, anon, authenticated;
grant select, insert, update on table public.platform_ai_defaults to service_role;

-- ============================================================================
-- 4. Atualizar fn_publish_ai_agent_version (sem dependência de BYOK/credential_id)
-- ============================================================================
create or replace function public.fn_publish_ai_agent_version(
  p_org_id uuid,
  p_agent_id uuid,
  p_version_id uuid,
  p_platform_credential_verified boolean,
  p_expected_provenance text
)
returns table (
  agent_id uuid,
  version_id uuid,
  previous_version_id uuid,
  published_at timestamptz
)
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_agent record;
  v_version record;
  v_session record;
  v_model_count integer;
  v_previous_version_id uuid;
  v_published_at timestamptz := now();
begin
  select a.id, a.organization_id, a.published_version_id, a.archived_at
    into v_agent
  from public.ai_agents a
  where a.id = p_agent_id
  for update;

  if not found then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.organization_id <> p_org_id then
    raise exception 'agent_not_found' using errcode = 'P0001';
  end if;
  if v_agent.archived_at is not null then
    raise exception 'agent_archived' using errcode = 'P0001';
  end if;

  select v.id, v.organization_id, v.agent_id, v.status, v.provider, v.model,
         v.channel_session_id, v.provisioning_origin
    into v_version
  from public.ai_agent_versions v
  where v.id = p_version_id
  for update;

  if not found then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if v_version.agent_id <> p_agent_id or v_version.organization_id <> p_org_id then
    raise exception 'version_not_found' using errcode = 'P0001';
  end if;
  if p_expected_provenance is not null and (
    p_expected_provenance not in ('onboarding', 'legacy_reconciliation') or
    v_version.provisioning_origin is distinct from p_expected_provenance or
    (select count(*) from public.ai_agent_versions own_version where own_version.organization_id = p_org_id and own_version.agent_id = p_agent_id) <> 1
  ) then
    raise exception 'existing_version_requires_review' using errcode = 'P0001';
  end if;
  if v_version.status not in ('draft', 'superseded') then
    raise exception 'version_invalid_state' using errcode = 'P0001';
  end if;

  if p_platform_credential_verified is not true then
    raise exception 'credential_missing' using errcode = 'P0001';
  end if;

  if v_version.channel_session_id is null then
    select s.id, s.organization_id, s.status
      into v_session
    from public.ai_router_members rm
    join public.ai_routers r
      on r.id = rm.router_id and r.organization_id = p_org_id
    join public.channel_sessions s
      on s.id = r.channel_session_id and s.organization_id = p_org_id
    where rm.agent_id = p_agent_id and rm.organization_id = p_org_id
    order by (s.status = 'WORKING') desc, r.created_at asc, r.id asc
    limit 1;
  else
    select s.id, s.organization_id, s.status
      into v_session
    from public.channel_sessions s
    where s.id = v_version.channel_session_id;
  end if;

  if not found or v_session.organization_id <> p_org_id then
    raise exception 'channel_session_not_found' using errcode = 'P0001';
  end if;
  if v_session.status <> 'WORKING' then
    raise exception 'channel_session_offline' using errcode = 'P0001';
  end if;

  select count(*)
    into v_model_count
  from public.ai_models m
  where m.provider = v_version.provider
    and m.model_id = v_version.model
    and m.deprecated_at is null;

  if v_model_count = 0 then
    select count(*)
      into v_model_count
    from public.platform_ai_bindings b
    where b.provider = v_version.provider
      and b.model_id = v_version.model
      and b.is_enabled;
  end if;

  if v_model_count = 0 then
    select count(*)
      into v_model_count
    from public.platform_ai_credentials pc
    where pc.provider = v_version.provider
      and pc.is_active
      and pc.validated_at is not null
      and v_version.model = any(coalesce(pc.models_available, '{}'::text[]));
  end if;

  if v_model_count = 0 and v_version.provider <> 'vercel_ai_gateway' then
    raise exception 'model_not_found' using errcode = 'P0001';
  end if;

  v_previous_version_id := v_agent.published_version_id;

  if v_previous_version_id is not null and v_previous_version_id <> p_version_id then
    update public.ai_agent_versions
       set status = 'superseded', superseded_at = v_published_at
     where id = v_previous_version_id;
  end if;

  update public.ai_agent_versions
     set status = 'published',
         published_at = v_published_at,
         superseded_at = null
   where id = p_version_id;

  update public.ai_agents
     set published_version_id = p_version_id,
         updated_at = v_published_at
   where id = p_agent_id;

  return query
    select p_agent_id, p_version_id, v_previous_version_id, v_published_at;
end;
$$;

revoke execute on function public.fn_publish_ai_agent_version(uuid, uuid, uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.fn_publish_ai_agent_version(uuid, uuid, uuid, boolean, text) to service_role;

-- ============================================================================
-- 5. Atualizar seed de LLM de organizações novas e remover tabelas legadas BYOK
-- ============================================================================
drop trigger if exists trg_molde_de_ia_na_org_nova on public.organizations;
drop function if exists public.fn_molde_de_ia_na_org_nova();

create or replace function public.fn_llm_do_molde_de_ia()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_llm jsonb;
begin
  select jsonb_build_object(
           'provider', b.provider,
           'default_model', b.model_id)
    into v_llm
    from public.platform_ai_bindings b
   where b.plan_id is null
     and b.purpose in ('__default__', 'agent_turn')
     and b.is_enabled
   order by case when b.purpose = '__default__' then 0 else 1 end
   limit 1;
  return v_llm;
end;
$$;

revoke execute on function public.fn_llm_do_molde_de_ia() from public, anon, authenticated;

create or replace function public.fn_seed_org_llm_defaults()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_llm jsonb;
begin
  if coalesce(new.settings->'llm'->>'default_model', '') = '' then
    v_llm := public.fn_llm_do_molde_de_ia();
    if v_llm is null then
      v_llm := jsonb_build_object(
        'provider', 'anthropic',
        'default_model', coalesce(
          (select m.model_id from public.ai_models m
            where m.provider = 'anthropic' and m.is_default_for_provider
              and m.deprecated_at is null limit 1),
          'claude-sonnet-4-6'));
    end if;
    new.settings := jsonb_set(
      coalesce(new.settings, '{}'::jsonb),
      '{llm}',
      coalesce(new.settings->'llm', '{}'::jsonb) || v_llm,
      true);
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_seed_org_llm_defaults() from public, anon, authenticated;

create or replace function public.fn_ai_agent_version_content_immutable() returns trigger
language plpgsql set search_path = '' as $fn$
begin
  if old.status <> 'draft' and (
       new.system_prompt          is distinct from old.system_prompt
    or new.provider               is distinct from old.provider
    or new.model                  is distinct from old.model
    or new.tool_ids               is distinct from old.tool_ids
    or new.trigger_config         is distinct from old.trigger_config
    or new.channel_session_id     is distinct from old.channel_session_id
    or new.max_steps              is distinct from old.max_steps
    or new.token_budget           is distinct from old.token_budget
    or new.cost_budget_cents      is distinct from old.cost_budget_cents
    or new.history_message_window is distinct from old.history_message_window
    or new.history_token_window   is distinct from old.history_token_window
    or new.handoff_keywords       is distinct from old.handoff_keywords
    or new.handoff_tool_enabled   is distinct from old.handoff_tool_enabled
    or new.handoff_legal_enabled  is distinct from old.handoff_legal_enabled
    or new.followup               is distinct from old.followup
    or new.multimodal_input       is distinct from old.multimodal_input
    or new.video_frames_enabled   is distinct from old.video_frames_enabled
    or new.image_vision_enabled   is distinct from old.image_vision_enabled
    or new.split_messages         is distinct from old.split_messages
    or new.split_max_chars        is distinct from old.split_max_chars
    or new.cases_enabled          is distinct from old.cases_enabled
    or new.operator_enabled       is distinct from old.operator_enabled
    or new.operator_model         is distinct from old.operator_model
    or new.operator_tool_ids      is distinct from old.operator_tool_ids
    or new.pipeline_ids           is distinct from old.pipeline_ids
    or new.knowledge_source_ids   is distinct from old.knowledge_source_ids
    or new.skill_names            is distinct from old.skill_names
    or new.proposal_ai_draft_enabled is distinct from old.proposal_ai_draft_enabled
    or new.inbound_debounce_ms    is distinct from old.inbound_debounce_ms
    or new.reply_min_interval_ms  is distinct from old.reply_min_interval_ms
    or new.voz_enabled            is distinct from old.voz_enabled
    or new.voz_quando             is distinct from old.voz_quando
    or new.reserve_provider       is distinct from old.reserve_provider
    or new.reserve_model          is distinct from old.reserve_model
    or new.version_number         is distinct from old.version_number
    or new.agent_id               is distinct from old.agent_id
    or new.organization_id        is distinct from old.organization_id
  ) then
    raise exception 'ai_agent_versions % é imutável (status=%): mudança de conteúdo = versão draft nova; rollback = revert (clona + publica)',
      old.id, old.status;
  end if;
  return new;
end;
$fn$;

revoke execute on function public.fn_ai_agent_version_content_immutable() from public, anon, authenticated;

alter table public.ai_agent_versions
  drop constraint if exists ai_agent_versions_credential_id_fkey;
alter table public.ai_agent_versions
  drop column if exists credential_id;

drop view if exists public.ai_provider_credentials_safe;
drop table if exists public.ai_purpose_bindings cascade;
drop table if exists public.ai_provider_credentials cascade;

notify pgrst, 'reload schema';
