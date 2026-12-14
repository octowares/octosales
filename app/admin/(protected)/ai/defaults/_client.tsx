"use client";

import { useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/hooks/i18n/useT";
import type { GuardrailItem } from "@/lib/ai/guardrails-schema";
import type { PlatformAiDefaultsRow } from "@/lib/ai/plataforma/padroes";
import type { PlatformPlaybookState } from "@/lib/ai/plataforma/playbook";
import { Check, ClockCounterClockwise, Plus, ShieldCheck, Trash, XCircle } from "@/lib/ui/icons";

interface Props {
  initialDefaults: PlatformAiDefaultsRow;
  initialPlaybook: PlatformPlaybookState;
}

type TriState = "inherit" | "on" | "off";

function toTri(v: boolean | null): TriState {
  if (v === true) return "on";
  if (v === false) return "off";
  return "inherit";
}

function fromTri(v: TriState): boolean | null {
  if (v === "on") return true;
  if (v === "off") return false;
  return null;
}

function labelDaCamada(
  field:
    | "guardrail_promessa_semantica"
    | "guardrail_jailbreak"
    | "guardrail_afirmacao_clinica"
    | "guardrail_restricao_comercial",
  t: (k: string) => string,
): string {
  switch (field) {
    case "guardrail_promessa_semantica":
      return t("Promessa semântica");
    case "guardrail_jailbreak":
      return t("Proteção contra jailbreak");
    case "guardrail_afirmacao_clinica":
      return t("Afirmação clínica / jurídica");
    case "guardrail_restricao_comercial":
      return t("Restrição comercial (preços com equipe)");
  }
}

function parseFiniteOrNull(raw: string): number | null {
  if (raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

const GUARDRAIL_LAYER_FIELDS = [
  "guardrail_promessa_semantica",
  "guardrail_jailbreak",
  "guardrail_afirmacao_clinica",
  "guardrail_restricao_comercial",
] as const;

export function AdminAiDefaultsClient({ initialDefaults, initialPlaybook }: Props) {
  const t = useT();
  const [defaults, setDefaults] = useState<PlatformAiDefaultsRow>(initialDefaults);
  const [playbook, setPlaybook] = useState<PlatformPlaybookState>(initialPlaybook);
  const [playbookContent, setPlaybookContent] = useState<string>(initialPlaybook.content ?? "");
  const [newRulePattern, setNewRulePattern] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  async function saveDefaults(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/v1/admin/ai/defaults", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          defaults: {
            guardrail_promessa_semantica: defaults.guardrail_promessa_semantica,
            guardrail_jailbreak: defaults.guardrail_jailbreak,
            guardrail_afirmacao_clinica: defaults.guardrail_afirmacao_clinica,
            guardrail_restricao_comercial: defaults.guardrail_restricao_comercial,
            default_guardrails: defaults.default_guardrails,
            default_agent_system_prompt: defaults.default_agent_system_prompt?.trim() || null,
            default_temperature: defaults.default_temperature,
            default_max_tokens: defaults.default_max_tokens,
            default_sentiment_threshold: defaults.default_sentiment_threshold,
            jev_enabled: defaults.jev_enabled,
            jev_origin: defaults.jev_origin,
            jev_model: defaults.jev_model?.trim() || null,
            embedding_family: defaults.embedding_family,
            stt_provider: defaults.stt_provider,
            stt_model: defaults.stt_model?.trim() || null,
          },
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { defaults?: PlatformAiDefaultsRow };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data?.defaults) {
        setFeedback({ kind: "error", text: json.error?.message ?? t("Erro ao salvar padrões globais.") });
        return;
      }
      setDefaults(json.data.defaults);
      setFeedback({ kind: "ok", text: t("Padrões globais salvos e aplicados ao vivo.") });
    } catch {
      setFeedback({ kind: "error", text: t("Erro de rede ao salvar padrões globais.") });
    } finally {
      setSaving(false);
    }
  }

  async function publishPlaybook() {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/v1/admin/ai/defaults", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playbook_content: playbookContent }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { playbook?: PlatformPlaybookState };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data?.playbook) {
        setFeedback({ kind: "error", text: json.error?.message ?? t("Erro ao publicar playbook global.") });
        return;
      }
      setPlaybook(json.data.playbook);
      setPlaybookContent(json.data.playbook.content ?? "");
      setFeedback({ kind: "ok", text: t("Playbook global publicado ao vivo.") });
    } catch {
      setFeedback({ kind: "error", text: t("Erro de rede ao publicar playbook global.") });
    } finally {
      setSaving(false);
    }
  }

  async function revertPlaybook(versionId: string) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/v1/admin/ai/defaults", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revert_playbook_version_id: versionId }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { playbook?: PlatformPlaybookState };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data?.playbook) {
        setFeedback({ kind: "error", text: json.error?.message ?? t("Erro ao reverter playbook.") });
        return;
      }
      setPlaybook(json.data.playbook);
      setPlaybookContent(json.data.playbook.content ?? "");
      setFeedback({ kind: "ok", text: t("Versão do playbook restaurada.") });
    } catch {
      setFeedback({ kind: "error", text: t("Erro de rede ao reverter playbook.") });
    } finally {
      setSaving(false);
    }
  }

  function addDeclarativeRule() {
    const text = newRulePattern.trim();
    if (!text) return;
    try {
      new RegExp(text, "i");
    } catch {
      setFeedback({
        kind: "error",
        text: t("Expressão regular inválida para regra de bloqueio."),
      });
      return;
    }
    const duplicate = defaults.default_guardrails.some(
      (r) => r.kind === "regex_output_block" && r.pattern === text,
    );
    if (duplicate) {
      setFeedback({
        kind: "error",
        text: t("Esta expressão regular já está na lista global."),
      });
      return;
    }
    const item: GuardrailItem = {
      kind: "regex_output_block",
      pattern: text,
      flags: "i",
      reason: text,
    };
    setDefaults((prev) => ({
      ...prev,
      default_guardrails: [...prev.default_guardrails, item],
    }));
    setFeedback(null);
    setNewRulePattern("");
  }

  function removeRule(idx: number) {
    setDefaults((prev) => ({
      ...prev,
      default_guardrails: prev.default_guardrails.filter((_, i) => i !== idx),
    }));
  }

  return (
    <div className="space-y-6">
      <form onSubmit={saveDefaults} className="space-y-6">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck size={18} aria-hidden />
              {t("Guardrails semânticos ao vivo")}
            </CardTitle>
            <CardDescription>
              {t(
                "Controlam imediatamente os turnos em execução quando a organização não definiu substituição específica.",
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            {GUARDRAIL_LAYER_FIELDS.map((field) => (
              <div key={field} className="space-y-1.5">
                <Label htmlFor={`grd-${field}`}>{labelDaCamada(field, t)}</Label>
                <select
                  id={`grd-${field}`}
                  value={toTri(defaults[field])}
                  onChange={(e) =>
                    setDefaults((prev) => ({
                      ...prev,
                      [field]: fromTri(e.target.value as TriState),
                    }))
                  }
                  className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs lg:min-h-9 lg:py-1"
                >
                  <option value="inherit">{t("Usar padrão da instalação")}</option>
                  <option value="on">{t("Ligado globalmente")}</option>
                  <option value="off">{t("Desligado globalmente")}</option>
                </select>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">{t("Parâmetros padrão, Jev, Embeddings e STT")}</CardTitle>
            <CardDescription>
              {t("Padrões aplicados ao vivo pelo runtime quando o agente ou empresa não sobrescreve.")}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="def-temp">{t("Temperatura padrão (0–2)")}</Label>
                <Input
                  id="def-temp"
                  className="min-h-11 lg:min-h-9"
                  type="number"
                  step="0.05"
                  min={0}
                  max={2}
                  value={defaults.default_temperature ?? ""}
                  onChange={(e) =>
                    setDefaults((prev) => ({
                      ...prev,
                      default_temperature: parseFiniteOrNull(e.target.value),
                    }))
                  }
                  placeholder={t("Ex.: 0.4")}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="def-maxtok">{t("Max tokens de resposta (64–4096)")}</Label>
                <Input
                  id="def-maxtok"
                  className="min-h-11 lg:min-h-9"
                  type="number"
                  min={64}
                  max={4096}
                  value={defaults.default_max_tokens ?? ""}
                  onChange={(e) =>
                    setDefaults((prev) => ({
                      ...prev,
                      default_max_tokens: parseFiniteOrNull(e.target.value),
                    }))
                  }
                  placeholder="1024"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="def-sent">{t("Limiar de sentimento (0–1)")}</Label>
                <Input
                  id="def-sent"
                  className="min-h-11 lg:min-h-9"
                  type="number"
                  step="0.05"
                  min={0}
                  max={1}
                  value={defaults.default_sentiment_threshold ?? ""}
                  onChange={(e) =>
                    setDefaults((prev) => ({
                      ...prev,
                      default_sentiment_threshold: parseFiniteOrNull(e.target.value),
                    }))
                  }
                  placeholder={t("Ex.: 0.7")}
                />
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label htmlFor="def-jev">{t("Jev / Classificação rápida global")}</Label>
                <select
                  id="def-jev"
                  value={defaults.jev_enabled ? defaults.jev_origin : "off"}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "off") {
                      setDefaults((prev) => ({ ...prev, jev_enabled: false }));
                    } else {
                      setDefaults((prev) => ({
                        ...prev,
                        jev_enabled: true,
                        jev_origin: val as "typesafe" | "openrouter",
                      }));
                    }
                  }}
                  className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs lg:min-h-9 lg:py-1"
                >
                  <option value="off">{t("Desligado")}</option>
                  <option value="typesafe">{t("Ativo — TypeSafe")}</option>
                  <option value="openrouter">{t("Ativo — OpenRouter")}</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="def-emb">{t("Família de embeddings")}</Label>
                <select
                  id="def-emb"
                  value={defaults.embedding_family ?? ""}
                  onChange={(e) =>
                    setDefaults((prev) => ({
                      ...prev,
                      embedding_family: (e.target.value || null) as "openai" | "google" | null,
                    }))
                  }
                  className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs lg:min-h-9 lg:py-1"
                >
                  <option value="">{t("Automático")}</option>
                  <option value="openai">OpenAI (text-embedding-3-small)</option>
                  <option value="google">Google (gemini-embedding-001)</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="def-stt">{t("Provedor de transcrição (STT)")}</Label>
                <select
                  id="def-stt"
                  value={defaults.stt_provider ?? ""}
                  onChange={(e) =>
                    setDefaults((prev) => ({
                      ...prev,
                      stt_provider: (e.target.value || null) as
                        | "auto"
                        | "openai"
                        | "elevenlabs"
                        | null,
                    }))
                  }
                  className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs lg:min-h-9 lg:py-1"
                >
                  <option value="">{t("Automático (escada padrão)")}</option>
                  <option value="openai">OpenAI Whisper</option>
                  <option value="elevenlabs">ElevenLabs Scribe</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="def-sysprompt">{t("System prompt inicial de novos agentes")}</Label>
              <Textarea
                id="def-sysprompt"
                rows={3}
                value={defaults.default_agent_system_prompt ?? ""}
                onChange={(e) =>
                  setDefaults((prev) => ({ ...prev, default_agent_system_prompt: e.target.value }))
                }
                placeholder={t(
                  "Instrução base sugerida ao criar agentes ou fallback quando não houver agente publicado...",
                )}
              />
            </div>

            <div className="space-y-2">
              <Label>{t("Promessas proibidas globais (guardrails declarativos)")}</Label>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  className="min-h-11 lg:min-h-9"
                  value={newRulePattern}
                  onChange={(e) => setNewRulePattern(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addDeclarativeRule();
                    }
                  }}
                  placeholder={t("Ex.: desconto vitalício ou entrega garantida em 2h")}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 shrink-0 lg:min-h-9"
                  onClick={addDeclarativeRule}
                >
                  <Plus size={14} className="mr-1.5" />
                  {t("Adicionar")}
                </Button>
              </div>
              {defaults.default_guardrails.length > 0 ? (
                <ul className="space-y-1.5 pt-1">
                  {defaults.default_guardrails.map((rule, idx) => (
                    <li
                      key={`${rule.kind}-${idx}`}
                      className="flex items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs"
                    >
                      <span className="min-w-0 flex-1 break-all">
                        <Badge variant="outline" className="mr-2">
                          {rule.kind}
                        </Badge>
                        {rule.kind === "regex_output_block" || rule.kind === "regex_input_block"
                          ? rule.pattern
                          : JSON.stringify(rule)}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 min-w-11 shrink-0 lg:min-h-9 lg:min-w-9"
                        aria-label={t("Remover regra")}
                        onClick={() => removeRule(idx)}
                      >
                        <Trash size={14} aria-hidden />
                      </Button>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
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
              ) : (
                <span />
              )}
              <Button type="submit" className="min-h-11 lg:min-h-9" disabled={saving}>
                {saving ? t("Salvando…") : t("Salvar padrões ao vivo")}
              </Button>
            </div>
          </CardContent>
        </Card>
      </form>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t("Playbook Global (`platform`)")}</CardTitle>
          <CardDescription>
            {t(
              "Camada imutável de diretrizes da plataforma composta no topo do prompt de todos os agentes. Máximo de 200 linhas.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Textarea
            rows={8}
            value={playbookContent}
            onChange={(e) => setPlaybookContent(e.target.value)}
            placeholder={t(
              "## Identidade\nVocê é um assistente de atendimento profissional e objetivo.",
            )}
          />
          <div className="flex justify-end">
            <Button
              type="button"
              className="min-h-11 lg:min-h-9"
              disabled={saving || !playbookContent.trim()}
              onClick={publishPlaybook}
            >
              {t("Publicar nova versão do playbook")}
            </Button>
          </div>

          {playbook.history.length > 0 ? (
            <div className="space-y-2 border-t pt-4">
              <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <ClockCounterClockwise size={14} />
                {t("Histórico de versões")} ({playbook.history.length})
              </p>
              <div className="space-y-2">
                {playbook.history.map((ver) => {
                  const current = ver.id === playbook.versionId;
                  return (
                    <div
                      key={ver.id}
                      className="flex flex-col gap-2 rounded-md border px-3 py-2 text-xs sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono">{ver.id.slice(0, 8)}</span>
                          {current ? <Badge>{t("Em vigor")}</Badge> : null}
                        </div>
                        <p className="break-words text-muted-foreground">{ver.content_preview}</p>
                      </div>
                      {!current ? (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="min-h-11 shrink-0 lg:min-h-9"
                          disabled={saving}
                          onClick={() => revertPlaybook(ver.id)}
                        >
                          {t("Restaurar")}
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}
