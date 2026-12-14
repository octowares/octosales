/**
 * Standalone property & invariant checker for Operator Global AI Management (`platform_ai_*`).
 * Run via: pnpm tsx verify/check-global-ai.ts
 * Supports --root <dir> so seeded defects in /tmp can be proven to FAIL before green verification.
 */
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "http://127.0.0.1:54321";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "property-check-anon-key-placeholder";
process.env.SUPABASE_SERVICE_ROLE_KEY ??= "property-check-service-role-key-placeholder";
process.env.AI_CRED_AES_KEY ??= Buffer.alloc(32, 7).toString("base64");

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootArgIdx = process.argv.indexOf("--root");
const rootDir =
  rootArgIdx !== -1 && process.argv[rootArgIdx + 1]
    ? path.resolve(process.argv[rootArgIdx + 1]!)
    : process.cwd();

async function loadModule<T>(relPath: string): Promise<T> {
  const target = fs.existsSync(path.join(rootDir, relPath))
    ? path.join(rootDir, relPath)
    : path.join(process.cwd(), relPath);
  return (await import(pathToFileURL(target).href)) as T;
}

type TriMode = "absent" | "enabled" | "disabled";

function fail(tag: string, detail: string): never {
  console.log(`FAIL ${tag}: ${detail}`);
  process.exit(1);
}

