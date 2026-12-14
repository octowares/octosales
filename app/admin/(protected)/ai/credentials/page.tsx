import { notFound } from "next/navigation";

import { loadAuthUser } from "@/lib/auth/server";
import { listarCredenciaisDaPlataforma } from "@/lib/ai/plataforma/credenciais";
import { createAdminClient } from "@/lib/supabase/admin";
import { AdminAiCredentialsClient } from "./_client";

export const metadata = { title: "Chaves de IA — IA Global" };
export const dynamic = "force-dynamic";

export default async function AdminAiCredentialsPage() {
  const usuario = await loadAuthUser();
  if (!usuario?.is_platform_admin) notFound();

  const admin = createAdminClient();
  const credentials = await listarCredenciaisDaPlataforma(admin);

  return <AdminAiCredentialsClient initialCredentials={credentials} />;
}
