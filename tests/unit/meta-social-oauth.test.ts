import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  assinarVinculoSocial,
  buildMetaSocialAuthUrl,
  emitirEstadoSocial,
  exchangeCodeForLongLivedToken,
  fetchAuthorizedMetaAssets,
  NOME_DO_VINCULO_SOCIAL,
  subscribePageWebhooks,
  verificarEstadoSocial,
  vinculoSocialConfere,
} from "@/lib/channels/social/direct/oauth";

describe("Meta Social Direct OAuth", () => {
  const SECRET = "super-secret-hmac-key-for-tests-1234";

  it("emits and verifies signed HMAC state with expiration", () => {
    const now = new Date("2026-12-13T12:00:00Z");
    const state = emitirEstadoSocial(
      {
        organizationId: "11111111-1111-4111-8111-111111111111",
        userId: "22222222-2222-4222-8222-222222222222",
        authSessionId: "33333333-3333-4333-8333-333333333333",
        platform: "instagram",
      },
      { segredo: SECRET, agora: now, nonce: "fixed-nonce-1234" },
    );

    const verified = verificarEstadoSocial(state, {
      segredo: SECRET,
      agora: new Date("2026-12-13T12:05:00Z"),
    });
    expect(verified).toMatchObject({
      organizationId: "11111111-1111-4111-8111-111111111111",
      userId: "22222222-2222-4222-8222-222222222222",
      platform: "instagram",
      nonce: "fixed-nonce-1234",
    });

    // Expired
    expect(
      verificarEstadoSocial(state, {
        segredo: SECRET,
        agora: new Date("2026-12-13T12:15:00Z"),
      }),
    ).toBeNull();

    // Tampered
    expect(
      verificarEstadoSocial(`${state.slice(0, -4)}ffff`, {
        segredo: SECRET,
        agora: now,
      }),
    ).toBeNull();
  });

  it("validates binding cookie in constant time", () => {
    const cookie = assinarVinculoSocial("nonce-abc-123456", SECRET);
    expect(vinculoSocialConfere(cookie, "nonce-abc-123456", SECRET)).toBe(true);
    expect(vinculoSocialConfere(cookie, "other-nonce-1234", SECRET)).toBe(false);
    expect(vinculoSocialConfere("bad.cookie", "nonce-abc-123456", SECRET)).toBe(false);
  });

  it("builds Facebook Login for Business URL with config_id (without scope)", () => {
    const url = new URL(
      buildMetaSocialAuthUrl({
        appId: "1144038108394968",
        configId: "1712937387137342",
        redirectUri: "https://example.ngrok-free.dev/integrations/callback",
        state: "signed.state",
        graphVersion: "v23.0",
      }),
    );

    expect(url.origin + url.pathname).toBe("https://www.facebook.com/v23.0/dialog/oauth");
    expect(url.searchParams.get("client_id")).toBe("1144038108394968");
    expect(url.searchParams.get("config_id")).toBe("1712937387137342");
    expect(url.searchParams.get("override_default_response_type")).toBe("true");
    expect(url.searchParams.get("scope")).toBeNull();
  });

  it("builds standard Meta OAuth URL with explicit messaging scopes when config_id is absent", () => {
    const url = new URL(
      buildMetaSocialAuthUrl({
        appId: "1144038108394968",
        configId: null,
        redirectUri: "https://crm.example.com/api/v1/channels/social/direct/callback",
        state: "signed.state",
        graphVersion: "v23.0",
      }),
    );

    expect(url.searchParams.get("config_id")).toBeNull();
    const scopes = (url.searchParams.get("scope") ?? "").split(",");
    expect(scopes).toEqual(
      expect.arrayContaining([
        "pages_messaging",
        "instagram_manage_messages",
        "pages_show_list",
        "instagram_basic",
      ]),
    );
  });

  it("exchanges authorization code for long-lived token and discovers Pages + linked IG accounts", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const u = String(input);
      if (u.includes("grant_type=fb_exchange_token")) {
        return new Response(JSON.stringify({ access_token: "long-user-token" }), { status: 200 });
      }
      if (u.includes("/oauth/access_token")) {
        return new Response(JSON.stringify({ access_token: "short-user-token" }), { status: 200 });
      }
      if (u.includes("/me?fields=id")) {
        return new Response(JSON.stringify({ id: "fb-user-999" }), { status: 200 });
      }
      if (u.includes("/me/accounts")) {
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "page-1",
                name: "Loja Central",
                access_token: "page-token-1",
                instagram_business_account: {
                  id: "ig-1",
                  username: "lojacentral",
                  name: "Loja Central IG",
                },
              },
              {
                id: "page-2",
                name: "Página Sem IG",
                access_token: "page-token-2",
                instagram_business_account: null,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    });

    const token = await exchangeCodeForLongLivedToken({
      code: "auth-code-123",
      config: {
        appId: "app-1",
        appSecret: SECRET,
        configId: null,
        redirectUri: "https://example.com/callback",
        graphVersion: "v23.0",
        verifyToken: "vt",
      },
      fetchFn: fetchMock,
    });
    expect(token).toBe("long-user-token");

    const discovered = await fetchAuthorizedMetaAssets({
      userAccessToken: token,
      graphVersion: "v23.0",
      fetchFn: fetchMock,
    });
    expect(discovered.fbUserId).toBe("fb-user-999");
    expect(discovered.assets).toHaveLength(3);
    expect(discovered.assets.map((a) => `${a.platform}:${a.accountId}`)).toEqual([
      "facebook:page-1",
      "instagram:ig-1",
      "facebook:page-2",
    ]);
  });

  it("subscribes page webhooks with messaging and reaction fields", async () => {
    let capturedBody: Record<string, unknown> = {};
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response(JSON.stringify({ success: true }), { status: 200 });
    });

    const res = await subscribePageWebhooks({
      pageId: "page-1",
      pageAccessToken: "page-tok",
      graphVersion: "v23.0",
      fetchFn: fetchMock,
    });

    expect(res.ok).toBe(true);
    expect(capturedBody.subscribed_fields).toEqual(
      expect.arrayContaining(["messages", "message_echoes", "message_reactions", "message_reads"]),
    );
  });

  it("throws structured meta_accounts_fetch_failed when Graph accounts JSON is malformed", async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const s = String(url);
      if (s.includes("/me?")) {
        return new Response(JSON.stringify({ id: "fb-1" }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: "unexpected" }), { status: 200 });
    });

    await expect(
      fetchAuthorizedMetaAssets({
        userAccessToken: "tok",
        graphVersion: "v23.0",
        fetchFn: fetchMock,
      }),
    ).rejects.toThrow("meta_accounts_fetch_failed");
  });
});

