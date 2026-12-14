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
import {
  atualizarCredencialDaPlataforma,
  removerCredencialDaPlataforma,
} from "@/lib/ai/plataforma/credenciais";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const uuidParamSchema = z.string().uuid();

const patchCredentialSchema = z
  .object({
    label: z.string().trim().min(1).max(120).optional(),
    is_active: z.boolean().optional(),
    api_key: z.string().trim().min(1).max(4096).optional(),
    base_url: z
      .string()
      .trim()
      .url()
      .refine((v) => /^https?:\/\//i.test(v), "endpoint precisa usar http:// ou https://")
      .nullable()
      .optional(),
  })
  .strict();

export async function PATCH(
  req: NextRequest,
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

  const parsed = patchCredentialSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return fail("validation_failed", "Payload inválido.", 400, {
      requestId,
      details: parsed.error.flatten(),
    });
  }

  const admin = createAdminClient();
  const res = await atualizarCredencialDaPlataforma(admin, id, {
    ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
    ...(parsed.data.is_active !== undefined ? { isActive: parsed.data.is_active } : {}),
    ...(parsed.data.api_key !== undefined ? { apiKey: parsed.data.api_key } : {}),
    ...(parsed.data.base_url !== undefined ? { baseUrl: parsed.data.base_url } : {}),
    actorUserId: adminCtx.user.id,
  });

  if (!res.ok) {
    return fail(
      res.status === 404 ? "not_found" : "validation_failed",
      res.error,
      res.status,
      { requestId },
    );
  }

  void audit({
    action: "platform_ai.credential_updated",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "platform_ai_credential",
    resourceId: id,
    requestId,
    metadata: {
      trocou_chave: parsed.data.api_key !== undefined,
      is_active: res.credential.is_active,
    },
  });

  return ok({ credential: res.credential }, { requestId });
}

export async function DELETE(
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
  const res = await removerCredencialDaPlataforma(admin, id);
  if (!res.ok) {
    return fail(
      res.status === 404 ? "not_found" : "internal_error",
      res.error,
      res.status,
      { requestId },
    );
  }

  void audit({
    action: "platform_ai.credential_deleted",
    actorUserId: adminCtx.user.id,
    actingAsPlatformAdmin: true,
    bypassedRls: true,
    resourceType: "platform_ai_credential",
    resourceId: id,
    requestId,
  });

  return ok({ deleted: true, id }, { requestId });
}
