// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RedesSociaisClient } from "@/components/connections/RedesSociaisClient";

const { mockApiGet, mockApiPost, mockApiPatch, mockApiDelete } = vi.hoisted(() => ({
  mockApiGet: vi.fn(),
  mockApiPost: vi.fn(),
  mockApiPatch: vi.fn(async () => ({})),
  mockApiDelete: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: mockApiGet,
    post: mockApiPost,
    patch: mockApiPatch,
    delete: mockApiDelete,
  },
}));

vi.mock("@/hooks/i18n/useT", () => ({
  useT: () => (text: string) => text,
}));

vi.mock("@/components/connections/ChannelAiAccess", () => ({
  ChannelAiAccess: ({ channelId }: { channelId: string }) => (
    <div data-testid={`ai-access-${channelId}`} />
  ),
}));

vi.mock("@/components/connections/FunilDeEntradaDoNumero", () => ({
  FunilDeEntradaDoNumero: ({ channelId }: { channelId: string }) => (
    <div data-testid={`funil-${channelId}`} />
  ),
}));

vi.mock("@/components/connections/RenomearConexao", () => ({
  RenomearConexao: ({ channelId }: { channelId: string }) => (
    <button type="button" data-testid={`rename-${channelId}`}>
      Renomear
    </button>
  ),
}));

function renderUi() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <RedesSociaisClient />
    </QueryClientProvider>,
  );
}

describe("RedesSociaisClient direct Meta connection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApiGet.mockImplementation(async (url: string) => {
      if (url === "/api/v1/channels/social/direct") {
        return {
          data: {
            configurada: true,
            faltando: [],
            redirect_uri: "https://crm.example.com/integrations/callback",
            channels: [
              {
                id: "sess-ig-1",
                platform: "instagram",
                accountId: "ig-1",
                displayName: "@loja.oficial",
                username: "loja.oficial",
                pageId: "page-1",
                pageName: "Loja Oficial",
                status: "WORKING",
                disabled: false,
                webhookSubscribed: true,
                createdAt: "2026-12-13T10:00:00Z",
                lastConnectedAt: "2026-12-13T10:00:00Z",
                lastError: null,
              },
            ],
          },
        };
      }
      return {
        data: {
          label: "Parceiro",
          configured: false,
          networks: [{ id: "instagram", label: "Instagram", inbox: true }],
          accounts: [],
          orphaned_channels: [],
        },
      };
    });
  });

  it("renders direct 1-click connect CTA and connected Instagram card", async () => {
    renderUi();

    await waitFor(() => {
      expect(screen.getByText("@loja.oficial")).toBeTruthy();
    });
    expect(screen.getByText("Conectada")).toBeTruthy();
    expect(screen.getByText("Webhook ativo")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Conectar Instagram e Messenger" }),
    ).toBeTruthy();
  });

  it("calls POST /api/v1/channels/social/direct and navigates to authUrl on click", async () => {
    const assignMock = vi.fn();
    Object.defineProperty(window, "location", {
      writable: true,
      value: { assign: assignMock },
    });
    mockApiPost.mockResolvedValueOnce({
      data: { authUrl: "https://www.facebook.com/v23.0/dialog/oauth?client_id=123" },
    });

    renderUi();
    const btn = await screen.findByRole("button", {
      name: "Conectar Instagram e Messenger",
    });
    fireEvent.click(btn);

    await waitFor(() => {
      expect(mockApiPost).toHaveBeenCalledWith("/api/v1/channels/social/direct", {});
      expect(assignMock).toHaveBeenCalledWith(
        "https://www.facebook.com/v23.0/dialog/oauth?client_id=123",
      );
    });
  });

  it("shows Pausado and Retomar when disabled is true even if status is WORKING", async () => {
    mockApiGet.mockImplementation(async (url: string) => {
      if (url === "/api/v1/channels/social/direct") {
        return {
          data: {
            configurada: true,
            faltando: [],
            redirect_uri: "https://crm.example.com/integrations/callback",
            channels: [
              {
                id: "sess-ig-1",
                platform: "instagram",
                accountId: "ig-1",
                displayName: "@loja.oficial",
                username: "loja.oficial",
                pageId: "page-1",
                pageName: "Loja Oficial",
                status: "WORKING",
                disabled: true,
                webhookSubscribed: true,
                createdAt: "2026-12-13T10:00:00Z",
                lastConnectedAt: "2026-12-13T10:00:00Z",
                lastError: null,
              },
            ],
          },
        };
      }
      return {
        data: {
          label: "Parceiro",
          configured: false,
          networks: [{ id: "instagram", label: "Instagram", inbox: true }],
          accounts: [],
          orphaned_channels: [],
        },
      };
    });

    renderUi();

    await waitFor(() => {
      expect(screen.getByText("Pausado")).toBeTruthy();
    });
    const resumeBtn = screen.getByRole("button", { name: "Retomar" });
    fireEvent.click(resumeBtn);

    await waitFor(() => {
      expect(mockApiPatch).toHaveBeenCalledWith("/api/v1/channel-sessions/sess-ig-1/disabled", {
        disabled: false,
      });
    });
  });

  it("shows Reativar webhook when webhookSubscribed is false and calls PATCH /api/v1/channels/social/direct", async () => {
    mockApiGet.mockImplementation(async (url: string) => {
      if (url === "/api/v1/channels/social/direct") {
        return {
          data: {
            configurada: true,
            faltando: [],
            redirect_uri: "https://crm.example.com/integrations/callback",
            channels: [
              {
                id: "sess-fb-1",
                platform: "facebook",
                accountId: "page-1",
                displayName: "Loja Oficial",
                username: null,
                pageId: "page-1",
                pageName: "Loja Oficial",
                status: "WORKING",
                disabled: false,
                webhookSubscribed: false,
                createdAt: "2026-12-13T10:00:00Z",
                lastConnectedAt: "2026-12-13T10:00:00Z",
                lastError: null,
              },
            ],
          },
        };
      }
      return {
        data: {
          label: "Parceiro",
          configured: false,
          networks: [{ id: "instagram", label: "Instagram", inbox: true }],
          accounts: [],
          orphaned_channels: [],
        },
      };
    });

    renderUi();

    const resubBtn = await screen.findByRole("button", { name: "Reativar webhook" });
    fireEvent.click(resubBtn);

    await waitFor(() => {
      expect(mockApiPatch).toHaveBeenCalledWith("/api/v1/channels/social/direct", {
        action: "resubscribe",
        sessionId: "sess-fb-1",
      });
    });
  });
});
