import type { ReactNode } from "react";
import { notFound } from "next/navigation";

import { loadAuthUser } from "@/lib/auth/server";
import { normalizarIdioma } from "@/lib/i18n/idiomas";
import { traduzir } from "@/lib/i18n/dicionario";
import { AdminAiTabs } from "./_components/AdminAiTabs";

export const dynamic = "force-dynamic";

export default async function AdminAiLayout({ children }: { children: ReactNode }) {
  const usuario = await loadAuthUser();
  if (!usuario?.is_platform_admin) notFound();
  const idioma = normalizarIdioma(usuario.locale);

  return (
    <div className="mx-auto max-w-6xl space-y-6 px-4 py-6 sm:px-6">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
          {traduzir("IA Global da Plataforma", idioma)}
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          {traduzir("Provedores, modelos por plano e guardrails ao vivo", idioma)}
        </h1>
        <p className="text-sm text-muted-foreground">
          {traduzir(
            "Gerenciado exclusivamente pelo operador. Nenhuma organização cadastra chaves ou escolhe infraestrutura de modelo por conta própria.",
            idioma,
          )}
        </p>
      </header>

      <AdminAiTabs />

      <div>{children}</div>
    </div>
  );
}
