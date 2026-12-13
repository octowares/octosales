/**
 * Standalone property checker for Direct Meta Social (`meta_social`).
 * Run via: pnpm tsx verify/check-meta-social.ts
 * Also supports --root <dir> so a seeded defect in /tmp/red can be proven to FAIL.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootArgIdx = process.argv.indexOf("--root");
const rootDir =
  rootArgIdx !== -1 && process.argv[rootArgIdx + 1]
    ? path.resolve(process.argv[rootArgIdx + 1]!)
    : process.cwd();

async function loadModule<T>(relPath: string): Promise<T> {
  const full = pathToFileURL(path.join(rootDir, relPath)).href;
  return (await import(full)) as T;
}

async function run(): Promise<void> {
  const oauth = await loadModule<typeof import("../lib/channels/social/direct/oauth")>(
    "lib/channels/social/direct/oauth.ts",
  );
  const webhook = await loadModule<typeof import("../lib/channels/social/direct/webhook")>(
    "lib/channels/social/direct/webhook.ts",
  );
  const signedReq = await loadModule<
    typeof import("../lib/channels/social/direct/signed-request")
  >("lib/channels/social/direct/signed-request.ts");
  const porta = await loadModule<typeof import("../lib/channels/social/porta")>(
    "lib/channels/social/porta.ts",
  );

  // Property 1: porta.direta must be enabled with meta_social
  if (!porta.PORTAS_SOCIAIS.direta.implementada || porta.PORTAS_SOCIAIS.direta.providerNoBanco !== "meta_social") {
    console.log("FAIL direct_door: PORTAS_SOCIAIS.direta is not active with meta_social");
    process.exit(1);
  }

  // Property 2: OAuth HMAC state rejects expiry & tampering
  const secret = "property-check-secret-1234567890";
  const now = new Date("2026-12-13T12:00:00Z");
  const state = oauth.emitirEstadoSocial(
    { organizationId: "org-prop", userId: "usr-prop", platform: "instagram" },
    { segredo: secret, agora: now, nonce: "nonce-prop-1234" },
  );
  if (!oauth.verificarEstadoSocial(state, { segredo: secret, agora: now })) {
    console.log("FAIL oauth_state: valid state rejected");
    process.exit(1);
  }
  if (oauth.verificarEstadoSocial(`${state.slice(0, -4)}0000`, { segredo: secret, agora: now }) !== null) {
    console.log("FAIL oauth_state: tampered state was accepted");
    process.exit(1);
  }
  if (
    oauth.verificarEstadoSocial(state, {
      segredo: secret,
      agora: new Date("2026-12-13T12:20:00Z"),
    }) !== null
  ) {
    console.log("FAIL oauth_state: expired state was accepted");
    process.exit(1);
  }

  // Property 3: Signed request verification rejects invalid signature and wrong secret
  const payloadB64 = Buffer.from(JSON.stringify({ user_id: "u1", algorithm: "HMAC-SHA256" }), "utf8").toString(
    "base64url",
  );
  const validSig = createHmac("sha256", secret).update(payloadB64, "utf8").digest("base64url");
  const parsedOk = signedReq.parseMetaSignedRequest(`${validSig}.${payloadB64}`, secret);
  if (parsedOk?.user_id !== "u1") {
    console.log("FAIL signed_request: valid signed_request failed");
    process.exit(1);
  }
  if (signedReq.parseMetaSignedRequest(`${validSig}.${payloadB64}`, "wrong-secret") !== null) {
    console.log("FAIL signed_request: forged secret accepted");
    process.exit(1);
  }

  // Property 4: Webhook parser distinguishes inbound DM, outbound echo, react, and unreact
  const events = webhook.parseMetaSocialWebhook({
    object: "instagram",
    entry: [
      {
        id: "ig-acct",
        messaging: [
          {
            sender: { id: "ig-usr" },
            recipient: { id: "ig-acct" },
            timestamp: 1734000000000,
            message: { mid: "m1", text: "Olá" },
          },
          {
            sender: { id: "ig-acct" },
            recipient: { id: "ig-usr" },
            timestamp: 1734000001000,
            message: { mid: "m2", is_echo: true, text: "Oi humano" },
          },
          {
            sender: { id: "ig-usr" },
            recipient: { id: "ig-acct" },
            timestamp: 1734000002000,
            reaction: { mid: "m1", action: "react", reaction: "love" },
          },
          {
            sender: { id: "ig-usr" },
            recipient: { id: "ig-acct" },
            timestamp: 1734000003000,
            reaction: { mid: "m1", action: "unreact" },
          },
        ],
      },
    ],
  });

  assert.equal(events.length, 4);
  if (events[0]?.kind !== "message" || events[0].direction !== "inbound") {
    console.log("FAIL webhook_inbound: inbound direction mismatch");
    process.exit(1);
  }
  if (events[1]?.kind !== "message" || events[1].direction !== "outbound") {
    console.log("FAIL webhook_echo: outbound echo direction mismatch");
    process.exit(1);
  }
  if (events[2]?.kind !== "reaction" || events[2].emoji !== "❤️") {
    console.log("FAIL webhook_react: reaction emoji not resolved");
    process.exit(1);
  }
  if (events[3]?.kind !== "reaction" || events[3].emoji !== null) {
    console.log("FAIL webhook_unreact: unreact did not clear emoji");
    process.exit(1);
  }

  console.log("BOUNDED pass: direct door, OAuth state/binding, signed_request HMAC, and webhook normalization verified.");
}

run().catch((err) => {
  console.log(`FAIL exception: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
