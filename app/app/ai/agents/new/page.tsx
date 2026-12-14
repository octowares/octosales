import { redirect } from "next/navigation";

import { requireAuth, resolveActiveOrg } from "@/lib/auth/server";
import { ROLE_RANK } from "@/lib/auth/types";
import { listSelectableChannels } from "@/lib/channels/selectable";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { resolverBindingParaOrg } from "@/lib/ai/plataforma/bindings";
import { listarProvedoresAtivosDaPlataforma } from "@/lib/ai/plataforma/credenciais";

import { lerAmbiente } from "@/lib/instalacao/ambiente";
import { fusoUtilizavel } from "@/lib/tempo/fusos";
import { skillsDisponiveis } from "@/lib/ai/skills/skills-do-agente";

import { AgentForm } from "../[id]/_components/AgentForm";

export const dynamic = "force-dynamic";

async function provedoresComChaveGlobal(admin: ReturnType<typeof createAdminClient>): Promise<string[]> {
  const [daPlataforma, doAmbiente] = await Promise.all([
    listarProvedoresAtivosDaPlataforma(admin).catch(() => []),
    Promise.resolve(
      Object.entries(lerAmbiente().chavesDeProvedor)
        .filter(([, tem]) => tem)
        .map(([id]) => id),
    ),
  ]);
  return [...new Set([...daPlataforma, ...doAmbiente])];
}

export default async function NewAgentPage() {
  const user = await requireAuth();
  const activeOrg = await resolveActiveOrg(user);
  if (!activeOrg) redirect("/app");
  if (ROLE_RANK[activeOrg.role] < ROLE_RANK.admin) {
    redirect("/403");
  }

  const supabase = await createClient();
  const admin = createAdminClient();
  const [orgRes, binding, channelSessions, provedoresDaInstalacao, skills] = await Promise.all([
    supabase.from("organizations").select("settings").eq("id", activeOrg.orgId).maybeSingle(),
    resolverBindingParaOrg({ admin, organizationId: activeOrg.orgId, purpose: "agent_turn" }),
    listSelectableChannels(supabase, activeOrg.orgId),
    provedoresComChaveGlobal(admin),
    skillsDisponiveis(admin, activeOrg.orgId),
  ]);

  const llmDaOrg = (
    orgRes.data?.settings as { llm?: { provider?: string; default_model?: string } } | null
  )?.llm;

  return (
    <div className="flex h-full flex-col gap-6 p-6">
      <AgentForm
        mode="create"
        provedoresDaInstalacao={provedoresDaInstalacao}
        provedorPadrao={binding?.binding.provider ?? llmDaOrg?.provider}
        modeloPadrao={binding?.binding.model_id ?? llmDaOrg?.default_model}
        channelSessions={channelSessions}
        skills={skills}
        organizationTimezone={fusoUtilizavel(activeOrg.timezone)}
      />
    </div>
  );
}
