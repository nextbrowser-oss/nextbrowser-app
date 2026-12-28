import { describe, expect, it } from "vitest";
import type { ProxyTraffic } from "../types";
import {
  freeTrafficAllowanceBytes,
  trafficAllowanceBytes,
  trafficAllowanceFraction,
  trafficAllowanceRemainingBytes,
  trafficGateState,
  trafficGateStateLabel,
  trafficGateStateTone,
} from "./trafficGate";

const mebibyte = 1024 * 1024;

function proxy(overrides: Partial<ProxyTraffic>): ProxyTraffic {
  return {
    limited: true,
    used_bytes: 0,
    state: "ok",
    ...overrides,
  };
}

describe("free traffic allowance", () => {
  it("shows every free account the same 1 GiB", () => {
    expect(freeTrafficAllowanceBytes).toBe(1024 * mebibyte);
  });
});

describe("traffic gate state", () => {
  it("gates a new account until its provisioned limit runs out", () => {
    expect(trafficGateState(proxy({
      used_bytes: 12 * mebibyte,
      limit_bytes: 37 * mebibyte,
      remaining_bytes: 25 * mebibyte,
    }))).toBe("gated");
    expect(trafficGateState(proxy({
      used_bytes: 37 * mebibyte,
      limit_bytes: 37 * mebibyte,
      remaining_bytes: 0,
      state: "exhausted",
    }))).toBe("blocked");
  });

  it("derives the remaining bytes when the backend omits them", () => {
    expect(trafficGateState(proxy({ used_bytes: 70 * mebibyte, limit_bytes: 70 * mebibyte })))
      .toBe("blocked");
  });

  it("never gates accounts that already hold the full allowance", () => {
    expect(trafficGateState(proxy({
      used_bytes: 3 * 1024 * mebibyte,
      limit_bytes: 3 * 1024 * mebibyte,
      remaining_bytes: 0,
      state: "exhausted",
    }))).toBe("open");
    expect(trafficGateState(proxy({ used_bytes: 0, limit_bytes: freeTrafficAllowanceBytes })))
      .toBe("open");
    expect(trafficGateState(proxy({
      provider: "nodemaven", used_bytes: 1_000_000_000, limit_bytes: 1_000_000_000,
      remaining_bytes: 0, state: "exhausted",
    }))).toBe("open");
  });

  it("does not confuse a migrated small balance with the new-account review gate", () => {
    const migrated = proxy({
      provider: "nodemaven", legacy_migrated: true,
      limit_bytes: 1_010_742, remaining_bytes: 1_010_742,
    });
    expect(trafficGateState(migrated)).toBe("open");
    expect(trafficAllowanceBytes(migrated)).toBe(1_010_742);
    expect(trafficAllowanceRemainingBytes(migrated)).toBe(1_010_742);
    expect(trafficGateState(proxy({ ...migrated, used_bytes: 1_010_742, remaining_bytes: 0, state: "exhausted" }))).toBe("open");
  });

  it("reports unlimited and unknown allocations", () => {
    expect(trafficGateState(proxy({ limited: false, used_bytes: 5 * mebibyte }))).toBe("unlimited");
    expect(trafficGateState(proxy({ used_bytes: 5 * mebibyte }))).toBe("unknown");
    expect(trafficGateState(undefined)).toBe("unknown");
  });
});

