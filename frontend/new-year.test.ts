import { expect, it } from "vitest";
import { seasonSpan } from "./new-year";

it("runs New Year while any time zone is inside it", () => {
  const { from, until } = seasonSpan({
    starts: "2026-12-31T06:00:00",
    ends: "2027-01-01T12:00:00",
  });
  expect(new Date(from).toISOString()).toBe("2026-12-30T16:00:00.000Z");
  expect(new Date(until).toISOString()).toBe("2027-01-02T00:00:00.000Z");
});