describe("Meta Social Direct Store reconnect safety", () => {
  it("omits waha_session_name on insert and clears it in patchLimpezaSocialDireta", async () => {
    const { connectDirectMetaAssets, patchLimpezaSocialDireta } = await import(
      "@/lib/channels/social/direct/store"
    );
    expect(patchLimpezaSocialDireta()).toMatchObject({
      waha_session_name: null,
      meta_social_token_encrypted: null,
    });

    let insertedRow: Record<string, unknown> | null = null;
    const mockAdmin = {
      rpc: vi.fn(async () => ({ data: "cipher-1", error: null })),
      from: vi.fn(() => {
        const builder: Record<string, unknown> = {
          select: vi.fn(() => builder),
          eq: vi.fn(() => builder),
          is: vi.fn(() => builder),
          maybeSingle: vi.fn(async () => ({ data: null, error: null })),
          insert: vi.fn((row: Record<string, unknown>) => {
            insertedRow = row;
            return {
              select: vi.fn(() => ({
                single: vi.fn(async () => ({ data: { id: "sess-new" }, error: null })),
              })),
            };
          }),
        };
        return builder;
      }),
    };

    const res = await connectDirectMetaAssets({
      admin: mockAdmin as never,
      organizationId: "org-1",
      userId: "usr-1",
      fbUserId: "fb-1",
      assets: [
        {
          platform: "instagram",
          accountId: "ig-1",
          displayName: "@loja",
          username: "loja",
          pageId: "page-1",
          pageName: "Loja",
          accessToken: "page-tok",
        },
      ],
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    });

    expect(res.connected).toHaveLength(1);
    expect(insertedRow).not.toBeNull();
    expect(insertedRow).not.toHaveProperty("waha_session_name");
  });

  it("does not subscribe Meta webhooks when DB insert hits plan channel limit (PT402)", async () => {
    const { connectDirectMetaAssets } = await import("@/lib/channels/social/direct/store");
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 }));

    const mockAdmin = {
      rpc: vi.fn(async () => ({ data: "cipher-1", error: null })),
      from: vi.fn(() => {
        const builder: Record<string, unknown> = {
          select: vi.fn(() => builder),
          eq: vi.fn(() => builder),
          is: vi.fn(() => builder),
          order: vi.fn(() => builder),
          limit: vi.fn(() => builder),
          maybeSingle: vi.fn(async () => ({ data: null, error: null })),
          insert: vi.fn(() => ({
            select: vi.fn(() => ({
              single: vi.fn(async () => ({
                data: null,
                error: { code: "PT402", message: "limite_do_plano:canais:1" },
              })),
            })),
          })),
        };
        return builder;
      }),
    };

    const res = await connectDirectMetaAssets({
      admin: mockAdmin as never,
      organizationId: "org-1",
      userId: "usr-1",
      fbUserId: "fb-1",
      assets: [
        {
          platform: "instagram",
          accountId: "ig-1",
          displayName: "@loja",
          username: "loja",
          pageId: "page-1",
          pageName: "Loja",
          accessToken: "page-tok",
        },
      ],
      fetchFn: fetchSpy,
    });

    expect(res.connected).toHaveLength(0);
    expect(res.failed[0]?.motivo).toBe("limite_do_plano_atingido");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("unarchives and restores an existing disconnected session instead of creating a duplicate row", async () => {
    const { connectDirectMetaAssets } = await import("@/lib/channels/social/direct/store");
    const updatedPatches: Record<string, unknown>[] = [];

    const mockAdmin = {
      rpc: vi.fn(async () => ({ data: "cipher-1", error: null })),
      from: vi.fn(() => {
        const builder: Record<string, unknown> = {
          select: vi.fn(() => builder),
          eq: vi.fn(() => builder),
          is: vi.fn(() => builder),
          maybeSingle: vi.fn(async () => ({ data: null, error: null })),
          not: vi.fn(() => ({
            order: vi.fn(async () => ({
              data: [
                {
                  id: "sess-archived-1",
                  display_name: "@loja.antiga",
                  metadata: {},
                  archived_at: "2026-12-01T00:00:00Z",
                  meta_social_account_id: "ig-1",
                },
              ],
              error: null,
            })),
          })),
          update: vi.fn((patch: Record<string, unknown>) => {
            updatedPatches.push(patch);
            const upd: Record<string, unknown> = {
              eq: vi.fn(() => upd),
            };
            return upd;
          }),
          insert: vi.fn(() => {
            throw new Error("should not insert when archived session exists");
          }),
        };
        return builder;
      }),
    };

    const res = await connectDirectMetaAssets({
      admin: mockAdmin as never,
      organizationId: "org-1",
      userId: "usr-1",
      fbUserId: "fb-1",
      assets: [
        {
          platform: "instagram",
          accountId: "ig-1",
          displayName: "@loja",
          username: "loja",
          pageId: "page-1",
          pageName: "Loja",
          accessToken: "page-tok",
        },
      ],
      fetchFn: vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    });

    expect(res.connected).toHaveLength(1);
    expect(res.connected[0]?.sessionId).toBe("sess-archived-1");
    expect(res.connected[0]?.created).toBe(false);
    expect(updatedPatches[0]).toMatchObject({
      archived_at: null,
      status: "WORKING",
    });
  });
});

describe("handleMetaSocialOAuthCallback security order", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns bridge HTML clearing cookie without burning nonce when user cancels OAuth", async () => {
    const { handleMetaSocialOAuthCallback } = await import(
      "@/lib/channels/social/direct/callback-handler"
    );
    const req = new NextRequest(
      "https://crm.example.com/integrations/callback?error=access_denied",
    );
    const res = await handleMetaSocialOAuthCallback(req);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("/app/connections?aba=sociais&erro=autorizacao_cancelada");
    expect(res.headers.get("set-cookie")).toContain(`${NOME_DO_VINCULO_SOCIAL}=`);
  });
});