describe("displayed allowance", () => {
  it("shows a new account its real starting limit, not the 1 GiB reward", () => {
    const fresh = proxy({ used_bytes: 0, limit_bytes: mebibyte, remaining_bytes: mebibyte });

    expect(trafficGateState(fresh)).toBe("gated");
    expect(trafficAllowanceBytes(fresh)).toBe(mebibyte);
    expect(trafficAllowanceRemainingBytes(fresh)).toBe(mebibyte);
    expect(trafficAllowanceFraction(fresh)).toBe(0);

    const halfway = proxy({ used_bytes: mebibyte / 2, limit_bytes: mebibyte, remaining_bytes: mebibyte / 2 });
    expect(trafficAllowanceFraction(halfway)).toBe(0.5);
  });

  it("shows the reward once the star raised the limit", () => {
    const starred = proxy({ used_bytes: mebibyte, limit_bytes: freeTrafficAllowanceBytes, remaining_bytes: freeTrafficAllowanceBytes - mebibyte });
    expect(trafficGateState(starred)).toBe("open");
    expect(trafficAllowanceBytes(starred)).toBe(freeTrafficAllowanceBytes);
  });

  it("shows a paused account full at its own limit", () => {
    const paused = proxy({
      used_bytes: 37 * mebibyte,
      limit_bytes: 37 * mebibyte,
      remaining_bytes: 0,
      percent_used: 100,
      state: "exhausted",
    });

    expect(trafficAllowanceBytes(paused)).toBe(37 * mebibyte);
    expect(trafficAllowanceRemainingBytes(paused)).toBe(0);
    expect(trafficAllowanceFraction(paused)).toBe(1);
    expect(trafficGateStateLabel(paused)).toBe("paused");
  });

  it("counts what is left of the account's own limit inside the gate", () => {
    const inside = proxy({
      used_bytes: 60 * mebibyte,
      limit_bytes: 141 * mebibyte,
      remaining_bytes: 81 * mebibyte,
    });
    expect(trafficAllowanceBytes(inside)).toBe(141 * mebibyte);
    expect(trafficAllowanceRemainingBytes(inside)).toBe(81 * mebibyte);

    const noRemaining = proxy({ used_bytes: 60 * mebibyte, limit_bytes: 141 * mebibyte });
    expect(trafficAllowanceRemainingBytes(noRemaining)).toBe(81 * mebibyte);
  });

  it("keeps the provider allocation for accounts outside the gate", () => {
    const open = proxy({
      used_bytes: 1536 * mebibyte,
      limit_bytes: 3 * 1024 * mebibyte,
      remaining_bytes: 1536 * mebibyte,
      percent_used: 50,
    });

    expect(trafficAllowanceBytes(open)).toBe(3 * 1024 * mebibyte);
    expect(trafficAllowanceRemainingBytes(open)).toBe(1536 * mebibyte);
    expect(trafficAllowanceFraction(open)).toBe(0.5);
    expect(trafficGateStateLabel(open)).toBe("ok");
  });

  it("has no allowance to show for unlimited accounts", () => {
    const unlimited = proxy({ limited: false, used_bytes: 5 * mebibyte });
    expect(trafficAllowanceBytes(unlimited)).toBeNull();
    expect(trafficAllowanceRemainingBytes(unlimited)).toBeNull();
    expect(trafficAllowanceFraction(unlimited)).toBe(0);
  });
});

describe("state tone", () => {
  it("never shows a paused or exhausted allowance as healthy", () => {
    const paused = proxy({ used_bytes: 134 * mebibyte, limit_bytes: 134 * mebibyte, remaining_bytes: 0, state: "exhausted" });
    expect(trafficGateStateLabel(paused)).toBe("paused");
    expect(trafficGateStateTone(paused)).toBe("paused");

    const exhausted = proxy({ used_bytes: 3 * 1024 * mebibyte, limit_bytes: 3 * 1024 * mebibyte, remaining_bytes: 0, state: "exhausted" });
    expect(trafficGateStateLabel(exhausted)).toBe("exhausted");
    expect(trafficGateStateTone(exhausted)).toBe("paused");

    expect(trafficGateStateTone(proxy({ limit_bytes: 3 * 1024 * mebibyte, state: "near_limit" }))).toBe("warn");
    expect(trafficGateStateTone(proxy({ state: "unavailable" }))).toBe("neutral");
  });

  it("shows usable traffic as healthy, including a gate that is still open", () => {
    expect(trafficGateStateTone(proxy({ limit_bytes: 3 * 1024 * mebibyte, state: "ok" }))).toBe("ok");
    expect(trafficGateStateTone(proxy({ used_bytes: 60 * mebibyte, limit_bytes: 141 * mebibyte, remaining_bytes: 81 * mebibyte, state: "near_limit" }))).toBe("ok");
    expect(trafficGateStateTone(proxy({ limited: false }))).toBe("ok");
  });
});
