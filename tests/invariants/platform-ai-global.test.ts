import { randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { replyFixture } from "../support/autonomia-fixture";
import { comoServidor } from "./cobranca-helpers";
import { seedGov, sql } from "./gov-helpers";

/**
 * IA GLOBAL DA PLATAFORMA (migration 9714):
 * - Remove BYOK de tenant (`ai_provider_credentials`, `ai_provider_credentials_safe`,
 *   `ai_purpose_bindings`, `ai_agent_versions.credential_id`, `fn_molde_de_ia_na_org_nova`).
 * - Cria `platform_ai_credentials`, `platform_ai_credentials_safe`, `platform_ai_bindings`,
 *   `platform_ai_defaults`, acessíveis APENAS via `service_role` (zero grant/policy para `anon`/`authenticated`).
 * - Atualiza `fn_seed_org_llm_defaults` e `fn_publish_ai_agent_version`.
 */

const pool = new pg.Pool({
  connectionString: `postgresql://postgres:postgres@127.0.0.1:${process.env.TEST_DB_PORT ?? 54329}/postgres`,
  max: 4,
});

function queryAs(role: "anon" | "authenticated", statement: string): boolean {
  try {
    sql(`
      set role ${role};
      ${statement}
    `);
    return true;
  } catch {
    return false;
  }
}

describe("platform AI global schema & security (9714)", () => {
  beforeAll(() => {
    seedGov();
  });

  beforeEach(async () => {
    await pool.query("delete from public.platform_ai_bindings");
    await pool.query("delete from public.platform_ai_credentials");
    await pool.query("delete from public.platform_ai_defaults");
  });

  afterAll(async () => {
    await pool.end();
  });

  it("legacy BYOK objects do not exist anymore", async () => {
    const { rows: tables } = await pool.query<{ relname: string }>(
      `select relname from pg_class c
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
       where c.relname in ('ai_provider_credentials', 'ai_provider_credentials_safe', 'ai_purpose_bindings')`,
    );
    expect(tables).toEqual([]);

    const { rows: cols } = await pool.query<{ column_name: string }>(
      `select column_name from information_schema.columns
       where table_schema = 'public' and table_name = 'ai_agent_versions' and column_name = 'credential_id'`,
    );
    expect(cols).toEqual([]);

    const { rows: fns } = await pool.query<{ proname: string }>(
      `select proname from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace and n.nspname = 'public'
       where p.proname = 'fn_molde_de_ia_na_org_nova'`,
    );
    expect(fns).toEqual([]);
  });

  it("platform_ai_* tables and safe view exist with RLS enabled and deny anon/authenticated", async () => {
    const { rows } = await pool.query<{ relname: string; relrowsecurity: boolean }>(
      `select relname, relrowsecurity from pg_class c
       join pg_namespace n on n.oid = c.relnamespace and n.nspname = 'public'
       where relname in ('platform_ai_credentials', 'platform_ai_bindings', 'platform_ai_defaults')
       order by relname`,
    );
    expect(rows).toEqual([
      { relname: "platform_ai_bindings", relrowsecurity: true },
      { relname: "platform_ai_credentials", relrowsecurity: true },
      { relname: "platform_ai_defaults", relrowsecurity: true },
    ]);

    for (const target of [
      "platform_ai_credentials",
      "platform_ai_credentials_safe",
      "platform_ai_bindings",
      "platform_ai_defaults",
    ]) {
      expect(queryAs("anon", `select count(*) from public.${target};`)).toBe(false);
      expect(queryAs("authenticated", `select count(*) from public.${target};`)).toBe(false);
    }
  });

  it("service_role can manage platform_ai_credentials, plan/global platform_ai_bindings, and singleton defaults", async () => {
    const credId = randomUUID();
    const planId = randomUUID();
    sql(
      comoServidor(`
        insert into public.cobranca_planos (id, nome, intervalo, preco_cents)
        values ('${planId}', 'Pro-${planId.slice(0, 8)}', 'mes', 9900);

        insert into public.platform_ai_credentials
          (id, provider, label, api_key_encrypted, api_key_iv, api_key_tag, api_key_last4, validated_at, models_available)
        values
          ('${credId}', 'vercel_ai_gateway', 'Main GW', '\\x01'::bytea, '\\x02'::bytea, '\\x03'::bytea, '7890', now(), array['anthropic/claude-sonnet-4.5']);

        insert into public.platform_ai_bindings (plan_id, purpose, provider, credential_id, model_id, is_enabled)
        values
          (null, '__default__', 'vercel_ai_gateway', '${credId}', 'anthropic/claude-sonnet-4.5', true),
          ('${planId}', '__default__', 'openai', null, 'gpt-5-mini', true);

        insert into public.platform_ai_defaults (id, guardrail_promessa_semantica, jev_enabled, jev_origin)
        values (1, true, true, 'openrouter')
        on conflict (id) do update set guardrail_promessa_semantica = excluded.guardrail_promessa_semantica;
      `),
    );

    const { rows: safeRows } = await pool.query(
      "select id, provider, api_key_last4 from public.platform_ai_credentials_safe where id = $1",
      [credId],
    );
    expect(safeRows).toEqual([
      { id: credId, provider: "vercel_ai_gateway", api_key_last4: "7890" },
    ]);

    await expect(
      pool.query(
        `insert into public.platform_ai_bindings (plan_id, purpose, provider, model_id)
         values (null, '__default__', 'anthropic', 'claude-sonnet-4-6')`,
      ),
    ).rejects.toThrow();

    await expect(
      pool.query("insert into public.platform_ai_defaults (id) values (2)"),
    ).rejects.toThrow(/platform_ai_defaults_singleton/);
  });

  it("fn_seed_org_llm_defaults reads global __default__ platform binding for newly created orgs", async () => {
    await pool.query(
      `insert into public.platform_ai_bindings (plan_id, purpose, provider, model_id, is_enabled)
       values (null, '__default__', 'vercel_ai_gateway', 'openai/gpt-5-mini', true)`,
    );

    const orgId = randomUUID();
    sql(
      comoServidor(`
        insert into public.organizations (id, slug, legal_name, display_name, status)
        values ('${orgId}', 'global-seed-${orgId.slice(0, 8)}', 'Global Seed Ltd', 'Global Seed', 'active');
      `),
    );

    const { rows } = await pool.query<{ llm: { provider: string; default_model: string } }>(
      "select settings->'llm' as llm from public.organizations where id = $1",
      [orgId],
    );
    expect(rows[0]?.llm).toEqual({
      provider: "vercel_ai_gateway",
      default_model: "openai/gpt-5-mini",
    });
  });

  it("fn_publish_ai_agent_version accepts vercel_ai_gateway and platform credential flag without credential_id", async () => {
    const f = await replyFixture(pool);
    await pool.query("update public.channel_sessions set status = 'WORKING' where id = $1", [f.channel]);
    const draftId = randomUUID();
    await pool.query(
      `insert into public.ai_agent_versions
         (id, organization_id, agent_id, version_number, system_prompt, provider, model, channel_session_id, status)
       values ($1, $2, $3, 2, 'Atenda bem.', 'vercel_ai_gateway', 'anthropic/claude-sonnet-4.5', $4, 'draft')`,
      [draftId, f.org, f.agent, f.channel],
    );

    await expect(
      pool.query("select * from public.fn_publish_ai_agent_version($1, $2, $3, false, null)", [
        f.org,
        f.agent,
        draftId,
      ]),
    ).rejects.toThrow(/credential_missing/);

    const { rows } = await pool.query(
      "select * from public.fn_publish_ai_agent_version($1, $2, $3, true, null)",
      [f.org, f.agent, draftId],
    );
    expect(rows[0]?.version_id).toBe(draftId);
  });
});
