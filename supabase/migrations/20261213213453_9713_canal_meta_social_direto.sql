-- manifest: canal direto Meta Social (`meta_social` — Instagram Direct e Facebook Messenger via Graph API), nonces OAuth de uso único e recibos de exclusão de dados (App Review).
--
-- ─── O que entra ───────────────────────────────────────────────────────────
--
--   1. Três colunas em `channel_sessions`:
--      - `meta_social_account_id`: ID da página do Facebook ou da conta IG
--        profissional (`sessionRef` do canal, casa com `entry.id` do webhook).
--      - `meta_social_token_encrypted`: Page Access Token cifrado por
--        `fn_encrypt_oauth` (`lib/webhooks/secrets.ts`). Nunca volta à tela.
--      - `meta_social_fb_user_id`: App-Scoped User ID do usuário Meta que
--        autorizou a conexão (usado pelos callbacks `deauthorize` e
--        `data-deletion` da Meta App Review).
--   2. `'meta_social'` no vocabulário de `channel_sessions_provider_check`,
--      `channel_sessions_provider_ref_check` e `webhook_events_log_provider_check`.
--   3. Índice único parcial entre conexões ativas para `meta_social_account_id`
--      e índice parcial para `meta_social_fb_user_id`.
--   4. `public.meta_social_oauth_nonces`: nonces de uso único do `state` OAuth
--      (mesmo desenho de `calendar_oauth_nonces`), exclusivo do servidor.
--   5. `public.meta_data_deletion_requests`: recibos da solicitação de exclusão
--      de dados exigida pela Meta App Review (`url` + `confirmation_code`).

alter table public.channel_sessions
  add column if not exists meta_social_account_id text,
  add column if not exists meta_social_token_encrypted bytea,
  add column if not exists meta_social_fb_user_id text;

do $$
begin
  if to_regclass('public.channel_sessions') is not null then
    comment on column public.channel_sessions.meta_social_account_id is
      'ID da conta social na Meta (IG Business Account ID ou Facebook Page ID). É o sessionRef de meta_social.';
    comment on column public.channel_sessions.meta_social_token_encrypted is
      'Page Access Token da Meta cifrado por fn_encrypt_oauth. Nunca volta para a tela nem para o log.';
    comment on column public.channel_sessions.meta_social_fb_user_id is
      'App-Scoped User ID na Meta de quem autorizou a conexão; indexado para callbacks de deauthorize e data-deletion.';
  end if;
end
$$;

-- ─── Vocabulário do provider e referência ──────────────────────────────────
do $$
begin
  alter table public.channel_sessions drop constraint if exists channel_sessions_provider_check;
  alter table public.channel_sessions add constraint channel_sessions_provider_check
    check (provider = any (array['waha'::text, 'meta_cloud'::text, 'zernio'::text,
                                 'wacalls'::text, 'zernio_social'::text, 'datafy'::text,
                                 'telegram'::text, 'webchat'::text, 'meta_social'::text]));

  alter table public.channel_sessions drop constraint if exists channel_sessions_provider_ref_check;
  alter table public.channel_sessions add constraint channel_sessions_provider_ref_check check (
    (provider = 'waha'        and waha_session_name      is not null) or
    (provider = 'meta_cloud'  and meta_phone_number_id   is not null) or
    (provider in ('zernio', 'zernio_social') and zernio_account_id is not null) or
    (provider = 'wacalls'     and wacalls_session_id     is not null) or
    (provider = 'datafy'      and datafy_phone_number_id is not null) or
    (provider = 'telegram'    and telegram_bot_id        is not null) or
    (provider = 'webchat'     and webchat_public_key     is not null) or
    (provider = 'meta_social' and meta_social_account_id is not null)
  );
end
$$;

-- ─── Arquivo de webhooks aceita `meta_social` ────────────────────────────────
do $$
begin
  alter table public.webhook_events_log drop constraint if exists webhook_events_log_provider_check;
  alter table public.webhook_events_log add constraint webhook_events_log_provider_check
    check (provider in (
      'waha', 'nuvemshop', 'generic', 'meta_cloud', 'zernio', 'datafy',
      'stripe', 'asaas', 'efi', 'telegram', 'meta_social'
    ));
end
$$;

-- ─── Uma conta social ativa por instalação e lookup por fb_user_id ─────────
create unique index if not exists channel_sessions_meta_social_account_id_ativo_unique
  on public.channel_sessions (meta_social_account_id)
  where archived_at is null and meta_social_account_id is not null;

