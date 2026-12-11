import { describe, expect, it } from "vitest";
import {
  clampWatchlistInterval,
  conversationPreview,
  formatInterval,
  humanBytes,
  normalizeWatchHandle,
  parseWatchState,
  weekdaysSummary,
  type Conversation,
} from "./types";
import { countryFlag, countryLabel, filterCountries, ROTATION_COUNTRIES } from "./lib/countryFlag";
import { normalizeNextctlVersion } from "./lib/version";
import { applyLanguage } from "./shared/lib/i18n";

const conversation = (messages: Conversation["messages"]): Conversation => ({
  id: "c", title: "Test", agent: "claude", messages, createdAt: 0, updatedAt: 0,
});

describe("Swift-compatible model helpers", () => {
  it("normalizes nextctl version output for the footer", () => {
    expect(normalizeNextctlVersion("nextctl 1.2.0\n")).toBe("1.2.0");
    expect(normalizeNextctlVersion("nbc 1.0.1\n")).toBe("1.0.1");
    expect(normalizeNextctlVersion("1.2.0")).toBe("1.2.0");
  });
  it("prefers the last non-system command chip in conversation previews", () => {
    expect(conversationPreview(conversation([
      { id: "1", role: "user", text: "full internal prompt", status: "done", createdAt: 0,
        commandChip: { kind: "skill", title: "Cian listings" } },
      { id: "2", role: "system", text: "ignored", status: "done", createdAt: 1 },
    ]))).toBe("▸ Cian listings");
  });

  it("matches weekday summaries and ISO country formatting", () => {
    expect(weekdaysSummary([2, 3, 4, 5, 6])).toBe("Mon–Fri");
    expect(weekdaysSummary([1, 7])).toBe("Weekends");
    expect(countryFlag("es", true)).toBe("🇪🇸");
    // Windows renders flag emoji as letters; the badge then shows only the code.
    expect(countryFlag("es", false)).toBe("");
    expect(countryLabel("es", "Madrid")).toBe(`${countryFlag("es") ? "🇪🇸 " : ""}ES Madrid`);
    expect(ROTATION_COUNTRIES).toHaveLength(249);
    expect(new Set(ROTATION_COUNTRIES.map((country) => country.code)).size).toBe(249);
    expect(filterCountries("cote").map((country) => country.code)).toContain("CI");
    expect(filterCountries("united").map((country) => country.code)).toEqual(expect.arrayContaining(["GB", "US"]));
    expect(filterCountries("jp").map((country) => country.code)).toEqual(["JP"]);
    // An exact ISO code comes first, so "ge" picks Georgia, not Germany.
    expect(filterCountries("ge")[0].code).toBe("GE");
    expect(filterCountries("pl")[0].code).toBe("PL");
    expect(ROTATION_COUNTRIES.map((c) => c.name)).toEqual(
      [...ROTATION_COUNTRIES.map((c) => c.name)].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })),
    );
  });

  it("labels binary byte units accurately", () => {
    expect(humanBytes(1_000)).toBe("1000 B");
    expect(humanBytes(1_024)).toBe("1 KiB");
    expect(humanBytes(1.5 * 1024 * 1024)).toBe("1.5 MiB");
    expect(humanBytes(1024 * 1024 * 1024)).toBe("1 GiB");
  });

  it("localizes schedule intervals and weekdays in Russian", async () => {
    await applyLanguage("ru");
    try {
      expect(formatInterval(5)).toMatch(/^5\s+мин\.?$/);
      expect(formatInterval(90)).toMatch(/^1\s+ч\.? 30\s+мин\.?$/);
      expect(formatInterval(4320, true)).toMatch(/^3\s*д(?:н)?\.?$/);
      expect(weekdaysSummary([2, 4])).toBe("пн ср");
      expect(weekdaysSummary([2, 3, 4, 5, 6])).toBe("Будни");
      expect(weekdaysSummary([1, 7])).toBe("Выходные");
    } finally {
      await applyLanguage("en");
    }
  });
});

