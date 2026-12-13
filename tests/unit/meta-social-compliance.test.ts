import { createHash, createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  handleMetaDataDeletion,
  handleMetaDeauthorize,
} from "@/lib/channels/social/direct/compliance";
import { parseMetaSignedRequest } from "@/lib/channels/social/direct/signed-request";

vi.mock("@/lib/audit", () => ({
  audit: vi.fn(async () => undefined),
}));

function buildSignedRequest(payload: Record<string, unknown>, secret: string): string {
  const b64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = createHmac("sha256", secret).update(b64, "utf8").digest("base64url");
  return `${sig}.${b64}`;
}

describe("Meta App Review Compliance (Deauthorize & Data Deletion)", () => {
  const SECRET = "meta-app-secret-for-compliance";

  it("verifies signed_request with HMAC-SHA256 in constant time and rejects invalid ones", () => {
    const signed = buildSignedRequest(
      { algorithm: "HMAC-SHA256", issued_at: 1734000000, user_id: "fb-user-42" },
      SECRET,
    );
    const parsed = parseMetaSignedRequest(signed, SECRET);
    expect(parsed).toMatchObject({ user_id: "fb-user-42" });

    expect(parseMetaSignedRequest(signed, "wrong-secret")).toBeNull();
    expect(parseMetaSignedRequest("bad.format", SECRET)).toBeNull();

    const wrongAlgo = buildSignedRequest({ algorithm: "MD5", user_id: "fb-user-42" }, SECRET);
    expect(parseMetaSignedRequest(wrongAlgo, SECRET)).toBeNull();
  });

  it("deauthorizes sessions and generates Meta Data Deletion receipt with confirmation_code", async () => {
    const updates: Record<string, unknown>[] = [];
    const deletionInserts: Record<string, unknown>[] = [];

    const fakeAdmin = {
      from: (table: string) => {
        if (table === "channel_sessions") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  is: async () => ({
                    data: [
                      {
                        id: "sess-1",
                        organization_id: "org-1",
                        meta_social_account_id: "ig-1",
                      },
                    ],
                    error: null,
                  }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              updates.push(patch);
              return {
                eq: () => ({
                  eq: async () => ({ error: null }),
                }),
              };
            },
          };
        }
        return {
          insert: async (row: Record<string, unknown>) => {
            deletionInserts.push(row);
            return { error: null };
          },
        };
      },
    };

    const deauth = await handleMetaDeauthorize(fakeAdmin as never, "fb-user-42");
    expect(deauth.deactivatedSessions).toBe(1);
    expect(updates[0]).toMatchObject({
      status: "STOPPED",
      meta_social_token_encrypted: null,
    });

    const del = await handleMetaDataDeletion(fakeAdmin as never, {
      fbUserId: "fb-user-42",
      appBaseUrl: "https://crm.example.com/",
    });
    expect(del.confirmation_code).toMatch(/^del_[0-9a-f]{24}$/);
    expect(del.url).toBe(
      `https://crm.example.com/api/v1/webhooks/meta/data-deletion/status?code=${del.confirmation_code}`,
    );
    expect(deletionInserts[0]).toMatchObject({
      confirmation_code: del.confirmation_code,
      fb_user_id_hash: createHash("sha256").update("fb-user-42", "utf8").digest("hex"),
      status: "completed",
    });
  });
});
