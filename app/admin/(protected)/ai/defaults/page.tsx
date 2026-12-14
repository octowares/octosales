import { notFound } from "next/navigation";

import { loadAuthUser } from "@/lib/auth/server";
import { lerPadroesDaPlataforma } from "@/lib/ai/plataforma/padroes";
import { lerPlaybookDaPlataforma } from "@/lib/ai/plataforma/playbook";
import { createAdminClient } from "@/lib/supabase/admin";
import { AdminAiDefaultsClient } from "./_client";

export const metadata = { title: "Padrões e Guardrails — IA Global" };
export const dynamic = "force-dynamic";

export default async function AdminAiDefaultsPage() {
  const usuario = await loadAuthUser();
  if (!usuario?.is_platform_admin) notFound();

  const admin = createAdminClient();
  const [defaults, playbook] = await Promise.all([
    lerPadroesDaPlataforma({ admin }),
    lerPlaybookDaPlataforma(admin),
  ]);

  return <AdminAiDefaultsClient initialDefaults={defaults} initialPlaybook={playbook} />;
}
