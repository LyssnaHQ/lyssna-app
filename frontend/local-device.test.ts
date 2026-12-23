import { expect, it } from "vitest";
import { isThisComputer } from "./local-device";

const state = { local_device_id: "aa11", local_device_name: "Desk" };

it("tells two computers with one name apart by ID", () => {
  expect(isThisComputer(state, { id: "aa11", name: "Desk" })).toBe(true);
  expect(isThisComputer(state, { id: "bb22", name: "Desk" })).toBe(false);
  expect(isThisComputer(state, { id: "bb22", name: "Phone" })).toBe(false);
});
it("goes by name while an ID is unknown", () => {
  expect(isThisComputer(state, { name: "Desk" })).toBe(true);
  expect(
    isThisComputer({ local_device_name: "Desk" }, { id: "bb22", name: "Desk" }),
  ).toBe(true);
});
