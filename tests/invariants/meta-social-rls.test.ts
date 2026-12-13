import { describe, expect, it } from "vitest";
import { sql } from "./gov-helpers";

describe("meta_social schema e isolamento server-only", () => {
  it("mantém meta_social_oauth_nonces e meta_data_deletion_requests inacessíveis via PostgREST", () => {
    for (const table of ["meta_social_oauth_nonces", "meta_data_deletion_requests"]) {
      for (const role of ["anon", "authenticated"]) {
        expect(
          sql(`select has_table_privilege('${role}', 'public.${table}', 'SELECT')`),
        ).toBe("f");
        expect(
          sql(`select has_table_privilege('${role}', 'public.${table}', 'INSERT')`),
        ).toBe("f");
      }
      expect(
        sql(
          `select relrowsecurity from pg_class where oid = 'public.${table}'::regclass`,
        ),
      ).toBe("t");
    }

    sql(`
      insert into auth.users (id, email) values
        ('10000000-0000-4000-8000-000000000199', 'nonce-tester@example.com')
      on conflict (id) do nothing;
      insert into organizations (id, slug, legal_name, display_name) values
        ('10000000-0000-4000-8000-000000000101','meta-social-a','Meta Social A','Meta Social A'),
        ('10000000-0000-4000-8000-000000000102','meta-social-b','Meta Social B','Meta Social B');
      insert into meta_social_oauth_nonces (nonce, organization_id, user_id, expira_em) values
        ('nonce-test-rls-a', '10000000-0000-4000-8000-000000000101', '10000000-0000-4000-8000-000000000199', now() + interval '10 minutes');
    `);

    expect(() =>
      sql(`set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000199"}', false);
        select nonce from meta_social_oauth_nonces;`),
    ).toThrow();
  });

  it("impõe unicidade parcial ativa de meta_social_account_id em channel_sessions", () => {
    sql(`
      insert into organizations (id, slug, legal_name, display_name) values
        ('10000000-0000-4000-8000-000000000201','meta-social-u1','U1','U1'),
        ('10000000-0000-4000-8000-000000000202','meta-social-u2','U2','U2');
      insert into channel_sessions (organization_id, provider, waha_session_name, meta_social_account_id, webhook_path_token, webhook_secret_encrypted) values
        ('10000000-0000-4000-8000-000000000201', 'meta_social', 'ms-u1', 'ig_123456', 'tok_ms_u1', '\\x00');
    `);

    expect(() =>
      sql(`insert into channel_sessions (organization_id, provider, waha_session_name, meta_social_account_id, webhook_path_token, webhook_secret_encrypted) values
        ('10000000-0000-4000-8000-000000000202', 'meta_social', 'ms-u2', 'ig_123456', 'tok_ms_u2', '\\x00');`),
    ).toThrow();
  });

  it("bloqueia escrita de meta_social_* em channel_sessions pelo papel authenticated", () => {
    sql(`
      insert into auth.users (id, email) values
        ('10000000-0000-4000-8000-000000000399', 'admin-ms@example.com')
      on conflict (id) do nothing;
      insert into organizations (id, slug, legal_name, display_name) values
        ('10000000-0000-4000-8000-000000000301','meta-social-adm','Admin MS','Admin MS');
      insert into organization_members (organization_id, user_id, role) values
        ('10000000-0000-4000-8000-000000000301', '10000000-0000-4000-8000-000000000399', 'admin');
    `);

    expect(() =>
      sql(`set role authenticated;
        select set_config('request.jwt.claims', '{"sub":"10000000-0000-4000-8000-000000000399"}', false);
        insert into channel_sessions (organization_id, provider, meta_social_account_id, webhook_path_token, webhook_secret_encrypted) values
          ('10000000-0000-4000-8000-000000000301', 'meta_social', 'ig_forged', 'tok_forged', '\\x00');`),
    ).toThrow(/canal_ligacao_ao_provedor_e_do_servidor/);
  });
});
