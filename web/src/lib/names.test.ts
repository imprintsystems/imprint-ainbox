import { describe, expect, it } from "vitest";
import { isNumber } from "../components/icons";

describe("names that are only a number", () => {
  it.each(["+41 79 123 45 67", "+41791234567", "079 123 45 67", "(079) 123-45-67"])("%s is a number", (n) => expect(isNumber(n)).toBe(true));
  it.each(["Anna", "Anna 2", "+", "Room 101", "Group"])("%s is a name", (n) => expect(isNumber(n)).toBe(false));
});
