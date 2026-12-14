import { afterEach, describe, expect, it, vi } from "vitest";

import { bufToBytea } from "@/lib/crypto/aes_gcm";
import {
  listarCredenciaisDaPlataforma,
  resolverCredencialAtivaDaPlataforma,
  salvarCredencialDaPlataforma,
} from "./credenciais";

const AES_KEY_B64 = Buffer.alloc(32, 7).toString("base64");

vi.mock("@/lib/env", () => ({
  env: {
    AI_CRED_AES_KEY: Buffer.alloc(32, 7).toString("base64"),
  },
}));

vi.mock("@/lib/ai/provider-validators", () => ({
  validateProviderKey: vi.fn(async (provider: string, apiKey: string) => {
    if (apiKey === "bad-key") return { ok: false, error: "auth_failed_401" };
    return {
      ok: true,
      models:
        provider === "vercel_ai_gateway"
          ? ["anthropic/claude-sonnet-4.5", "openai/gpt-5-mini"]
          : ["claude-sonnet-4-6"],
    };
  }),
}));

describe("lib/ai/plataforma/credenciais", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("AES key test fixture has expected byte length", () => {
    expect(Buffer.from(AES_KEY_B64, "base64").length).toBe(32);
  });

  it("rejects saving invalid key with live validation error without calling DB insert", async () => {
    const insert = vi.fn();
    const fakeAdmin = {
      from: vi.fn(() => ({ insert })),
    } as never;

    const res = await salvarCredencialDaPlataforma(fakeAdmin, {
      provider: "vercel_ai_gateway",
      label: "Gateway Principal",
      apiKey: "bad-key",
      actorUserId: "00000000-0000-4000-8000-000000000001",
    });

    expect(res).toEqual({ ok: false, error: "auth_failed_401" });
    expect(insert).not.toHaveBeenCalled();
  });

  it("encrypts valid key with last4 and never returns secret ciphertext fields", async () => {
    let insertedRow: Record<string, unknown> | null = null;
    const single = vi.fn(async () => ({
      data: {
        id: "cred-1",
        provider: "vercel_ai_gateway",
        label: "Gateway Principal",
        api_key_last4: "6789",
        base_url: null,
        validated_at: "2026-12-13T00:00:00.000Z",
        validation_error: null,
        models_available: ["anthropic/claude-sonnet-4.5", "openai/gpt-5-mini"],
        is_active: true,
        created_by: "u-1",
        updated_by: "u-1",
        created_at: "2026-12-13T00:00:00.000Z",
        updated_at: "2026-12-13T00:00:00.000Z",
      },
      error: null,
    }));
    const fakeAdmin = {
      from: vi.fn(() => ({
        insert: (row: Record<string, unknown>) => {
          insertedRow = row;
          return { select: () => ({ single }) };
        },
      })),
    } as never;

    const res = await salvarCredencialDaPlataforma(fakeAdmin, {
      provider: "vercel_ai_gateway",
      label: "Gateway Principal",
      apiKey: "gw-secret-token-6789",
      actorUserId: "u-1",
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.credential.api_key_last4).toBe("6789");
    expect("api_key_encrypted" in res.credential).toBe(false);
    expect(insertedRow).not.toBeNull();
    expect(String(insertedRow!.api_key_encrypted)).toMatch(/^\\x/);
    expect(insertedRow!.api_key_last4).toBe("6789");
  });

  it("decrypts active validated platform credential from pool cleanly", async () => {
    const { encryptKey } = await import("@/lib/crypto/aes_gcm");
    const enc = encryptKey("sk-platform-secret-4321");

    const fakePool = {
      query: vi.fn(async () => ({
        rows: [
          {
            id: "cred-gw",
            provider: "vercel_ai_gateway",
            label: "GW",
            api_key_encrypted: bufToBytea(enc.ciphertext),
            api_key_iv: bufToBytea(enc.iv),
            api_key_tag: bufToBytea(enc.tag),
            base_url: "https://ai-gateway.vercel.sh/v1",
            validated_at: "2026-12-13T00:00:00.000Z",
            models_available: ["openai/gpt-5-mini"],
            is_active: true,
          },
        ],
      })),
    };

    const dec = await resolverCredencialAtivaDaPlataforma({
      pool: fakePool,
      provider: "vercel_ai_gateway",
    });

    expect(dec).toEqual({
      id: "cred-gw",
      provider: "vercel_ai_gateway",
      label: "GW",
      apiKey: "sk-platform-secret-4321",
      baseUrl: "https://ai-gateway.vercel.sh/v1",
      modelsAvailable: ["openai/gpt-5-mini"],
      validatedAt: "2026-12-13T00:00:00.000Z",
    });
  });

  it("lists credentials from platform_ai_credentials_safe", async () => {
    const order2 = vi.fn(async () => ({ data: [], error: null }));
    const order1 = vi.fn(() => ({ order: order2 }));
    const select = vi.fn(() => ({ order: order1 }));
    const from = vi.fn(() => ({ select }));

    const list = await listarCredenciaisDaPlataforma({ from } as never);
    expect(from).toHaveBeenCalledWith("platform_ai_credentials_safe");
    expect(list).toEqual([]);
  });
});
