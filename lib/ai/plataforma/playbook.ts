import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/lib/database.types";
import { createAdminClient } from "@/lib/supabase/admin";
import { validatePlaybookLayerContent } from "@/lib/agent-engine/agent/playbook";

/**
 * Gerenciamento de versões e ponteiro da camada global `platform` do Playbook.
 * Separado de `padroes.ts` para não puxar `lib/agent-engine` ao grafo do Jev.
 */

export interface PlatformPlaybookState {
  versionId: string | null;
  content: string | null;
  updatedAt: string | null;
  history: Array<{ id: string; created_at: string; content_preview: string }>;
}

export async function lerPlaybookDaPlataforma(
  admin: SupabaseClient<Database> = createAdminClient(),
): Promise<PlatformPlaybookState> {
  const { data: ptr } = await admin
    .from("playbook_pointers")
    .select("version_id, updated_at")
    .is("organization_id", null)
    .eq("layer", "platform")
    .maybeSingle();

  let currentContent: string | null = null;
  if (ptr?.version_id) {
    const { data: ver } = await admin
      .from("playbook_versions")
      .select("content")
      .eq("id", ptr.version_id)
      .maybeSingle();
    currentContent = ver?.content ?? null;
  }

  const { data: versions } = await admin
    .from("playbook_versions")
    .select("id, created_at, content")
    .is("organization_id", null)
    .eq("layer", "platform")
    .order("created_at", { ascending: false })
    .limit(15);

  return {
    versionId: ptr?.version_id ?? null,
    content: currentContent,
    updatedAt: ptr?.updated_at ?? null,
    history: (versions ?? []).map((v) => ({
      id: v.id,
      created_at: v.created_at,
      content_preview: v.content.slice(0, 120),
    })),
  };
}

export async function publicarPlaybookDaPlataforma(
  admin: SupabaseClient<Database>,
  _actorUserId: string,
  content: string,
): Promise<PlatformPlaybookState> {
  validatePlaybookLayerContent(content);

  const { data: version, error: verErr } = await admin
    .from("playbook_versions")
    .insert({
      organization_id: null,
      layer: "platform",
      content,
    })
    .select("id")
    .single();

  if (verErr || !version) {
    throw new Error(`playbook_versions insert failed: ${verErr?.message ?? "unknown"}`);
  }

  const { data: existingPtr } = await admin
    .from("playbook_pointers")
    .select("version_id")
    .is("organization_id", null)
    .eq("layer", "platform")
    .maybeSingle();

  if (existingPtr) {
    const { error: ptrErr } = await admin
      .from("playbook_pointers")
      .update({ version_id: version.id, updated_at: new Date().toISOString() })
      .is("organization_id", null)
      .eq("layer", "platform");
    if (ptrErr) {
      throw new Error(`playbook_pointers update failed: ${ptrErr.message}`);
    }
  } else {
    const { error: ptrErr } = await admin
      .from("playbook_pointers")
      .insert({
        organization_id: null,
        layer: "platform",
        version_id: version.id,
      });
    if (ptrErr) {
      throw new Error(`playbook_pointers insert failed: ${ptrErr.message}`);
    }
  }

  return lerPlaybookDaPlataforma(admin);
}

export async function reverterPlaybookDaPlataforma(
  admin: SupabaseClient<Database>,
  _actorUserId: string,
  versionId: string,
): Promise<PlatformPlaybookState> {
  const { data: target, error: findErr } = await admin
    .from("playbook_versions")
    .select("id")
    .eq("id", versionId)
    .is("organization_id", null)
    .eq("layer", "platform")
    .maybeSingle();

  if (findErr || !target) {
    throw new Error("playbook_version_not_found");
  }

  const { data: existingPtr } = await admin
    .from("playbook_pointers")
    .select("version_id")
    .is("organization_id", null)
    .eq("layer", "platform")
    .maybeSingle();

  if (existingPtr) {
    const { error } = await admin
      .from("playbook_pointers")
      .update({ version_id: versionId, updated_at: new Date().toISOString() })
      .is("organization_id", null)
      .eq("layer", "platform");
    if (error) throw new Error(error.message);
  } else {
    const { error } = await admin
      .from("playbook_pointers")
      .insert({
        organization_id: null,
        layer: "platform",
        version_id: versionId,
      });
    if (error) throw new Error(error.message);
  }

  return lerPlaybookDaPlataforma(admin);
}
