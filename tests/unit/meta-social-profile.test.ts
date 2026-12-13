import { describe, expect, it, vi } from "vitest";
import {
  ehNomePlaceholderSocial,
  fetchUserProfileName,
  resolveAndUpgradeContactProfile,
} from "@/lib/channels/social/direct/profile";

describe("Meta Social Profile Lookup", () => {
  it("detects placeholder names accurately without rejecting real names", () => {
    expect(ehNomePlaceholderSocial(null)).toBe(true);
    expect(ehNomePlaceholderSocial("Instagram User")).toBe(true);
    expect(ehNomePlaceholderSocial("17841400001234")).toBe(true);
    expect(ehNomePlaceholderSocial("Maria Silva")).toBe(false);
    expect(ehNomePlaceholderSocial("@loja_oficial")).toBe(false);
  });

  it("fetches Instagram name/username/profile_pic cleanly", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          name: "Ana Costa",
          username: "anacosta",
          profile_pic: "https://scontent.xx.fbcdn.net/ana.jpg",
        }),
        { status: 200 },
      ),
    );

    const profile = await fetchUserProfileName({
      userId: "ig-user-1",
      platform: "instagram",
      accessToken: "tok-1",
      graphVersion: "v23.0",
      fetchFn: fetchMock,
    });

    expect(profile).toEqual({
      displayName: "Ana Costa",
      username: "anacosta",
      avatarUrl: "https://scontent.xx.fbcdn.net/ana.jpg",
    });
  });

  it("never throws on Graph API errors and upgrades placeholder contacts without clobbering human names", async () => {
    const errProfile = await fetchUserProfileName({
      userId: "psid-1",
      platform: "facebook",
      accessToken: "tok",
      fetchFn: vi.fn(async () => new Response("error", { status: 403 })),
    });
    expect(errProfile).toEqual({ displayName: null, username: null, avatarUrl: null });

    const updatedPayloads: Record<string, unknown>[] = [];
    const makeFakeAdmin = (contactRow: {
      name: string | null;
      display_name: string | null;
      avatar_url: string | null;
    }) => ({
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: async () => ({ data: contactRow, error: null }),
            }),
          }),
        }),
        update: (patch: Record<string, unknown>) => {
          updatedPayloads.push(patch);
          return {
            eq: () => ({
              eq: async () => ({ error: null }),
            }),
          };
        },
      }),
    });

    const resolved1 = await resolveAndUpgradeContactProfile({
      admin: makeFakeAdmin({
        name: "Instagram User",
        display_name: "Instagram User",
        avatar_url: null,
      }) as never,
      organizationId: "org-1",
      contactId: "c-1",
      participantId: "ig-1",
      platform: "instagram",
      accessToken: "tok-1",
      fetchFn: vi.fn(async () =>
        new Response(
          JSON.stringify({ username: "carla.m", profile_pic: "https://cdn.example.com/a.jpg" }),
          { status: 200 },
        ),
      ),
    });

    expect(resolved1).toBe("@carla.m");
    expect(updatedPayloads[0]).toEqual({
      name: "@carla.m",
      display_name: "@carla.m",
      avatar_url: "https://cdn.example.com/a.jpg",
    });

    // Does NOT overwrite human-edited name even if display_name was placeholder
    updatedPayloads.length = 0;
    await resolveAndUpgradeContactProfile({
      admin: makeFakeAdmin({
        name: "Carla (VIP Cliente)",
        display_name: null,
        avatar_url: "https://existing.jpg",
      }) as never,
      organizationId: "org-1",
      contactId: "c-2",
      participantId: "ig-1",
      platform: "instagram",
      accessToken: "tok-1",
      fetchFn: vi.fn(async () =>
        new Response(JSON.stringify({ name: "Carla M." }), { status: 200 }),
      ),
    });

    expect(updatedPayloads[0]).toEqual({
      display_name: "Carla M.",
    });
  });
});
