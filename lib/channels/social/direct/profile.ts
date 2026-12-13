/**
 * Consulta e promoção de perfil do contato via Graph API (IGSID / PSID).
 *
 * Nunca lança: se a Meta negar permissão ou der timeout, o webhook segue
 * e o nome é promovido assim que uma consulta posterior responder.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { graphBaseUrl } from "@/lib/channels/meta/graph-base";
import { ehIdentificadorTecnico } from "@/lib/contacts/rotulo-do-contato";
import { graphVersion } from "@/lib/graph-version";
import { logger } from "@/lib/logger";
import type { FetchLike } from "./oauth";

export interface MetaSocialProfile {
  readonly displayName: string | null;
  readonly username: string | null;
  readonly avatarUrl: string | null;
}

export function ehNomePlaceholderSocial(valor: string | null | undefined): boolean {
  if (!valor) return true;
  const trimmed = valor.trim();
  if (!trimmed) return true;
  if (ehIdentificadorTecnico(trimmed)) return true;
  if (/^(instagram|facebook|messenger)\s*(user|usu[aá]rio|contact|contato)?(\s+\d+)?$/i.test(trimmed)) {
    return true;
  }
  return /^(ig|fb)[_:-]?\d{4,}$/i.test(trimmed);
}

export async function fetchUserProfileName(params: {
  userId: string;
  platform: "instagram" | "facebook";
  accessToken: string;
  graphVersion?: string;
  fetchFn?: FetchLike;
}): Promise<MetaSocialProfile> {
  const { userId, platform, accessToken } = params;
  if (!userId?.trim() || !accessToken?.trim()) {
    return { displayName: null, username: null, avatarUrl: null };
  }

  const fetchFn = params.fetchFn ?? fetch;
  const ver = params.graphVersion ?? graphVersion();
  const base = graphBaseUrl(ver);
  const fields =
    platform === "instagram"
      ? "name,username,profile_pic"
      : "name,first_name,last_name,profile_pic";

  try {
    const res = await fetchFn(
      `${base}/${encodeURIComponent(userId.trim())}?fields=${fields}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
        signal: AbortSignal.timeout(5_000),
      },
    );

    if (!res.ok) {
      logger.debug("[meta_social.profile] Graph profile lookup não ok", {
        platform,
        status: res.status,
      });
      return { displayName: null, username: null, avatarUrl: null };
    }

    const body = (await res.json()) as {
      name?: unknown;
      username?: unknown;
      first_name?: unknown;
      last_name?: unknown;
      profile_pic?: unknown;
    };

    const rawName = typeof body.name === "string" ? body.name.trim() : "";
    const rawUsername =
      typeof body.username === "string" ? body.username.trim().replace(/^@/, "") : "";
    const composedName = [body.first_name, body.last_name]
      .filter((part): part is string => typeof part === "string" && part.trim().length > 0)
      .map((part) => part.trim())
      .join(" ");

    const bestName =
      (rawName && !ehNomePlaceholderSocial(rawName) ? rawName : "") ||
      (composedName && !ehNomePlaceholderSocial(composedName) ? composedName : "") ||
      (rawUsername ? `@${rawUsername}` : "");

    const avatarUrl =
      typeof body.profile_pic === "string" && body.profile_pic.startsWith("http")
        ? body.profile_pic.trim()
        : null;

    return {
      displayName: bestName || null,
      username: rawUsername || null,
      avatarUrl,
    };
  } catch (err) {
    logger.debug("[meta_social.profile] timeout ou erro de rede na leitura do perfil", {
      platform,
      error: err instanceof Error ? err.message : String(err),
    });
    return { displayName: null, username: null, avatarUrl: null };
  }
}

export async function resolveAndUpgradeContactProfile(params: {
  admin: SupabaseClient;
  organizationId: string;
  contactId: string;
  participantId: string;
  platform: "instagram" | "facebook";
  accessToken: string | null;
  graphVersion?: string;
  fetchFn?: FetchLike;
  prefetchedProfile?: MetaSocialProfile;
}): Promise<string | null> {
  const { admin, organizationId, contactId, participantId, platform, accessToken } = params;

  const { data, error } = await admin
    .from("contacts")
    .select("name, display_name, avatar_url")
    .eq("organization_id", organizationId)
    .eq("id", contactId)
    .maybeSingle();

  if (error || !data) return null;

  const contact = data as {
    name?: string | null;
    display_name?: string | null;
    avatar_url?: string | null;
  };

  const nameIsPlaceholder = ehNomePlaceholderSocial(contact.name);
  const displayIsPlaceholder = ehNomePlaceholderSocial(contact.display_name);
  const needsProfile = nameIsPlaceholder || displayIsPlaceholder || !contact.avatar_url;

  if (!needsProfile || (!accessToken && !params.prefetchedProfile)) {
    return (
      (!nameIsPlaceholder ? contact.name : null) ??
      (!displayIsPlaceholder ? contact.display_name : null) ??
      null
    );
  }

  const profile =
    params.prefetchedProfile ??
    (await fetchUserProfileName({
      userId: participantId,
      platform,
      accessToken: accessToken!,
      graphVersion: params.graphVersion,
      fetchFn: params.fetchFn,
    }));

  if (!profile.displayName && !profile.avatarUrl) {
    return (
      (!nameIsPlaceholder ? contact.name : null) ??
      (!displayIsPlaceholder ? contact.display_name : null) ??
      null
    );
  }

  const patch: Record<string, unknown> = {};
  if (profile.displayName) {
    if (displayIsPlaceholder) patch.display_name = profile.displayName;
    if (nameIsPlaceholder) patch.name = profile.displayName;
  }
  if (profile.avatarUrl && !contact.avatar_url) {
    patch.avatar_url = profile.avatarUrl;
  }

  if (Object.keys(patch).length > 0) {
    await admin
      .from("contacts")
      .update(patch)
      .eq("organization_id", organizationId)
      .eq("id", contactId);
  }

  return (
    (typeof patch.name === "string" ? patch.name : null) ??
    (!nameIsPlaceholder ? contact.name : null) ??
    profile.displayName ??
    null
  );
}
