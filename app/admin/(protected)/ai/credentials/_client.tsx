"use client";

import { useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useT } from "@/hooks/i18n/useT";
import {
  PLATFORM_CREDENTIAL_PROVIDERS,
  rotuloDoProvedorDaPlataforma,
} from "@/lib/ai/plataforma/catalogo";
import type { PlatformCredentialRow } from "@/lib/ai/plataforma/credenciais";
import { ArrowsClockwise, Check, Key, Plus, Trash, XCircle } from "@/lib/ui/icons";

interface Props {
  initialCredentials: PlatformCredentialRow[];
}

export function AdminAiCredentialsClient({ initialCredentials }: Props) {
  const t = useT();
  const [credentials, setCredentials] = useState<PlatformCredentialRow[]>(initialCredentials);
  const [provider, setProvider] = useState<string>("vercel_ai_gateway");
  const [label, setLabel] = useState<string>("Gateway Principal");
  const [apiKey, setApiKey] = useState<string>("");
  const [baseUrl, setBaseUrl] = useState<string>("https://ai-gateway.vercel.sh/v1");
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const selectedMeta = PLATFORM_CREDENTIAL_PROVIDERS.find((p) => p.id === provider);

  function handleProviderChange(nextProvider: string) {
    setProvider(nextProvider);
    const meta = PLATFORM_CREDENTIAL_PROVIDERS.find((p) => p.id === nextProvider);
    if (meta?.defaultBaseUrl) {
      setBaseUrl(meta.defaultBaseUrl);
    } else {
      setBaseUrl("");
    }
    setLabel(`${meta?.rotulo ?? nextProvider}`);
    setFeedback(null);
  }

  async function refreshList() {
    const res = await fetch("/api/v1/admin/ai/credentials", { cache: "no-store" });
    const json = (await res.json()) as { ok?: boolean; data?: { credentials?: PlatformCredentialRow[] } };
    if (res.ok && json.ok && json.data?.credentials) {
      setCredentials(json.data.credentials);
    }
  }

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/v1/admin/ai/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider,
          label: label.trim(),
          api_key: apiKey.trim(),
          ...(baseUrl.trim() ? { base_url: baseUrl.trim() } : { base_url: null }),
        }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { credential?: PlatformCredentialRow };
        error?: { message?: string };
      };
      if (!res.ok || !json.ok || !json.data?.credential) {
        setFeedback({
          kind: "error",
          text: json.error?.message ?? "Não foi possível validar e salvar a chave.",
        });
        return;
      }
      setApiKey("");
      setFeedback({
        kind: "ok",
        text: `Chave validada e criptografada (${json.data.credential.models_available.length} modelos disponíveis).`,
      });
      await refreshList();
    } catch {
      setFeedback({ kind: "error", text: "Erro de comunicação ao salvar a credencial." });
    } finally {
      setSaving(false);
    }
  }

  async function handleRevalidate(id: string) {
    setBusyId(id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/admin/ai/credentials/${id}/revalidate`, { method: "POST" });
      const json = (await res.json()) as { ok?: boolean; error?: { message?: string } };
      if (!res.ok || !json.ok) {
        setFeedback({ kind: "error", text: json.error?.message ?? t("Revalidação falhou.") });
      } else {
        setFeedback({ kind: "ok", text: t("Chave revalidada junto ao provedor.") });
      }
      await refreshList();
    } catch {
      setFeedback({ kind: "error", text: t("Erro de rede ao revalidar a credencial.") });
    } finally {
      setBusyId(null);
    }
  }

  async function handleToggleActive(cred: PlatformCredentialRow) {
    setBusyId(cred.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/admin/ai/credentials/${cred.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ is_active: !cred.is_active }),
      });
      if (!res.ok) {
        setFeedback({ kind: "error", text: t("Falha ao alterar estado da credencial.") });
      }
      await refreshList();
    } catch {
      setFeedback({ kind: "error", text: t("Erro de rede ao atualizar a credencial.") });
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(cred: PlatformCredentialRow) {
    if (
      typeof window !== "undefined" &&
      !window.confirm(
        `${t("Remover credencial global? Todos os pontos vinculados voltarão para a próxima chave ativa ou padrão da instalação.")} (${cred.label})`,
      )
    ) {
      return;
    }
    setBusyId(cred.id);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/admin/ai/credentials/${cred.id}`, { method: "DELETE" });
      if (!res.ok) {
        setFeedback({ kind: "error", text: t("Não foi possível remover a credencial.") });
      } else {
        setFeedback({ kind: "ok", text: `${t("Credencial removida:")} ${cred.label}` });
      }
      await refreshList();
    } catch {
      setFeedback({ kind: "error", text: t("Erro de rede ao remover a credencial.") });
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-2 rounded-lg border bg-muted/30 p-3 text-xs sm:grid-cols-3">
        <div>
          <span className="font-medium text-foreground">{t("1. Chaves de IA")}</span>
          <p className="text-muted-foreground">{t("Cole e valide pelo menos uma chave global.")}</p>
        </div>
        <div>
          <span className="font-medium text-foreground">{t("2. Modelo padrão")}</span>
          <p className="text-muted-foreground">{t("Defina o modelo principal na aba Modelos e Planos.")}</p>
        </div>
        <div>
          <span className="font-medium text-foreground">{t("3. Guardrails ao vivo")}</span>
          <p className="text-muted-foreground">{t("Ajuste limites e diretrizes em Padrões e Guardrails.")}</p>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Plus size={18} aria-hidden />
            {t("Adicionar chave global de provedor")}
          </CardTitle>
          <CardDescription>
            {t(
              "Toda chave é testada ao vivo no provedor, criptografada com AES-256-GCM e disponibilizada para o roteamento global e por plano.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleCreate} className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="platform-cred-provider">{t("Provedor")}</Label>
              <select
                id="platform-cred-provider"
                value={provider}
                onChange={(e) => handleProviderChange(e.target.value)}
                className="flex min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring lg:min-h-9 lg:py-1"
              >
                {PLATFORM_CREDENTIAL_PROVIDERS.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.rotulo}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="platform-cred-label">{t("Identificação interna")}</Label>
              <Input
                id="platform-cred-label"
                className="min-h-11 lg:min-h-9"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder={t("Ex.: Gateway Produção")}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="platform-cred-key">{t("Chave de API (API key)")}</Label>
              <Input
                id="platform-cred-key"
                className="min-h-11 lg:min-h-9"
                type="password"
                autoComplete="new-password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={t("Cole a chave secreta do provedor")}
                required
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="platform-cred-baseurl">
                {t("Endpoint base")}{" "}
                {selectedMeta?.requiresBaseUrl ? t("(obrigatório)") : t("(opcional)")}
              </Label>
              <Input
                id="platform-cred-baseurl"
                className="min-h-11 lg:min-h-9"
                type="url"
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder={selectedMeta?.defaultBaseUrl ?? "https://..."}
                required={Boolean(selectedMeta?.requiresBaseUrl)}
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 sm:col-span-2">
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
                <span className="text-xs text-muted-foreground">
                  {t(
                    "Quando não houver chave ativa para o provedor, o sistema usa automaticamente a chave configurada na instalação.",
                  )}
                </span>
              )}
              <Button
                type="submit"
                className="min-h-11 lg:min-h-9"
                disabled={saving || !apiKey.trim()}
              >
                {saving ? t("Validando chave…") : t("Validar e salvar")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">
            {t("Chaves cadastradas")} ({credentials.length})
          </h2>
        </div>

        {credentials.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center gap-2 py-10 text-center">
              <Key size={28} className="text-muted-foreground" aria-hidden />
              <p className="text-sm font-medium">
                {t("Nenhuma chave global gravada no banco ainda")}
              </p>
              <p className="max-w-md text-xs text-muted-foreground">
                {t(
                  "Cadastre sua chave do Vercel AI Gateway ou provedor direto acima. Enquanto estiver vazio, o sistema usa as chaves configuradas na instalação.",
                )}
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3">
            {credentials.map((cred) => {
              const validada = Boolean(cred.validated_at) && !cred.validation_error;
              const isBusy = busyId === cred.id;
              return (
                <Card key={cred.id} className={!cred.is_active ? "opacity-70" : undefined}>
                  <CardContent className="flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-words font-medium">{cred.label}</span>
                        <Badge variant="outline">{rotuloDoProvedorDaPlataforma(cred.provider)}</Badge>
                        <code className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                          ••••{cred.api_key_last4}
                        </code>
                        {cred.is_active ? (
                          validada ? (
                            <Badge className="bg-emerald-600/15 text-emerald-700 hover:bg-emerald-600/20 dark:text-emerald-300">
                              {t("Validada")}
                            </Badge>
                          ) : (
                            <Badge variant="destructive">
                              {t("Erro:")} {cred.validation_error ?? t("Não validada")}
                            </Badge>
                          )
                        ) : (
                          <Badge variant="secondary">{t("Desativada")}</Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                        <span>
                          {cred.models_available.length} {t("modelos disponíveis")}
                        </span>
                        {cred.base_url ? (
                          <span className="break-all">
                            {t("Endpoint:")} {cred.base_url}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 lg:shrink-0 lg:flex-nowrap">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11 lg:min-h-9"
                        disabled={isBusy}
                        onClick={() => handleRevalidate(cred.id)}
                      >
                        <ArrowsClockwise size={14} className="mr-1.5" aria-hidden />
                        {t("Revalidar")}
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="min-h-11 lg:min-h-9"
                        disabled={isBusy}
                        onClick={() => handleToggleActive(cred)}
                      >
                        {cred.is_active ? t("Desativar") : t("Ativar")}
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="min-h-11 min-w-11 text-destructive hover:text-destructive lg:min-h-9 lg:min-w-9"
                        disabled={isBusy}
                        onClick={() => handleDelete(cred)}
                      >
                        <Trash size={14} className="mr-1.5 lg:mr-0" aria-hidden />
                        <span className="lg:sr-only">{t("Excluir")}</span>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