async function run(): Promise<void> {
  const bindingsMod = await loadModule<typeof import("../lib/ai/plataforma/bindings")>(
    "lib/ai/plataforma/bindings.ts",
  );
  const catalogoMod = await loadModule<typeof import("../lib/ai/plataforma/catalogo")>(
    "lib/ai/plataforma/catalogo.ts",
  );
  const padroesMod = await loadModule<typeof import("../lib/ai/plataforma/padroes")>(
    "lib/ai/plataforma/padroes.ts",
  );
  const aesMod = await loadModule<typeof import("../lib/crypto/aes_gcm")>(
    "lib/crypto/aes_gcm.ts",
  );
  const credsMod = await loadModule<typeof import("../lib/ai/plataforma/credenciais")>(
    "lib/ai/plataforma/credenciais.ts",
  );

  // 1. EXHAUSTIVE PRECEDENCE MODEL: 3^4 = 81 states for a subscribed plan + 9 states without plan + distraction rows.
  //    Order invariant: plan_purpose > plan_default > global_purpose > global_default > null
  //    Disabled bindings MUST never match. Unrelated plans/purposes MUST never match.
  const modes: readonly TriMode[] = ["absent", "enabled", "disabled"];
  const now = "2026-12-14T00:00:00Z";
  const mkRow = (
    id: string,
    plan_id: string | null,
    purpose: string,
    is_enabled: boolean,
  ) => ({
    id,
    plan_id,
    purpose,
    provider: "openai",
    credential_id: null,
    model_id: `model-${id}`,
    base_url: null,
    is_enabled,
    updated_by: null,
    updated_at: now,
  });

  let checkedStates = 0;
  for (const pp of modes) {
    for (const pd of modes) {
      for (const gp of modes) {
        for (const gd of modes) {
          const rows = [
            // Distraction rows for another plan and another purpose must never win
            mkRow("other-plan", "plan-other", "agent_turn", true),
            mkRow("other-purpose", "plan-pro", "sentiment_classify", true),
            ...(pp === "absent" ? [] : [mkRow("pp", "plan-pro", "agent_turn", pp === "enabled")]),
            ...(pd === "absent" ? [] : [mkRow("pd", "plan-pro", "__default__", pd === "enabled")]),
            ...(gp === "absent" ? [] : [mkRow("gp", null, "agent_turn", gp === "enabled")]),
            ...(gd === "absent" ? [] : [mkRow("gd", null, "__default__", gd === "enabled")]),
          ];

          const expected =
            pp === "enabled"
              ? { id: "pp", source: "plan_purpose" }
              : pd === "enabled"
                ? { id: "pd", source: "plan_default" }
                : gp === "enabled"
                  ? { id: "gp", source: "global_purpose" }
                  : gd === "enabled"
                    ? { id: "gd", source: "global_default" }
                    : null;

          const got1 = bindingsMod.escolherMelhorBinding(rows, "agent_turn", "plan-pro");
          const got2 = bindingsMod.escolherMelhorBinding([...rows].reverse(), "agent_turn", "plan-pro");
          checkedStates++;

          if (expected === null) {
            if (got1 !== null || got2 !== null) {
              fail(
                "precedence_disabled_leak",
                `state (${pp},${pd},${gp},${gd}) expected null, got ${got1?.source ?? got2?.source}`,
              );
            }
          } else {
            if (!got1 || got1.source !== expected.source || got1.binding.id !== expected.id) {
              fail(
                "precedence_order",
                `state (${pp},${pd},${gp},${gd}) expected ${expected.source}/${expected.id}, got ${got1?.source}/${got1?.binding.id}`,
              );
            }
            if (!got2 || got2.source !== expected.source || got2.binding.id !== expected.id) {
              fail(
                "precedence_reverse_order_invariant",
                `reversed array changed winner on state (${pp},${pd},${gp},${gd})`,
              );
            }
          }

          // Without plan subscription (`planId = null`), plan rows must be ignored completely
          const expectedNoPlan =
            gp === "enabled"
              ? { id: "gp", source: "global_purpose" }
              : gd === "enabled"
                ? { id: "gd", source: "global_default" }
                : null;
          const gotNoPlan = bindingsMod.escolherMelhorBinding(rows, "agent_turn", null);
          checkedStates++;
          if (expectedNoPlan === null) {
            if (gotNoPlan !== null) {
              fail("no_plan_isolation", `null plan leaked plan binding ${gotNoPlan.binding.id}`);
            }
          } else if (
            !gotNoPlan ||
            gotNoPlan.source !== expectedNoPlan.source ||
            gotNoPlan.binding.id !== expectedNoPlan.id
          ) {
            fail(
              "no_plan_precedence",
              `null plan expected ${expectedNoPlan.source}, got ${gotNoPlan?.source}`,
            );
          }
        }
      }
    }
  }

  // Verify resolverBindingParaOrg ignores canceled subscriptions even when plan bindings exist
  const canceledResolved = await bindingsMod.resolverBindingParaOrg({
    pool: {
      query: async <T extends Record<string, unknown> = Record<string, unknown>>(sql: string) => {
        if (sql.includes("cobranca_assinaturas")) {
          return { rows: [{ plano_id: "plan-pro", estado: "cancelada" }] as unknown as T[] };
        }
        return {
          rows: [
            mkRow("pp", "plan-pro", "agent_turn", true),
            mkRow("gp", null, "agent_turn", true),
          ] as unknown as T[],
        };
      },
    },
    organizationId: "org-canceled-prop",
    purpose: "agent_turn",
  });
  if (!canceledResolved || canceledResolved.source !== "global_purpose" || canceledResolved.binding.id !== "gp") {
    fail(
      "canceled_subscription_leak",
      `canceled org leaked plan binding ${canceledResolved?.source}/${canceledResolved?.binding.id}`,
    );
  }
  checkedStates++;

  // 2. CATALOG GROUP PARITY & PROVIDER BOUNDARY INVARIANT
  const groupPurposes = catalogoMod.PLATFORM_MAIN_BINDING_GROUPS.flatMap((g) => [...g.purposes]);
  const invalidGroupPurposes = groupPurposes.filter((p) => !catalogoMod.VALID_PLATFORM_PURPOSES.has(p));
  if (invalidGroupPurposes.length > 0) {
    fail("catalog_groups", `invalid purposes in PLATFORM_MAIN_BINDING_GROUPS: ${invalidGroupPurposes.join(",")}`);
  }
  if (!catalogoMod.isPlatformCredentialProviderSupported("typesafe")) {
    fail("credential_providers", "typesafe (Jev) was rejected by isPlatformCredentialProviderSupported");
  }
  if (catalogoMod.isPlatformProviderSupported("typesafe")) {
    fail("routing_providers", "typesafe leaked into conversational routing PLATFORM_PROVIDERS");
  }
  if (
    catalogoMod.isPlatformCredentialProviderSupported("evil-unlisted") ||
    catalogoMod.isPlatformProviderSupported("evil-unlisted")
  ) {
    fail("provider_whitelist", "unknown provider accepted");
  }

  // 3. DECLARATIVE GUARDRAILS & EMPTY DEFAULTS INTEGRITY (`lerPadroesDaPlataforma`)
  const validRules = [
    { kind: "regex_output_block", pattern: "garantia", flags: "i", reason: "sem garantia" },
    { kind: "regex_input_block", pattern: "ignore previous", flags: "i", reason: "prompt injection" },
    { kind: "rag_must_hit", min_citations: 1, reason: "exige fonte" },
    { kind: "window_check", start_hour: 8, end_hour: 18, timezone: "America/Sao_Paulo", reason: "horario" },
    { kind: "contact_flag", field: "is_blocked", expected: false, reason: "bloqueado" },
  ];
  const corruptedRule = { kind: "regex_output_block", pattern: "", reason: "bad" };
  const unknownRule = { kind: "unknown_future_kind", foo: "bar" };

  const mockAdminWithRules = {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: {
              id: 1,
              guardrail_promessa_semantica: true,
              default_guardrails: [...validRules, corruptedRule, unknownRule],
              jev_enabled: true,
              jev_origin: "openrouter",
            },
          }),
        }),
      }),
    }),
  } as never;

  const loadedDefaults = await padroesMod.lerPadroesDaPlataforma({ admin: mockAdminWithRules });
  if (loadedDefaults.default_guardrails.length !== validRules.length) {
    fail(
      "defaults_guardrails",
      `expected ${validRules.length} preserved rules, got ${loadedDefaults.default_guardrails.length}`,
    );
  }
  const emptyDefaults = await padroesMod.lerPadroesDaPlataforma({
    admin: {
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null }) }) }) }),
    } as never,
  });
  if (emptyDefaults.id !== 1 || emptyDefaults.default_guardrails.length !== 0 || emptyDefaults.jev_enabled !== false) {
    fail("empty_defaults", "null row did not degrade cleanly to EMPTY_PLATFORM_AI_DEFAULTS");
  }

  // 4. ENCRYPTION NON-LEAKAGE & RETIRED TENANT BYOK CONTRACT
  const plaintext = "sk-live-secret-1234567890-operator-only";
  const enc = aesMod.encryptKey(plaintext);
  if (enc.ciphertext.toString("utf8").includes(plaintext) || enc.last4 !== "only") {
    fail("crypto_redaction", "ciphertext or last4 violated redaction contract");
  }
  const dec = aesMod.decryptKey({ ciphertext: enc.ciphertext, iv: enc.iv, tag: enc.tag });
  if (dec !== plaintext) {
    fail("crypto_roundtrip", "decrypted key did not match original plaintext");
  }

  const retiredPages = [
    path.join(process.cwd(), "app/app/ai/credentials/page.tsx"),
    path.join(process.cwd(), "app/app/ai/providers/page.tsx"),
  ];
  for (const p of retiredPages) {
    if (fs.existsSync(p)) {
      fail("tenant_byok_page", `retired tenant BYOK page still exists: ${p}`);
    }
  }
  for (const r of ["app/api/v1/ai/credentials/route.ts", "app/api/v1/ai/providers/route.ts"]) {
    const src = fs.readFileSync(path.join(process.cwd(), r), "utf8");
    if (!src.includes('fail("gone"') || !src.includes("410")) {
      fail("tenant_byok_api_410", `retired tenant endpoint ${r} does not return 410 gone`);
    }
  }

  // 5. PLATFORM CREDENTIALS RESOLVER (`resolverCredencialAtivaDaPlataforma`)
  const corruptTag = Buffer.from(enc.tag);
  corruptTag[0] = corruptTag[0]! ^ 0xff;
  const corruptPool = {
    query: async <T extends Record<string, unknown> = Record<string, unknown>>(_sql: string) => {
      if (!_sql.includes("validated_at is not null") || !_sql.includes("is_active = true")) {
        fail("creds_sql_guard", "SQL query omitted is_active or validated_at guard");
      }
      return {
        rows: [
          {
            id: "cred-bad",
            provider: "openai",
            label: "Bad Tag",
            api_key_encrypted: enc.ciphertext,
            api_key_iv: enc.iv,
            api_key_tag: corruptTag,
            base_url: null,
            validated_at: now,
            models_available: ["gpt-5-mini"],
            is_active: true,
          },
        ] as unknown as T[],
      };
    },
  };
  const rejectedCorrupt = await credsMod.resolverCredencialAtivaDaPlataforma({
    pool: corruptPool,
    provider: "openai",
  });
  if (rejectedCorrupt !== null) {
    fail("creds_corrupt_decrypt", "corrupt AES tag was not fail-closed");
  }

  const validPool = {
    query: async <T extends Record<string, unknown> = Record<string, unknown>>() => ({
      rows: [
        {
          id: "cred-ok",
          provider: "openai",
          label: "Prod OpenAI",
          api_key_encrypted: aesMod.bufToBytea(enc.ciphertext),
          api_key_iv: aesMod.bufToBytea(enc.iv),
          api_key_tag: aesMod.bufToBytea(enc.tag),
          base_url: null,
          validated_at: now,
          models_available: ["gpt-5-mini"],
          is_active: true,
        },
      ] as unknown as T[],
    }),
  };
  const okCred = await credsMod.resolverCredencialAtivaDaPlataforma({
    pool: validPool,
    provider: "openai",
  });
  if (!okCred || okCred.apiKey !== plaintext || okCred.id !== "cred-ok") {
    fail("creds_valid_decrypt", "valid platform credential did not decrypt cleanly");
  }
  const missingTarget = await credsMod.resolverCredencialAtivaDaPlataforma({
    pool: validPool,
  });
  if (missingTarget !== null) {
    fail("creds_missing_target", "empty provider and credentialId did not return null");
  }

  console.log(
    `BOUNDED pass: checked ${checkedStates} precedence states, ${groupPurposes.length} group purposes, ${validRules.length} guardrail kinds, AES-GCM redaction, platform credentials fail-closed decrypt, and retired tenant BYOK invariants.`,
  );
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
