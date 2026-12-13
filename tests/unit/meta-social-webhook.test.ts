import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as IngestModule from "@/lib/channels/social/direct/ingest";
import { parseMetaSocialWebhook } from "@/lib/channels/social/direct/webhook";

const { mockAppDaMeta, mockVerifyChallenge, mockVerifySig } = vi.hoisted(() => ({
  mockAppDaMeta: vi.fn(async () => ({
    appSecret: "webhook-app-secret-123",
    verifyToken: "verify-tok-123",
  })),
  mockVerifyChallenge: vi.fn((sp: URLSearchParams, expected: string) =>
    sp.get("hub.mode") === "subscribe" && sp.get("hub.verify_token") === expected
      ? sp.get("hub.challenge")
      : null,
  ),
  mockVerifySig: vi.fn(),
}));

vi.mock("@/lib/channels/meta/app", () => ({
  appDaMeta: mockAppDaMeta,
}));

vi.mock("@/lib/channels/social/direct/ingest", () => ({
  ingestMetaSocialPayload: vi.fn(async () => ({
    processed: 1,
    outcomes: [{ kind: "message", status: "ingested" }],
  })),
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({}),
}));

describe("Meta Social Webhook Normalizer", () => {
  it("normalizes Instagram DM text, image attachment, referral, and reply_to", () => {
    const events = parseMetaSocialWebhook({
      object: "instagram",
      entry: [
        {
          id: "ig-biz-100",
          time: 1734000000000,
          messaging: [
            {
              sender: { id: "ig-user-55" },
              recipient: { id: "ig-biz-100" },
              timestamp: 1734000001000,
              message: {
                mid: "mid.ig.001",
                text: "Oi, quero orçamento",
                reply_to: { mid: "mid.ig.000" },
                referral: { source_type: "ad", source_id: "ad-99", ctwa_clid: "clid-1" },
                attachments: [
                  {
                    type: "image",
                    payload: { url: "https://lookaside.fbsbx.com/ig/photo.jpg" },
                  },
                ],
              },
            },
          ],
        },
      ],
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "message",
      platform: "instagram",
      accountId: "ig-biz-100",
      participantId: "ig-user-55",
      externalId: "mid.ig.001",
      direction: "inbound",
      text: "Oi, quero orçamento",
      replyToMid: "mid.ig.000",
      attachments: [{ type: "image", url: "https://lookaside.fbsbx.com/ig/photo.jpg" }],
    });
  });

  it("normalizes Messenger outbound echo, reaction (react/unreact), delivery and read", () => {
    const events = parseMetaSocialWebhook({
      object: "page",
      entry: [
        {
          id: "page-200",
          messaging: [
            {
              sender: { id: "page-200" },
              recipient: { id: "psid-77" },
              timestamp: 1734000010000,
              message: {
                mid: "mid.fb.echo.1",
                is_echo: true,
                text: "Resposta pelo celular",
              },
            },
            {
              sender: { id: "psid-77" },
              recipient: { id: "page-200" },
              timestamp: 1734000011000,
              reaction: {
                mid: "mid.fb.echo.1",
                action: "react",
                reaction: "love",
              },
            },
            {
              sender: { id: "psid-77" },
              recipient: { id: "page-200" },
              timestamp: 1734000012000,
              reaction: {
                mid: "mid.fb.echo.1",
                action: "unreact",
              },
            },
            {
              sender: { id: "psid-77" },
              recipient: { id: "page-200" },
              timestamp: 1734000013000,
              delivery: { mids: ["mid.fb.echo.1"], watermark: 1734000013000 },
            },
            {
              sender: { id: "psid-77" },
              recipient: { id: "page-200" },
              timestamp: 1734000014000,
              read: { watermark: 1734000014000 },
            },
          ],
        },
      ],
    });

    expect(events.map((e) => e.kind)).toEqual([
      "message",
      "reaction",
      "reaction",
      "delivery",
      "read",
    ]);

    expect(events[0]).toMatchObject({
      kind: "message",
      platform: "facebook",
      direction: "outbound",
      participantId: "psid-77",
      externalId: "mid.fb.echo.1",
    });

    expect(events[1]).toMatchObject({
      kind: "reaction",
      targetMid: "mid.fb.echo.1",
      emoji: "❤️",
      direction: "inbound",
      author: "psid-77",
    });

    expect(events[2]).toMatchObject({
      kind: "reaction",
      targetMid: "mid.fb.echo.1",
      emoji: null,
    });
  });

  it("ignores unknown webhook objects cleanly", () => {
    expect(parseMetaSocialWebhook({ object: "whatsapp_business_account", entry: [] })).toEqual([]);
    expect(parseMetaSocialWebhook(null)).toEqual([]);
  });
});

