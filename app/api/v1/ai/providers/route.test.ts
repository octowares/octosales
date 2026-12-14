import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";
import type { AuthUser } from "@/lib/auth/types";

vi.mock("@/lib/auth/require-role", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));

const { GET, PUT, PATCH, POST } = await import("./route");

const USER: AuthUser = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "admin@test",
  name: "Admin",
  avatar_url: null,
  locale: "pt-BR",
  idioma: "pt-BR",
  is_platform_admin: false,
  support: null,
};

describe("/api/v1/ai/providers (410 Gone)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(requireSupportWrite).mockResolvedValue(null);
    vi.mocked(requireRole).mockResolvedValue({
      ok: true,
      user: USER,
      org: { orgId: "22222222-2222-4222-8222-222222222222", role: "admin", isPlatformAdmin: false },
    } as never);
  });

  it.each([
    ["GET", () => GET()],
    ["PUT", () => PUT()],
    ["PATCH", () => PATCH()],
    ["POST", () => POST()],
  ])("%s devolve 410 gone após remoção do BYOK por tenant", async (_method, call) => {
    const res = await call();
    expect(res.status).toBe(410);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("gone");
  });
});