create index if not exists idx_channel_sessions_meta_social_fb_user_id
  on public.channel_sessions (meta_social_fb_user_id)
  where archived_at is null and meta_social_fb_user_id is not null;

-- ─── Nonces de uso único do OAuth direto Meta Social ─────────────────────────
create table if not exists public.meta_social_oauth_nonces (
  nonce text primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  expira_em timestamptz not null,
  usado_em timestamptz not null default now()
);

comment on table public.meta_social_oauth_nonces is
  'Nonces de state do OAuth direto Meta Social já usados. Chave primária no nonce recusa replay.';

create index if not exists meta_social_oauth_nonces_expiracao_idx
  on public.meta_social_oauth_nonces (expira_em);

alter table public.meta_social_oauth_nonces enable row level security;
revoke all on public.meta_social_oauth_nonces from anon, authenticated;
grant select, insert, update, delete on table public.meta_social_oauth_nonces to service_role;

drop policy if exists meta_social_oauth_nonces_ninguem_le on public.meta_social_oauth_nonces;
create policy meta_social_oauth_nonces_ninguem_le
  on public.meta_social_oauth_nonces
  for select
  using (false);

-- ─── Recibos de exclusão de dados (Meta App Review) ──────────────────────────
create table if not exists public.meta_data_deletion_requests (
  confirmation_code text primary key,
  fb_user_id_hash text not null,
  status text not null default 'completed' check (status in ('pending', 'completed')),
  affected_sessions_count integer not null default 0,
  completed_at timestamptz,
  created_at timestamptz not null default now()
);

comment on table public.meta_data_deletion_requests is
  'Recibos de solicitação de exclusão de dados recebidos via callback signed_request da Meta App Review.';

create index if not exists idx_meta_data_deletion_requests_created_at
  on public.meta_data_deletion_requests (created_at desc);

alter table public.meta_data_deletion_requests enable row level security;
revoke all on public.meta_data_deletion_requests from anon, authenticated;
grant select, insert, update, delete on table public.meta_data_deletion_requests to service_role;

drop policy if exists meta_data_deletion_requests_ninguem_le on public.meta_data_deletion_requests;
create policy meta_data_deletion_requests_ninguem_le
  on public.meta_data_deletion_requests
  for select
  using (false);

-- ─── Credenciais de canal social direto são exclusivas do servidor ─────────────
create or replace function public.fn_channel_sessions_ligacao_ao_provedor_e_do_servidor()
returns trigger language plpgsql set search_path = public, pg_temp as $fn$
begin
  if current_user not in ('authenticated', 'anon') then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' then
    if old.zernio_credencial_da_instalacao then
      raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.zernio_credencial_da_instalacao
       or new.zernio_account_id is not null
       or new.zernio_profile_id is not null
       or new.zernio_webhook_id is not null
       or new.meta_token_encrypted is not null
       or new.meta_phone_number_id is not null
       or new.meta_waba_id is not null
       or new.meta_connection_origin is not null
       or new.meta_social_account_id is not null
       or new.meta_social_token_encrypted is not null
       or new.meta_social_fb_user_id is not null then
      raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
    end if;
    return new;
  end if;
  if (new.zernio_credencial_da_instalacao, new.zernio_account_id, new.zernio_profile_id, new.zernio_webhook_id)
       is distinct from
     (old.zernio_credencial_da_instalacao, old.zernio_account_id, old.zernio_profile_id, old.zernio_webhook_id)
     or (new.meta_token_encrypted, new.meta_phone_number_id, new.meta_waba_id, new.meta_connection_origin)
       is distinct from
     (old.meta_token_encrypted, old.meta_phone_number_id, old.meta_waba_id, old.meta_connection_origin)
     or (new.meta_social_account_id, new.meta_social_token_encrypted, new.meta_social_fb_user_id)
       is distinct from
     (old.meta_social_account_id, old.meta_social_token_encrypted, old.meta_social_fb_user_id)
     or (old.zernio_credencial_da_instalacao and
         (new.archived_at, new.provider, new.organization_id, new.phone_number)
           is distinct from
         (old.archived_at, old.provider, old.organization_id, old.phone_number)) then
    raise exception 'canal_ligacao_ao_provedor_e_do_servidor' using errcode = '42501';
  end if;
  return new;
end;
$fn$;

revoke execute on function public.fn_channel_sessions_ligacao_ao_provedor_e_do_servidor() from public, anon, authenticated;

notify pgrst, 'reload schema';