describe("/api/v1/webhooks/meta handshake & signature", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    void mockVerifyChallenge;
    void mockVerifySig;
  });

  it("returns raw hub.challenge on valid GET verification and 403 otherwise", async () => {
    const { GET } = await import("@/app/api/v1/webhooks/meta/route");
    const okReq = new NextRequest(
      "https://crm.example.com/api/v1/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify-tok-123&hub.challenge=challenge-999",
    );
    const okRes = await GET(okReq);
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe("challenge-999");

    const badReq = new NextRequest(
      "https://crm.example.com/api/v1/webhooks/meta?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=x",
    );
    const badRes = await GET(badReq);
    expect(badRes.status).toBe(403);
  });

  it("rejects invalid X-Hub-Signature-256 with 401 and accepts valid SHA-256 signature", async () => {
    const { POST } = await import("@/app/api/v1/webhooks/meta/route");
    const body = JSON.stringify({ object: "instagram", entry: [] });

    const badReq = new NextRequest("https://crm.example.com/api/v1/webhooks/meta", {
      method: "POST",
      headers: { "x-hub-signature-256": "sha256=deadbeef" },
      body,
    });
    const badRes = await POST(badReq);
    expect(badRes.status).toBe(401);

    const nonHexReq = new NextRequest("https://crm.example.com/api/v1/webhooks/meta", {
      method: "POST",
      headers: { "x-hub-signature-256": `sha256=${"z".repeat(64)}` },
      body,
    });
    const nonHexRes = await POST(nonHexReq);
    expect(nonHexRes.status).toBe(401);

    const sig = createHmac("sha256", "webhook-app-secret-123").update(body).digest("hex");
    const okReq = new NextRequest("https://crm.example.com/api/v1/webhooks/meta", {
      method: "POST",
      headers: { "x-hub-signature-256": `sha256=${sig}` },
      body,
    });
    const okRes = await POST(okReq);
    expect(okRes.status).toBe(200);
  });
});

describe("CRM outbound media+caption echo deduplication", () => {
  it("matches caption echo to recent CRM media message that already has external_id", async () => {
    const actualIngest = await vi.importActual<typeof IngestModule>(
      "@/lib/channels/social/direct/ingest",
    );

    const updates: Array<Record<string, unknown>> = [];
    let selectCall = 0;
    const mockAdmin = {
      from: vi.fn(() => {
        const builder: Record<string, unknown> = {
          select: vi.fn(() => {
            selectCall += 1;
            const currentCall = selectCall;
            const inner: Record<string, unknown> = {
              eq: vi.fn(() => inner),
              contains: vi.fn(() => inner),
              in: vi.fn(() => inner),
              gte: vi.fn(() => inner),
              order: vi.fn(() => inner),
              limit: vi.fn(() => {
                if (currentCall <= 2) return inner;
                return Promise.resolve({
                  data: [
                    {
                      id: "msg-media-1",
                      body: "Catálogo 2027",
                      type: "image",
                      external_id: "mid.media.1",
                      sent_via: "crm",
                      metadata: {},
                    },
                  ],
                });
              }),
              maybeSingle: vi.fn(async () => ({ data: null })),
            };
            return inner;
          }),
          update: vi.fn((patch: Record<string, unknown>) => {
            updates.push(patch);
            const upd: Record<string, unknown> = {
              eq: vi.fn(() => upd),
            };
            return upd;
          }),
        };
        return builder;
      }),
    };

    const matched = await actualIngest.ehEcoDeEnvioDoCrm(
      mockAdmin as never,
      "org-1",
      "conv-1",
      {
        kind: "message",
        platform: "instagram",
        accountId: "ig-1",
        participantId: "igsid-1",
        externalId: "mid.caption.echo.1",
        direction: "outbound",
        text: "Catálogo 2027",
        attachments: [],
        location: null,
        referral: null,
        replyToMid: null,
        isDeleted: false,
        isUnsupported: false,
        sentAt: "2026-12-13T15:00:00Z",
      },
    );

    expect(matched).toBe(true);
    expect(updates).toEqual([{ metadata: { caption_echo_mid: "mid.caption.echo.1" } }]);
  });

  it("deduplicates human/AI caption echo even before media external_id is stamped without overwriting external_id", async () => {
    const actualIngest = await vi.importActual<typeof IngestModule>(
      "@/lib/channels/social/direct/ingest",
    );

    const updates: Array<Record<string, unknown>> = [];
    const inCalls: Array<[string, unknown[]]> = [];
    let selectCall = 0;
    const mockAdmin = {
      from: vi.fn(() => {
        const builder: Record<string, unknown> = {
          select: vi.fn(() => {
            selectCall += 1;
            const currentCall = selectCall;
            const inner: Record<string, unknown> = {
              eq: vi.fn(() => inner),
              contains: vi.fn(() => inner),
              in: vi.fn((col: string, vals: unknown[]) => {
                inCalls.push([col, vals]);
                return inner;
              }),
              gte: vi.fn(() => inner),
              order: vi.fn(() => inner),
              limit: vi.fn(() => {
                if (currentCall <= 2) return inner;
                return Promise.resolve({
                  data: [
                    {
                      id: "msg-media-pending",
                      body: "Legenda rápida",
                      type: "image",
                      external_id: null,
                      sent_via: "ai",
                      metadata: {},
                    },
                  ],
                });
              }),
              maybeSingle: vi.fn(async () => ({ data: null })),
            };
            return inner;
          }),
          update: vi.fn((patch: Record<string, unknown>) => {
            updates.push(patch);
            const upd: Record<string, unknown> = {
              eq: vi.fn(() => upd),
            };
            return upd;
          }),
        };
        return builder;
      }),
    };

    const matched = await actualIngest.ehEcoDeEnvioDoCrm(
      mockAdmin as never,
      "org-1",
      "conv-1",
      {
        kind: "message",
        platform: "instagram",
        accountId: "ig-1",
        participantId: "igsid-1",
        externalId: "mid.caption.race.1",
        direction: "outbound",
        text: "Legenda rápida",
        attachments: [],
        location: null,
        referral: null,
        replyToMid: null,
        isDeleted: false,
        isUnsupported: false,
        sentAt: "2026-12-13T15:00:00Z",
      },
    );

    expect(matched).toBe(true);
    expect(inCalls[0]?.[1]).toEqual(expect.arrayContaining(["user", "ai"]));
    expect(updates).toEqual([{ metadata: { caption_echo_mid: "mid.caption.race.1" } }]);
    expect(updates[0]).not.toHaveProperty("external_id");
  });
});
