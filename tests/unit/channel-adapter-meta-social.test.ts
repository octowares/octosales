import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { metaSocialAdapter } from "@/lib/channels/adapters/meta-social";
import { FalhaDeEnvioDoCanal } from "@/lib/channels/falha-de-envio";

const { mockResolveCreds } = vi.hoisted(() => ({
  mockResolveCreds: vi.fn(async () => ({
    accountId: "ig-100",
    pageId: "page-100",
    platform: "instagram" as const,
    accessToken: "page-secret-token",
    graphVersion: "v23.0",
  })),
}));

vi.mock("@/lib/channels/social/direct/credentials", () => ({
  resolveMetaSocialCreds: mockResolveCreds,
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({}),
}));

describe("metaSocialAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("executes beforeSend before sending text message via Graph /me/messages", async () => {
    const order: string[] = [];
    const fetchSpy = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      order.push("fetch");
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      expect(parsed).toEqual({
        messaging_type: "RESPONSE",
        recipient: { id: "igsid-77" },
        message: { text: "Olá!" },
      });
      return new Response(JSON.stringify({ message_id: "m_out_1" }), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchSpy);

    const res = await metaSocialAdapter.send({
      organizationId: "org-1",
      sessionRef: "ig-100",
      to: "provider-thread",
      providerConversationId: "igsid-77",
      kind: "text",
      body: "Olá!",
      beforeSend: async () => {
        order.push("beforeSend");
      },
    });

    expect(order).toEqual(["beforeSend", "fetch"]);
    expect(res).toEqual({ externalId: "m_out_1" });
  });

  it("splits media attachment and non-empty caption into two Graph calls", async () => {
    const bodies: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(JSON.stringify({ message_id: `m_${bodies.length}` }), {
          status: 200,
        });
      }),
    );

    const res = await metaSocialAdapter.send({
      organizationId: "org-1",
      sessionRef: "ig-100",
      to: "provider-thread",
      providerConversationId: "igsid-77",
      kind: "image",
      media: {
        url: "https://cdn.example.com/foto.jpg",
        mime: "image/jpeg",
        caption: "Catálogo 2027",
      },
    });

    expect(res.externalId).toBe("m_1");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]).toMatchObject({
      message: {
        attachment: {
          type: "image",
          payload: { url: "https://cdn.example.com/foto.jpg", is_reusable: true },
        },
      },
    });
    expect(bodies[1]).toMatchObject({
      message: { text: "Catálogo 2027" },
    });
  });

  it("classifies Meta rate limits as transient and missing conversation as permanent", async () => {
    await expect(
      metaSocialAdapter.send({
        organizationId: "org-1",
        sessionRef: "ig-100",
        to: "provider-thread",
        kind: "text",
        body: "hi",
      }),
    ).rejects.toMatchObject({
      natureza: "permanente",
    });

    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({ error: { code: 613, message: "Calls to this api have exceeded the rate limit" } }),
          { status: 429 },
        ),
      ),
    );

    try {
      await metaSocialAdapter.send({
        organizationId: "org-1",
        sessionRef: "ig-100",
        to: "provider-thread",
        providerConversationId: "igsid-77",
        kind: "text",
        body: "hi",
      });
      expect.fail("expected send to throw");
    } catch (err) {
      expect(err).toBeInstanceOf(FalhaDeEnvioDoCanal);
      expect((err as FalhaDeEnvioDoCanal).natureza).toBe("transitoria");
      expect((err as FalhaDeEnvioDoCanal).codigo).toBe("meta_social_throttled");
    }
  });

  it("rejects empty text body before calling beforeSend or fetch", async () => {
    const beforeSend = vi.fn();
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);

    await expect(
      metaSocialAdapter.send({
        organizationId: "org-1",
        sessionRef: "ig-100",
        to: "provider-thread",
        providerConversationId: "igsid-77",
        kind: "text",
        body: "   ",
        beforeSend,
      }),
    ).rejects.toMatchObject({ natureza: "permanente" });

    expect(beforeSend).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("checkHealth flags DETALHE_NAO_RECEBE when page subscribed_apps is empty", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: RequestInfo | URL) => {
        const u = String(url);
        if (u.includes("/subscribed_apps")) {
          return new Response(JSON.stringify({ data: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ id: "ig-100" }), { status: 200 });
      }),
    );

    const health = await metaSocialAdapter.checkHealth!({
      organizationId: "org-1",
      sessionRef: "ig-100",
    });
    expect(health).toEqual({
      reachable: true,
      status: "WORKING",
      detail: "numero_nao_recebe_mensagens",
    });
  });
});
