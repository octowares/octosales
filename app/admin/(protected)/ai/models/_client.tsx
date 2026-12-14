"use client";

import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import {
  DEFAULT_PURPOSE,
  PLATFORM_MAIN_BINDING_GROUPS,
  PLATFORM_PROVIDERS,
  VALID_PLATFORM_PURPOSES,
} from "@/lib/ai/plataforma/catalogo";
import type { PlatformBindingRow, SavePlatformBindingInput } from "@/lib/ai/plataforma/bindings";
import type { PlatformCredentialRow } from "@/lib/ai/plataforma/credenciais";
import { PONTOS_DE_IA } from "@/lib/ai/pontos/registro";
import { CaretDown, CaretUp, Check, XCircle } from "@/lib/ui/icons";

interface PlanItem {
  id: string;
  nome: string;
  intervalo: string;
  preco_cents: number;
  moeda: string;
}

interface CatalogItem {
  provider: string;
  model_id: string;
  display_name: string;
}

interface Props {
  initialBindings: PlatformBindingRow[];
  credentials: PlatformCredentialRow[];
  plans: PlanItem[];
  catalog: CatalogItem[];
}

interface DraftRow {
  provider: string;
  model_id: string;
  credential_id: string;
  base_url: string;
  is_enabled: boolean;
}

const PURPOSE_META = new Map<string, { label: string; description: string }>([
  [
    DEFAULT_PURPOSE,
    {
      label: "Modelo padrão (todos os pontos)",
      description: "Usado em qualquer atendimento ou função sem regra específica.",
    },
  ],
  ...PONTOS_DE_IA.map((p) => [p.id, { label: p.rotulo, description: p.oQueFaz }] as const),
]);

const MAIN_PURPOSE_SET = new Set<string>(
  PLATFORM_MAIN_BINDING_GROUPS.flatMap((g) => g.purposes),
);

const ADVANCED_PURPOSES = PONTOS_DE_IA.filter((p) => !MAIN_PURPOSE_SET.has(p.id));

