import { describe, expect, it } from "vitest";

import {
  escolherMelhorBinding,
  resolverBindingParaOrg,
  type PlatformBindingRow,
} from "./bindings";

function row(partial: Partial<PlatformBindingRow> & { purpose: string }): PlatformBindingRow {
  return {
    id: partial.id ?? "b-1",
    plan_id: partial.plan_id ?? null,
    purpose: partial.purpose,
    provider: partial.provider ?? "vercel_ai_gateway",
    credential_id: partial.credential_id ?? null,
    model_id: partial.model_id ?? "anthropic/claude-sonnet-4.5",
    base_url: partial.base_url ?? null,
    is_enabled: partial.is_enabled ?? true,
    updated_at: partial.updated_at ?? "2026-12-13T00:00:00.000Z",
  };
}

describe("escolherMelhorBinding", () => {
  it("prioritizes plan+purpose -> plan+__default__ -> global+purpose -> global+__default__", () => {
    const planId = "plan-pro";
    const rows: PlatformBindingRow[] = [
      row({ id: "g-def", plan_id: null, purpose: "__default__", model_id: "global-def" }),
      row({ id: "g-purp", plan_id: null, purpose: "sentiment_classify", model_id: "global-cls" }),
      row({ id: "p-def", plan_id: planId, purpose: "__default__", model_id: "plan-def" }),
      row({ id: "p-purp", plan_id: planId, purpose: "sentiment_classify", model_id: "plan-cls" }),
    ];

    expect(escolherMelhorBinding(rows, "sentiment_classify", planId)?.source).toBe("plan_purpose");
    expect(escolherMelhorBinding(rows, "sentiment_classify", planId)?.binding.model_id).toBe(
      "plan-cls",
    );

    expect(escolherMelhorBinding(rows, "followup_turn", planId)?.source).toBe("plan_default");
    expect(escolherMelhorBinding(rows, "followup_turn", planId)?.binding.model_id).toBe("plan-def");

    expect(escolherMelhorBinding(rows, "sentiment_classify", null)?.source).toBe("global_purpose");
    expect(escolherMelhorBinding(rows, "followup_turn", null)?.source).toBe("global_default");
  });

  it("skips disabled bindings and falls back down the precedence chain", () => {
    const planId = "plan-starter";
    const rows: PlatformBindingRow[] = [
      row({ id: "p-off", plan_id: planId, purpose: "agent_turn", is_enabled: false, model_id: "disabled" }),
      row({ id: "g-purp", plan_id: null, purpose: "agent_turn", is_enabled: true, model_id: "global-agent" }),
    ];

    const resolved = escolherMelhorBinding(rows, "agent_turn", planId);
    expect(resolved?.source).toBe("global_purpose");
    expect(resolved?.binding.model_id).toBe("global-agent");
  });

  it("ignores plan tier when subscription estado is cancelada and falls back to global", async () => {
    const canceledPool = {
      query: async (sql: string) => {
        if (sql.includes("cobranca_assinaturas")) {
          return { rows: [{ plano_id: "plan-pro", estado: "cancelada" }] };
        }
        return {
          rows: [
            row({ id: "p-purp", plan_id: "plan-pro", purpose: "agent_turn", model_id: "plan-model" }),
            row({ id: "g-purp", plan_id: null, purpose: "agent_turn", model_id: "global-model" }),
          ],
        };
      },
    };
    const resolved = await resolverBindingParaOrg({
      pool: canceledPool,
      organizationId: "org-canceled",
      purpose: "agent_turn",
    });
    expect(resolved?.source).toBe("global_purpose");
    expect(resolved?.binding.model_id).toBe("global-model");
  });
});