describe("watched profile handles", () => {
  it("accepts what a user actually pastes and rejects the rest", () => {
    expect(normalizeWatchHandle(" @Nextbrowser ")).toBe("Nextbrowser");
    expect(normalizeWatchHandle("https://x.com/nextbrowser")).toBe("nextbrowser");
    expect(normalizeWatchHandle("https://x.com/@nextbrowser/")).toBe("nextbrowser");
    expect(normalizeWatchHandle("x.com/nextbrowser?lang=en")).toBe("nextbrowser");
    expect(normalizeWatchHandle("sixteen_char_handle_x")).toBe("");
    expect(normalizeWatchHandle("has spaces")).toBe("");
    expect(normalizeWatchHandle("")).toBe("");
  });

  it("reads subreddit names the way a skill that watches them asks", () => {
    const subreddit = { maxLength: 21 };
    expect(normalizeWatchHandle("r/golang", subreddit)).toBe("golang");
    expect(normalizeWatchHandle("/r/learnprogramming/", subreddit)).toBe("learnprogramming");
    expect(normalizeWatchHandle("https://www.reddit.com/r/learnprogramming/?sort=new", subreddit)).toBe("learnprogramming");
    expect(normalizeWatchHandle("https://old.reddit.com/r/ExperiencedDevs", subreddit)).toBe("ExperiencedDevs");
    // The X limit still holds where no other limit was declared.
    expect(normalizeWatchHandle("learnprogramming")).toBe("");
    expect(normalizeWatchHandle("twenty_two_characters_x", subreddit)).toBe("");
  });

  it("keeps the periods Instagram and TikTok handles carry, and reads a Facebook group link", () => {
    const social = { maxLength: 30 };
    expect(normalizeWatchHandle("@acme.shop", social)).toBe("acme.shop");
    expect(normalizeWatchHandle("https://www.instagram.com/acme.shop/", social)).toBe("acme.shop");
    expect(normalizeWatchHandle("https://www.tiktok.com/@acme.shop?lang=en", social)).toBe("acme.shop");
    expect(normalizeWatchHandle("https://www.facebook.com/groups/1234567890123456/", social)).toBe("1234567890123456");
    expect(normalizeWatchHandle("acme.shop.", social)).toBe("acme.shop");
    expect(normalizeWatchHandle("acme..shop", social)).toBe("");
    expect(normalizeWatchHandle(".acme", social)).toBe("");
  });

  it("reads LinkedIn profile and company links", () => {
    const linkedin = { maxLength: 64 };
    expect(normalizeWatchHandle("https://www.linkedin.com/in/jane-doe-123/", linkedin)).toBe("jane-doe-123");
    expect(normalizeWatchHandle("linkedin.com/company/acme-labs/posts/", linkedin)).toBe("acme-labs");
    expect(normalizeWatchHandle("jane-doe", linkedin)).toBe("jane-doe");
    expect(normalizeWatchHandle("-jane", linkedin)).toBe("");
  });
});

describe("watchlist intervals", () => {
  it("snaps any stored value onto the offered choices", () => {
    expect(clampWatchlistInterval(1)).toBe(1);
    expect(clampWatchlistInterval(2)).toBe(2);
    expect(clampWatchlistInterval(15)).toBe(20);
    expect(clampWatchlistInterval(0)).toBe(1);
    expect(clampWatchlistInterval(999)).toBe(20);
    expect(clampWatchlistInterval(Number.NaN)).toBe(2);
  });
});

describe("agent watch state file", () => {
  it("reads the reports an agent recorded and keeps the panel usable", () => {
    const { reports } = parseWatchState(JSON.stringify({
      version: 1,
      handles: [
        { handle: "@Nextbrowser", following: true, notifications: true, last_post_id: "1899", last_checked_at: "2026-08-25T09:40:00Z", replies_sent: 3, last_reply_url: "https://x.com/me/status/1900" },
        { handle: "not a handle", notifications: true },
      ],
    }));
    expect(Object.keys(reports)).toEqual(["nextbrowser"]);
    expect(reports.nextbrowser).toMatchObject({
      handle: "Nextbrowser",
      following: true,
      notifications: true,
      lastPostId: "1899",
      repliesSent: 3,
      lastReplyUrl: "https://x.com/me/status/1900",
    });
    expect(reports.nextbrowser.lastCheckedAt).toBe(Date.parse("2026-08-25T09:40:00Z"));
  });

  it("survives a missing, malformed, or differently shaped file", () => {
    expect(parseWatchState(null).reports).toEqual({});
    expect(parseWatchState("{ half written").reports).toEqual({});
    expect(parseWatchState(JSON.stringify({ handles: { nextbrowser: { notifications: false } } })).reports)
      .toMatchObject({ nextbrowser: { handle: "nextbrowser", notifications: false } });
    expect(parseWatchState(JSON.stringify({ handles: [{ handle: "a", last_reply_url: "javascript:alert(1)" }] })).reports.a.lastReplyUrl)
      .toBeUndefined();
  });
});
