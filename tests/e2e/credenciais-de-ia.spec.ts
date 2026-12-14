/**
 * Jornada: chaves de IA são exclusivas do operador (/admin/ai/credentials) e a
 * superfície antiga de BYOK do tenant (/app/ai/credentials) deixa de existir.
 */
import { test, expect } from "./helpers/test";

import { lerCreds, loginComoAdmin, loginComoDono } from "./helpers/login-admin";

let creds = lerCreds();

test.describe("Chaves globais de IA (apenas operador)", () => {
  test.setTimeout(60_000);

  test("[P0] tenant admin não encontra /app/ai/credentials e /admin/ai/credentials traduz chave inválida", async ({
    page,
  }) => {
    creds = await loginComoAdmin(page, creds);
    const res = await page.goto("/app/ai/credentials");
    expect(res === null || res.status() === 404 || !page.url().endsWith("/app/ai/credentials")).toBe(
      true,
    );

    creds = await loginComoDono(page, creds);
    await page.goto("/admin/ai/credentials");
    await expect(
      page.getByRole("heading", { name: "Provedores, modelos por plano e guardrails ao vivo" }),
    ).toBeVisible();

    const rotulo = `E2E ${Date.now()}`;
    await page.locator("#platform-cred-provider").selectOption("anthropic");
    await page.locator("#platform-cred-label").fill(rotulo);
    await page.locator("#platform-cred-key").fill("sk-ant-credencial-invalida-e2e");
    await page.getByRole("button", { name: /validar e salvar/i }).click();

    await expect(
      page.getByText(/recusou|inválida|não foi possível/i).first(),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(/^auth_failed_401$|^network_error$/)).toHaveCount(0);

    await page.screenshot({ path: "evidence/credenciais-de-ia.png", fullPage: true });

    const card = page.locator("div", { hasText: rotulo }).filter({ has: page.getByRole("button", { name: /excluir/i }) }).first();
    if (await card.isVisible().catch(() => false)) {
      page.once("dialog", (dialog) => dialog.accept());
      await card.getByRole("button", { name: /excluir/i }).click();
    }
  });
});
