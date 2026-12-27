import { expect, it } from "vitest";
import { currency, currencyDecimals } from "#/lib/format";

it("shows whole dollars without cents and keeps cents otherwise", () => {
  expect(currency(1000)).toBe("$10");
  expect(currency(1025)).toBe("$10.25");
  expect(currency(null)).toBe("—");
});

it("treats the amount as whole minor units of a currency without cents", () => {
  expect(currencyDecimals("JPY")).toBe(0);
  expect(currency(1000, "JPY")).toBe("¥1,000");
  expect(currency(1025, "JPY")).toBe("¥1,025");
});

it("uses three decimals for currencies whose minor unit is a thousandth", () => {
  expect(currency(1500, "KWD")).toMatch(/^KWD\s1\.500$/);
});
