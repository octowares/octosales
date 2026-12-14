import { describe, expect, it, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const mockRequireSupportWrite = vi.fn(async () => null);
const mockRequirePlatformAdmin = vi.fn(async () => ({
  user: { id: "11111111-1111-4000-8000-000000000001" },
  platformAdmin: { user_id: "11111111-1111-4000-8000-000000000001", scope: "full", mfa_required: true },
}));
const mockRequirePlatformAdminEscrita = vi.fn(async () => ({
  user: { id: "11111111-1111-4000-8000-000000000001" },
  platformAdmin: { user_id: "11111111-1111-4000-8000-000000000001", scope: "full", mfa_required: true },
}));
const mockAudit = vi.fn(async () => undefined);

vi.mock("@/lib/impersonate/support", () => ({
  requireSupportWrite: () => mockRequireSupportWrite(),
}));

vi.mock("@/lib/auth/requirePlatformAdmin", () => ({
  requirePlatformAdmin: () => mockRequirePlatformAdmin(),
  requirePlatformAdminEscrita: () => mockRequirePlatformAdminEscrita(),
  falhaDaEscritaDePlatformAdmin: vi.fn((err: unknown, requestId?: string) =>
    Response.json(
      { ok: false, error: { code: "forbidden", message: String(err) }, meta: { requestId } },
      { status: 403 },
    ),
  ),
}));

vi.mock("@/lib/audit", () => ({
  audit: (...args: unknown[]) => mockAudit(...args),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: vi.fn(() => ({
    from: vi.fn(() => ({
      select: vi.fn(() => ({
        is: vi.fn(() => ({
          order: vi.fn(() => ({ data: [], error: null })),
        })),
        order: vi.fn(() => ({ data: [], error: null })),
      })),
    })),
  })),
}));

const mockListarCreds = vi.fn(async () => []);
const mockSalvarCred = vi.fn();
const mockAtualizarCred = vi.fn();
const mockRemoverCred = vi.fn();
const mockRevalidarCred = vi.fn();

vi.mock("@/lib/ai/plataforma/credenciais", () => ({
  listarCredenciaisDaPlataforma: () => mockListarCreds(),
  salvarCredencialDaPlataforma: (...args: unknown[]) => mockSalvarCred(...args),
  atualizarCredencialDaPlataforma: (...args: unknown[]) => mockAtualizarCred(...args),
  removerCredencialDaPlataforma: (...args: unknown[]) => mockRemoverCred(...args),
  revalidarCredencialDaPlataforma: (...args: unknown[]) => mockRevalidarCred(...args),
}));

const mockListarBindings = vi.fn(async () => []);
const mockSalvarBindings = vi.fn();

vi.mock("@/lib/ai/plataforma/bindings", () => ({
  listarBindingsDaPlataforma: () => mockListarBindings(),
  salvarBindingsDaPlataforma: (...args: unknown[]) => mockSalvarBindings(...args),
}));

const mockLerPadroes = vi.fn(async () => ({ id: 1, jev_enabled: false, jev_origin: "typesafe", default_guardrails: [] }));
const mockSalvarPadroes = vi.fn(async (_a: unknown, _u: unknown, patch: unknown) => ({ id: 1, ...patch }));
const mockLerPlaybook = vi.fn(async () => ({ versionId: null, content: null, updatedAt: null, history: [] }));
const mockPublicarPlaybook = vi.fn(async () => ({ versionId: "v-1", content: "## Regra", updatedAt: "now", history: [] }));
const mockReverterPlaybook = vi.fn(async () => ({ versionId: "v-0", content: "## Old", updatedAt: "now", history: [] }));

vi.mock("@/lib/ai/plataforma/padroes", () => ({
  lerPadroesDaPlataforma: () => mockLerPadroes(),
  salvarPadroesDaPlataforma: (...args: unknown[]) => mockSalvarPadroes(...args),
}));

vi.mock("@/lib/ai/plataforma/playbook", () => ({
  lerPlaybookDaPlataforma: () => mockLerPlaybook(),
  publicarPlaybookDaPlataforma: (...args: unknown[]) => mockPublicarPlaybook(...args),
  reverterPlaybookDaPlataforma: (...args: unknown[]) => mockReverterPlaybook(...args),
}));

function reqJson(body: unknown, url = "http://localhost/api/v1/admin/ai"): NextRequest {
  return {
    json: async () => body,
    nextUrl: new URL(url),
  } as unknown as NextRequest;
}

describe("admin AI API routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireSupportWrite.mockResolvedValue(null);
  });

  it("POST /credentials validates key and rejects unknown provider cleanly", async () => {
    const { POST } = await import("./credentials/route");

    const bad = await POST(
      reqJson({ provider: "unknown_llm", label: "Test", api_key: "sk-123" }),
    );
    expect(bad.status).toBe(422);

    mockSalvarCred.mockResolvedValueOnce({
      ok: true,
      models: ["anthropic/claude-sonnet-4.5"],
      credential: {
        id: "22222222-2222-4000-8000-000000000002",
        provider: "vercel_ai_gateway",
        label: "GW",
        api_key_last4: "4567",
      },
    });
    const okRes = await POST(
      reqJson({ provider: "vercel_ai_gateway", label: "GW", api_key: "gw-secret-4567" }),
    );
    expect(okRes.status).toBe(201);
    const json = (await okRes.json()) as { data: { credential: { api_key_last4: string } } };
    expect(json.data.credential.api_key_last4).toBe("4567");
    expect(mockAudit).toHaveBeenCalledTimes(1);
  });

  it("PATCH /credentials/[id] rejects invalid UUID and updates active credential", async () => {
    const { PATCH, DELETE } = await import("./credentials/[id]/route");

    const badUuid = await PATCH(reqJson({ is_active: false }), {
      params: Promise.resolve({ id: "not-a-uuid" }),
    });
    expect(badUuid.status).toBe(400);

    mockAtualizarCred.mockResolvedValueOnce({
      ok: true,
      credential: { id: "22222222-2222-4000-8000-000000000002", is_active: false },
    });
    const patchRes = await PATCH(reqJson({ is_active: false }), {
      params: Promise.resolve({ id: "22222222-2222-4000-8000-000000000002" }),
    });
    expect(patchRes.status).toBe(200);

    mockRemoverCred.mockResolvedValueOnce({ ok: true });
    const delRes = await DELETE(reqJson({}), {
      params: Promise.resolve({ id: "22222222-2222-4000-8000-000000000002" }),
    });
    expect(delRes.status).toBe(200);
  });

  it("POST /credentials/[id]/revalidate returns 422 on invalid key and 200 on success", async () => {
    const { POST } = await import("./credentials/[id]/revalidate/route");
    const credId = "22222222-2222-4000-8000-000000000002";

    mockRevalidarCred.mockResolvedValueOnce({ ok: false, error: "auth_failed_401", status: 422 });
    const failRes = await POST(reqJson({}), { params: Promise.resolve({ id: credId }) });
    expect(failRes.status).toBe(422);

    mockRevalidarCred.mockResolvedValueOnce({
      ok: true,
      credential: { id: credId, models_available: ["gpt-5-mini"] },
    });
    const okRes = await POST(reqJson({}), { params: Promise.resolve({ id: credId }) });
    expect(okRes.status).toBe(200);
  });

  it("PUT /models saves global + per-plan bindings and rejects unknown purposes", async () => {
    const { PUT } = await import("./models/route");

    const invalidPurpose = await PUT(
      reqJson({
        bindings: [
          { plan_id: null, purpose: "unknown_point", provider: "openai", model_id: "gpt-5-mini" },
        ],
      }),
    );
    expect(invalidPurpose.status).toBe(400);

    const mismatchPair = await PUT(
      reqJson({
        bindings: [
          { plan_id: null, purpose: "__default__", provider: "anthropic", model_id: "gpt-4o-mini" },
        ],
      }),
    );
    expect(mismatchPair.status).toBe(422);

    mockSalvarBindings.mockResolvedValueOnce([
      { plan_id: null, purpose: "__default__", provider: "vercel_ai_gateway", model_id: "anthropic/claude-sonnet-4.5" },
    ]);
    const valid = await PUT(
      reqJson({
        bindings: [
          {
            plan_id: null,
            purpose: "__default__",
            provider: "vercel_ai_gateway",
            model_id: "anthropic/claude-sonnet-4.5",
          },
        ],
      }),
    );
    expect(valid.status).toBe(200);
    expect(mockSalvarBindings).toHaveBeenCalledTimes(1);
  });

  it("PUT /defaults persists live guardrails/params and publishes playbook layer", async () => {
    const { PUT } = await import("./defaults/route");

    const emptyRes = await PUT(reqJson({}));
    expect(emptyRes.status).toBe(400);

    const res = await PUT(
      reqJson({
        defaults: {
          guardrail_jailbreak: true,
          default_temperature: 0.3,
          jev_enabled: true,
          jev_origin: "openrouter",
        },
        playbook_content: "## Identidade\nAtendimento padrão.",
      }),
    );
    expect(res.status).toBe(200);
    expect(mockSalvarPadroes).toHaveBeenCalledTimes(1);
    expect(mockPublicarPlaybook).toHaveBeenCalledTimes(1);
    expect(mockAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-/),
      }),
    );
  });
});
