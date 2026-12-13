/**
 * GET /integrations/callback — alias curto para retorno OAuth em túneis/domínios externos.
 */
import type { NextRequest } from "next/server";
import { handleMetaSocialOAuthCallback } from "@/lib/channels/social/direct/callback-handler";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest): Promise<Response> {
  return handleMetaSocialOAuthCallback(req);
}
