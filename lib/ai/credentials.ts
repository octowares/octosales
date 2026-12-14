import { resolverCredencialAtivaDaPlataforma } from "@/lib/ai/plataforma/credenciais";
import { type ProvedorComChave } from "@/lib/ai/pontos/provedores";
import { createAdminClient } from "@/lib/supabase/admin";

export interface LoadedCredential {
  apiKey: string;
  provider: ProvedorComChave;
  label: string;
  baseUrl: string | null;
}

export class CredentialUnavailableError extends Error {
  constructor(
    public readonly reason:
      | "not_found"
      | "inactive"
      | "not_validated"
      | "wrong_org"
      | "decrypt_failed",
    message: string,
  ) {
    super(message);
    this.name = "CredentialUnavailableError";
  }
}

/**
 * Carrega e decifra uma credencial global da plataforma in-memory.
 */
export async function loadCredential(
  id: string,
  _organizationId?: string,
): Promise<LoadedCredential> {
  const cred = await resolverCredencialAtivaDaPlataforma({
    admin: createAdminClient(),
    credentialId: id,
  });
  if (!cred) {
    throw new CredentialUnavailableError("not_found", "credential global não encontrada ou inativa");
  }
  return {
    apiKey: cred.apiKey,
    provider: cred.provider as ProvedorComChave,
    label: cred.label,
    baseUrl: cred.baseUrl,
  };
}
