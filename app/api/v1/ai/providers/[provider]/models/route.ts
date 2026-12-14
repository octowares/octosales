/**
 * /api/v1/ai/providers/[provider]/models — DESATIVADO (410 Gone).
 */
import { randomUUID } from "node:crypto";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";

export const dynamic = "force-dynamic";

const MSG =
  "Listagem de modelos por provedor da organização foi desativada; use a configuração global do operador.";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  return fail("gone", MSG, 410, { requestId });
}
