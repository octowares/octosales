"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Sparkle, Brain, ShieldCheck } from "@/lib/ui/icons";
import { cn } from "@/lib/utils";
import { useT } from "@/hooks/i18n/useT";

const TABS = [
  {
    href: "/admin/ai/credentials",
    label: "Chaves de IA",
    description: "Credenciais criptografadas e validação",
    icon: Sparkle,
  },
  {
    href: "/admin/ai/models",
    label: "Modelos e Planos",
    description: "Roteamento global e por plano",
    icon: Brain,
  },
  {
    href: "/admin/ai/defaults",
    label: "Padrões e Guardrails",
    description: "Guardrails ao vivo, prompts e playbook",
    icon: ShieldCheck,
  },
] as const;

export function AdminAiTabs() {
  const pathname = usePathname();
  const t = useT();
  const activeTab =
    TABS.find((tab) => pathname === tab.href || pathname.startsWith(tab.href + "/")) ?? TABS[0];

  return (
    <div className="space-y-2 border-b pb-3">
      <nav className="flex flex-wrap gap-2" aria-label={t("Seções de IA Global")}>
        {TABS.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(tab.href + "/");
          const Icon = tab.icon;
          return (
            <Link
              key={tab.href}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center gap-2 rounded-md border px-3 py-2 text-sm transition-colors lg:min-h-9",
                active
                  ? "border-primary/40 bg-primary/10 font-medium text-foreground"
                  : "border-transparent bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              <Icon size={16} weight={active ? "fill" : "regular"} aria-hidden />
              <span>{t(tab.label)}</span>
            </Link>
          );
        })}
      </nav>
      <p className="text-xs text-muted-foreground">{t(activeTab.description)}</p>
    </div>
  );
}
