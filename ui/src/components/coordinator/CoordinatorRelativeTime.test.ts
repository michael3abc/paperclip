import { describe, expect, it } from "vitest";
import { coordinatorRelativeLabel } from "./CoordinatorRelativeTime";
const now = Date.parse("2026-10-26T12:00:00Z");
describe("Coordinator message time", () => {
  it("uses the durable timestamp and handles clock skew without future ages", () => {
    expect(coordinatorRelativeLabel("2026-10-26T11:58:00Z", now)).toBe("2m ago");
    expect(coordinatorRelativeLabel("2026-10-26T10:00:00Z", now)).toBe("2h ago");
    expect(coordinatorRelativeLabel("2026-10-25T12:00:00Z", now)).toBe("1d ago");
    expect(coordinatorRelativeLabel("2026-10-26T12:01:00Z", now)).toBe("Just now");
  });
  it("does not invent a time for an invalid timestamp", () => expect(coordinatorRelativeLabel("invalid", now)).toBeNull());
});

describe("Coordinator message time, older than a week", () => {
  it("keeps the original toLocaleDateString text, adding the year only across years", () => {
    const sameYear = Date.parse("2026-03-04T08:00:00Z");
    const otherYear = Date.parse("2025-03-04T08:00:00Z");
    expect(coordinatorRelativeLabel(new Date(sameYear), now)).toBe(
      new Date(sameYear).toLocaleDateString(undefined, { month: "short", day: "numeric" }),
    );
    expect(coordinatorRelativeLabel(new Date(otherYear).toISOString(), now)).toBe(
      new Date(otherYear).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }),
    );
    // Same timestamp again is served from the memo with an identical string.
    expect(coordinatorRelativeLabel(new Date(sameYear), now)).toBe(coordinatorRelativeLabel(new Date(sameYear), now));
  });
});
