import { notFound } from "next/navigation";

import { loadAuthUser } from "@/lib/auth/server";
import { listarBindingsDaPlataforma } from "@/lib/ai/plataforma/bindings";
import { listarCredenciaisDaPlataforma } from "@/lib/ai/plataforma/credenciais";
import { createAdminClient } from "@/lib/supabase/admin";
import { AdminAiModelsClient } from "./_client";

export const metadata = { title: "Modelos e Planos — IA Global" };
export const dynamic = "force-dynamic";

export default async function AdminAiModelsPage() {
  const usuario = await loadAuthUser();
  if (!usuario?.is_platform_admin) notFound();

  const admin = createAdminClient();
  const [bindings, credentials, plansRes, catalogRes] = await Promise.all([
    listarBindingsDaPlataforma(admin),
    listarCredenciaisDaPlataforma(admin),
    admin
      .from("cobranca_planos")
      .select("id, nome, intervalo, preco_cents, moeda")
      .is("arquivado_em", null)
      .order("preco_cents", { ascending: true }),
    admin
      .from("ai_models")
      .select("provider, model_id, display_name, is_default_for_provider, supports_tools, supports_embedding, supports_vision")
      .is("deprecated_at", null)
      .order("provider", { ascending: true })
      .order("model_id", { ascending: true }),
  ]);

  return (
    <AdminAiModelsClient
      initialBindings={bindings}
      credentials={credentials}
      plans={(plansRes.data ?? []) as Array<{ id: string; nome: string; intervalo: string; preco_cents: number; moeda: string }>}
      catalog={(catalogRes.data ?? []) as Array<{ provider: string; model_id: string; display_name: string }>}
    />
  );
}
