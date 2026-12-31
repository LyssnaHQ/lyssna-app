import { expect, it } from "vitest";
import { countdownSpan } from "./new-year";

it("counts down the listener's own last 24 hours, then the rest of the world", () => {
  const midnight = Date.parse("2026-12-31T13:00:00Z");
  const { from, until } = countdownSpan("2027-01-01T12:00:00", midnight);
  expect(new Date(from).toISOString()).toBe("2026-12-30T13:00:00.000Z");
  expect(new Date(until).toISOString()).toBe("2027-01-02T00:00:00.000Z");
});