export function AdminAiModelsClient({ initialBindings, credentials, plans, catalog }: Props) {
  const t = useT();
  const [bindings, setBindings] = useState<PlatformBindingRow[]>(initialBindings);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [showAreaRouting, setShowAreaRouting] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [drafts, setDrafts] = useState<Record<string, DraftRow>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const keyFor = (planId: string | null, purpose: string) => `${planId ?? "global"}::${purpose}`;

  function getSavedRow(planId: string | null, purpose: string): PlatformBindingRow | undefined {
    return bindings.find((b) => b.plan_id === planId && b.purpose === purpose);
  }

  function getEffectiveDraft(purpose: string): DraftRow {
    const k = keyFor(selectedPlanId, purpose);
    if (drafts[k]) return drafts[k];

    const exact = getSavedRow(selectedPlanId, purpose);
    const inherited =
      selectedPlanId !== null
        ? getSavedRow(selectedPlanId, DEFAULT_PURPOSE) ?? getSavedRow(null, purpose) ?? getSavedRow(null, DEFAULT_PURPOSE)
        : undefined;
    const base = exact ?? inherited;
    return {
      provider: base?.provider ?? "vercel_ai_gateway",
      model_id: base?.model_id ?? "",
      credential_id: base?.credential_id ?? "",
      base_url: base?.base_url ?? "",
      is_enabled: exact ? exact.is_enabled : true,
    };
  }

  function updateDraft(purpose: string, patch: Partial<DraftRow>) {
    const current = getEffectiveDraft(purpose);
    const k = keyFor(selectedPlanId, purpose);
    setDrafts((prev) => ({ ...prev, [k]: { ...current, ...patch } }));
    setFeedback(null);
  }

  const modelsByProvider = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const c of credentials) {
      if (!c.is_active) continue;
      const list = map.get(c.provider) ?? [];
      for (const m of c.models_available) {
        if (!list.includes(m)) list.push(m);
      }
      map.set(c.provider, list);
    }
    for (const item of catalog) {
      const list = map.get(item.provider) ?? [];
      if (!list.includes(item.model_id)) list.push(item.model_id);
      map.set(item.provider, list);
    }
    return map;
  }, [credentials, catalog]);

  async function saveSingle(purpose: string, clear = false) {
    const k = keyFor(selectedPlanId, purpose);
    setSavingKey(k);
    setFeedback(null);
    const draft = getEffectiveDraft(purpose);

    const payload: SavePlatformBindingInput = clear
      ? { plan_id: selectedPlanId, purpose, clear: true }
      : {
          plan_id: selectedPlanId,
          purpose,
          provider: draft.provider,
          model_id: draft.model_id.trim(),
          credential_id: draft.credential_id || null,
          base_url: draft.base_url.trim() || null,
          is_enabled: draft.is_enabled,
        };

    try {
      const res = await fetch("/api/v1/admin/ai/models", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bindings: [payload] }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { bindings?: PlatformBindingRow[] };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data?.bindings) {
        setFeedback({
          kind: "error",
          text: json.error?.message ?? t("Não foi possível salvar esta regra."),
        });
        return;
      }
      setBindings(json.data.bindings);
      setDrafts((prev) => {
        const next = { ...prev };
        delete next[k];
        return next;
      });
      setFeedback({
        kind: "ok",
        text: clear
          ? t("Regra restaurada para herdar do nível superior.")
          : t("Roteamento salvo e ativo em produção."),
      });
    } catch {
      setFeedback({
        kind: "error",
        text: t("Erro de rede ao salvar esta regra."),
      });
    } finally {
      setSavingKey(null);
    }
  }

  const globalBindings = useMemo(
    () => bindings.filter((b) => b.plan_id === null),
    [bindings],
  );

  async function copyAllFromGlobal() {
    if (selectedPlanId === null) return;
    const validGlobal = globalBindings.filter((b) => VALID_PLATFORM_PURPOSES.has(b.purpose));
    if (validGlobal.length === 0) return;

    const hasPlanOverrides = bindings.some((b) => b.plan_id === selectedPlanId);
    if (
      hasPlanOverrides &&
      typeof window !== "undefined" &&
      !window.confirm(t("Este plano já possui regras personalizadas. Sobrescrever com o Global?"))
    ) {
      return;
    }

    const k = `${selectedPlanId}::__copy_global__`;
    setSavingKey(k);
    setFeedback(null);
    const payload: SavePlatformBindingInput[] = validGlobal.map((b) => ({
      plan_id: selectedPlanId,
      purpose: b.purpose,
      provider: b.provider,
      model_id: b.model_id,
      credential_id: b.credential_id,
      base_url: b.base_url,
      is_enabled: b.is_enabled,
    }));

    try {
      const res = await fetch("/api/v1/admin/ai/models", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ bindings: payload }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { bindings?: PlatformBindingRow[] };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data?.bindings) {
        setFeedback({
          kind: "error",
          text: json.error?.message ?? t("Não foi possível copiar as regras do Global."),
        });
        return;
      }
      setBindings(json.data.bindings);
      setDrafts((prev) => {
        const next = { ...prev };
        for (const key of Object.keys(next)) {
          if (key.startsWith(`${selectedPlanId}::`)) delete next[key];
        }
        return next;
      });
      setFeedback({
        kind: "ok",
        text: t("Regras globais copiadas para este plano."),
      });
    } catch {
      setFeedback({
        kind: "error",
        text: t("Erro de rede ao copiar as regras do Global."),
      });
    } finally {
      setSavingKey(null);
    }
  }

  function renderPurposeEditor(purpose: string) {
    const meta = PURPOSE_META.get(purpose) ?? { label: purpose, description: "" };
    const saved = getSavedRow(selectedPlanId, purpose);
    const draft = getEffectiveDraft(purpose);
    const k = keyFor(selectedPlanId, purpose);
    const isBusy = savingKey === k;
    const providerCreds = credentials.filter((c) => c.provider === draft.provider && c.is_active);
    const suggestions = modelsByProvider.get(draft.provider) ?? [];
    const datalistId = `models-${selectedPlanId ?? "global"}-${purpose}`;

    return (
      <div key={purpose} className="space-y-3 rounded-lg border bg-background/60 p-3.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{meta.label}</span>
              {saved ? (
                <Badge variant={saved.is_enabled ? "default" : "secondary"}>
                  {saved.is_enabled ? t("Configurado") : t("Desligado")}
                </Badge>
              ) : (
                <Badge variant="outline">{t("Herdado")}</Badge>
              )}
            </div>
            {meta.description ? (
              <p className="mt-0.5 text-xs text-muted-foreground">{meta.description}</p>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            {saved ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-11 lg:min-h-9"
                disabled={isBusy}
                onClick={() => saveSingle(purpose, true)}
              >
                {t("Restaurar herança")}
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              className="min-h-11 lg:min-h-9"
              disabled={isBusy || !draft.model_id.trim()}
              onClick={() => saveSingle(purpose, false)}
            >
              {isBusy ? t("Salvando…") : t("Salvar")}
            </Button>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          <div className="space-y-1">
            <Label htmlFor={`${k}-provider`} className="text-xs">
              {t("Provedor")}
            </Label>
            <select
              id={`${k}-provider`}
              value={draft.provider}
              onChange={(e) => updateDraft(purpose, { provider: e.target.value, credential_id: "" })}
              className="flex min-h-11 w-full rounded-md border border-input bg-background px-2.5 text-sm shadow-xs lg:min-h-9 lg:text-xs"
            >
              {PLATFORM_PROVIDERS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.rotulo}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor={`${k}-model`} className="text-xs">
              {t("Modelo")}
            </Label>
            <Input
              id={`${k}-model`}
              list={datalistId}
              className="min-h-11 text-sm lg:min-h-9 lg:text-xs"
              value={draft.model_id}
              onChange={(e) => updateDraft(purpose, { model_id: e.target.value })}
              placeholder={t("Ex.: anthropic/claude-sonnet-4.5 ou gpt-5-mini")}
            />
            {suggestions.length > 0 ? (
              <datalist id={datalistId}>
                {suggestions.slice(0, 100).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            ) : null}
          </div>

          <div className="space-y-1">
            <Label htmlFor={`${k}-cred`} className="text-xs">
              {t("Chave específica (opcional)")}
            </Label>
            <select
              id={`${k}-cred`}
              value={draft.credential_id}
              onChange={(e) => updateDraft(purpose, { credential_id: e.target.value })}
              className="flex min-h-11 w-full rounded-md border border-input bg-background px-2.5 text-sm shadow-xs lg:min-h-9 lg:text-xs"
            >
              <option value="">{t("Automática do provedor")}</option>
              {providerCreds.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label} (••••{c.api_key_last4})
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
    );
  }

  const specificOverridesCount = useMemo(
    () =>
      bindings.filter((b) => b.plan_id === selectedPlanId && b.purpose !== DEFAULT_PURPOSE).length,
    [bindings, selectedPlanId],
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex flex-wrap items-center gap-2"
          role="group"
          aria-label={t("Escopo por plano")}
        >
          <Button
            type="button"
            variant={selectedPlanId === null ? "default" : "outline"}
            size="sm"
            className="min-h-11 lg:min-h-9"
            aria-pressed={selectedPlanId === null}
            onClick={() => setSelectedPlanId(null)}
          >
            {t("Global (Padrão)")}
          </Button>
          {plans.map((plan) => {
            const overridesCount = bindings.filter((b) => b.plan_id === plan.id).length;
            return (
              <Button
                key={plan.id}
                type="button"
                variant={selectedPlanId === plan.id ? "default" : "outline"}
                size="sm"
                className="min-h-11 lg:min-h-9"
                aria-pressed={selectedPlanId === plan.id}
                onClick={() => setSelectedPlanId(plan.id)}
              >
                {plan.nome}
                {overridesCount > 0 ? (
                  <span className="ml-1.5 rounded bg-background/20 px-1.5 py-0.5 text-[10px]">
                    {overridesCount}
                  </span>
                ) : null}
              </Button>
            );
          })}
          {selectedPlanId !== null && globalBindings.length > 0 ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              className="min-h-11 lg:min-h-9"
              disabled={savingKey !== null}
              onClick={copyAllFromGlobal}
            >
              {savingKey === `${selectedPlanId}::__copy_global__`
                ? t("Copiando…")
                : t("Copiar do Global")}
            </Button>
          ) : null}
        </div>

        {feedback ? (
          <p
            className={
              feedback.kind === "ok"
                ? "flex items-center gap-1.5 text-sm text-emerald-600 dark:text-emerald-400"
                : "flex items-center gap-1.5 text-sm text-destructive"
            }
          >
            {feedback.kind === "ok" ? <Check size={16} /> : <XCircle size={16} />}
            <span>{feedback.text}</span>
          </p>
        ) : null}
      </div>

      <div className="grid gap-4">
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">
              {selectedPlanId === null
                ? t("Passo 1: escolha o modelo padrão para toda a plataforma")
                : t("Modelo padrão deste plano")}
            </CardTitle>
            <CardDescription>
              {t(
                "Basta definir e salvar este modelo para que atendimento, retomadas e novas empresas já funcionem. Áreas abaixo são opcionais.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>{renderPurposeEditor(DEFAULT_PURPOSE)}</CardContent>
        </Card>

        <Card>
          <CardHeader className="pb-3">
            <button
              type="button"
              onClick={() => setShowAreaRouting((v) => !v)}
              aria-expanded={showAreaRouting}
              className="flex min-h-11 w-full items-center justify-between gap-3 text-left"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle className="text-base">
                    {t("Ajustar modelos por área ou função (opcional)")}
                  </CardTitle>
                  {specificOverridesCount > 0 ? (
                    <Badge variant="secondary">
                      {specificOverridesCount} {t("regras específicas")}
                    </Badge>
                  ) : (
                    <Badge variant="outline">{t("Herdando do padrão")}</Badge>
                  )}
                </div>
                <CardDescription>
                  {t(
                    "Personalize apenas se quiser um modelo separado para classificador rápido (Jev), embeddings, transcrição de áudio ou pontos avançados.",
                  )}
                </CardDescription>
              </div>
              {showAreaRouting ? <CaretUp size={18} /> : <CaretDown size={18} />}
            </button>
          </CardHeader>

          {showAreaRouting ? (
            <CardContent className="space-y-4">
              {PLATFORM_MAIN_BINDING_GROUPS.map((group) => {
                const areaPurposes = group.purposes.filter((p) => p !== DEFAULT_PURPOSE);
                if (areaPurposes.length === 0) return null;
                return (
                  <Card key={group.key}>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-base">{group.label}</CardTitle>
                      <CardDescription>{group.description}</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3">
                      {areaPurposes.map((purpose) => renderPurposeEditor(purpose))}
                    </CardContent>
                  </Card>
                );
              })}

              <Card>
                <CardHeader className="pb-3">
                  <button
                    type="button"
                    onClick={() => setShowAdvanced((v) => !v)}
                    aria-expanded={showAdvanced}
                    className="flex min-h-11 w-full items-center justify-between gap-3 text-left"
                  >
                    <div>
                      <CardTitle className="text-base">
                        {t("Roteamento avançado por ponto")} ({ADVANCED_PURPOSES.length}{" "}
                        {t("pontos")})
                      </CardTitle>
                      <CardDescription>
                        {t(
                          "Ajuste fino opcional por função específica do motor de agentes, mídia, RAG e prospecção.",
                        )}
                      </CardDescription>
                    </div>
                    {showAdvanced ? <CaretUp size={18} /> : <CaretDown size={18} />}
                  </button>
                </CardHeader>
                {showAdvanced ? (
                  <CardContent className="space-y-3">
                    {ADVANCED_PURPOSES.map((p) => renderPurposeEditor(p.id))}
                  </CardContent>
                ) : null}
              </Card>
            </CardContent>
          ) : null}
        </Card>
      </div>
    </div>
  );
}
