/**
 * /api/v1/ai/credentials — DESATIVADO (410 Gone).
 * Credenciais de IA são gerenciadas globalmente pelo operador em /admin/ai/credentials.
 */
import { randomUUID } from "node:crypto";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";

export const dynamic = "force-dynamic";

const MSG =
  "Gerenciamento de credenciais de IA por organização foi desativado; a plataforma usa configuração global do operador.";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_credentials" });
  if (!authz.ok) return authz.response;
  return fail("gone", MSG, 410, { requestId });
}

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "ai_credentials" });
  if (!authz.ok) return authz.response;
  return fail("gone", MSG, 410, { requestId });
}
