"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { AgentRow } from "@/hooks/ai/useAgent";
import type { ChannelSessionLite } from "./AgentForm";

export function LegacyRecovery({
  agent,
  channels,
  hasVersion,
  provedorPadrao,
  modeloPadrao,
  readOnly,
}: {
  agent: AgentRow;
  channels: ChannelSessionLite[];
  hasVersion: boolean;
  provedorPadrao?: string;
  modeloPadrao?: string;
  readOnly?: boolean;
}) {
  const t = useT(),
    router = useRouter(),
    [channel, setChannel] = useState(""),
    [busy, setBusy] = useState(false);

  const provider = provedorPadrao?.trim() || "anthropic";
  const model = modeloPadrao?.trim() || agent.model?.trim() || "claude-sonnet-4-6";

  async function recover() {
    setBusy(true);
    try {
      await apiClient.post(`/api/v1/ai/agents/${agent.id}/reconcile`, {
        channel_id: channel,
        provider,
        model,
      });
      router.refresh();
    } catch (e) {
      showApiError(e);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="space-y-3 rounded-md border border-amber-500/40 bg-amber-500/5 p-4"
      aria-label={t("Recuperar agente legado")}
    >
      <h2 className="font-medium">
        {t("Este agente precisa concluir a configuração para atender.")}
      </h2>
      <p className="text-sm">
        {t(
          "O prompt e o conhecimento serão preservados. Nenhuma permissão para alterar negócios ou agenda será adicionada.",
        )}
      </p>
      {hasVersion ? (
        <p className="text-sm">
          {t("Já existe uma versão preservada. Revise, teste e publique pelo editor abaixo.")}
        </p>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-sm">
              {t("Canal")}
              <select
                aria-label={t("Canal da recuperação")}
                className="mt-1 block w-full rounded-md border bg-background p-2"
                value={channel}
                onChange={(e) => setChannel(e.target.value)}
              >
                <option value="">{t("Escolha um canal")}</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.display_name}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Button
            type="button"
            disabled={readOnly || busy || !channel}
            onClick={recover}
          >
            {t(busy ? "Conferindo configuração…" : "Conferir e publicar configuração preservada")}
          </Button>
        </>
      )}
    </section>
  );
}
