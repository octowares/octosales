/**
 * /api/v1/ai/providers — DESATIVADO (410 Gone).
 * Seleção de provedor e bindings por ponto são configurados globalmente em /admin/ai/models.
 */
import { randomUUID } from "node:crypto";
import { fail } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { requireSupportWrite } from "@/lib/impersonate/support";

export const dynamic = "force-dynamic";

const MSG =
  "Configuração de provedores por organização foi desativada; a plataforma usa configuração global do operador.";

export async function GET(): Promise<Response> {
  const requestId = randomUUID();
  const authz = await requireRole("manager", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  return fail("gone", MSG, 410, { requestId });
}

export async function PUT(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  return fail("gone", MSG, 410, { requestId });
}

export async function PATCH(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  return fail("gone", MSG, 410, { requestId });
}

export async function POST(): Promise<Response> {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();
  const authz = await requireRole("admin", { requestId, resource: "ai_providers" });
  if (!authz.ok) return authz.response;
  return fail("gone", MSG, 410, { requestId });
}
