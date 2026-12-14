import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import {
  falhaDaEscritaDePlatformAdmin,
  requirePlatformAdminEscrita,
  type PlatformAdminContext,
} from "@/lib/auth/requirePlatformAdmin";
import { audit } from "@/lib/audit";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { revalidarCredencialDaPlataforma } from "@/lib/ai/plataforma/credenciais";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const uuidParamSchema = z.string().uuid();

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;
  const requestId = randomUUID();

  let adminCtx: PlatformAdminContext;
  try {
    adminCtx = await requirePlatformAdminEscrita();
  } catch (err) {
    return falhaDaEscritaDePlatformAdmin(err, requestId);
  }

  const { id } = await params;
  if (!uuidParamSchema.safeParse(id).success) {
    return fail("validation_failed", "ID de credencial inválido.", 400, { requestId });
  }

  const admin = createAdminClient();
  const res = await revalidarCredencialDaPlataforma(admin, id, adminCtx.user.id);
  if (!res.ok) {
    return fail(
      res.status === 404 ? "not_found" : "validation_failed",
      `Falha ao revalidar chave (${res.error}).`,
      res.status,
      { requestId },
    );
  }

  void audit({
    action: "platform_ai.credential_revalidated",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "platform_ai_credential",
    resourceId: id,
    requestId,
    metadata: { models_count: res.credential.models_available.length },
  });

  return ok({ credential: res.credential }, { requestId });
}
