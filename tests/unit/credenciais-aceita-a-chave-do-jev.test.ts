/**
 * POST /api/v1/ai/credentials ACEITA A CHAVE DO JEV — e continua recusando o resto.
 *
 * O Jev ficou fora de `PROVEDORES` de propósito (ele não conversa), mas a chave
 * dele se cadastra na mesma tela. Com o `z.enum` preso só em quem conversa, a
 * rota devolveria 422 e o cartão do Jev não teria onde guardar a chave — a
 * repetição exata do defeito da OpenRouter que a lista única veio fechar.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { POST as POST_TENANT } from "@/app/api/v1/ai/credentials/route";
import { POST as POST_ADMIN } from "@/app/api/v1/admin/ai/credentials/route";
import { salvarCredencialDaPlataforma } from "@/lib/ai/plataforma/credenciais";
import { requireRole } from "@/lib/auth/require-role";
import { requirePlatformAdminEscrita } from "@/lib/auth/requirePlatformAdmin";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/auth/requirePlatformAdmin", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  requirePlatformAdminEscrita: vi.fn(),
}));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/ai/plataforma/credenciais", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  salvarCredencialDaPlataforma: vi.fn(async () => ({
    ok: true,
    credential: { id: "cred-jev", provider: "typesafe", label: "Jev", api_key_last4: "c0de" },
    models: [],
  })),
}));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(async () => undefined) }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({}) }));

const ORG = "11111111-1111-4111-8111-111111111111";
const ADMIN_USER = "22222222-2222-4222-8222-222222222222";

function postarAdmin(corpo: unknown) {
  return POST_ADMIN(
    new NextRequest("http://localhost/api/v1/admin/ai/credentials", {
      method: "POST",
      body: JSON.stringify(corpo),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(requireRole).mockResolvedValue({
    ok: true,
    org: { orgId: ORG, role: "admin", name: "Org" },
    user: { id: "actor", idioma: "pt-BR" },
  } as Awaited<ReturnType<typeof requireRole>>);
  vi.mocked(requirePlatformAdminEscrita).mockResolvedValue({
    user: { id: ADMIN_USER, email: "op@octo.local" },
  } as never);
});

describe("POST /api/v1/ai/credentials (tenant BYOK removido)", () => {
  it("responde 410 Gone para qualquer tenant", async () => {
    const res = await POST_TENANT();
    expect(res.status).toBe(410);
    expect(salvarCredencialDaPlataforma).not.toHaveBeenCalled();
  });
});

describe("POST /api/v1/admin/ai/credentials (operador)", () => {
  it("aceita provider=typesafe e guarda pelo miolo da plataforma", async () => {
    const res = await postarAdmin({ provider: "typesafe", label: "Jev", api_key: "apikey_de_teste_123456" });
    expect(res.status).toBe(201);
    expect(salvarCredencialDaPlataforma).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ provider: "typesafe", actorUserId: ADMIN_USER, apiKey: "apikey_de_teste_123456" }),
    );
  });

  it("provedor desconhecido segue recusado (422)", async () => {
    const res = await postarAdmin({ provider: "foobar", label: "X", api_key: "chave-qualquer-123" });
    expect(res.status).toBe(422);
    expect(salvarCredencialDaPlataforma).not.toHaveBeenCalled();
  });
});
