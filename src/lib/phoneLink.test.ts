import { describe, expect, it } from "vitest";
import { phoneToTelHref } from "./phoneLink";

describe("phoneToTelHref", () => {
  it("normalizes US formats to E.164 tel hrefs", () => {
    expect(phoneToTelHref("(312)585-1111")).toBe("tel:+13125851111");
    expect(phoneToTelHref("312-720-0844")).toBe("tel:+13127200844");
    expect(phoneToTelHref("312.720.0844")).toBe("tel:+13127200844");
    expect(phoneToTelHref("3127200844")).toBe("tel:+13127200844");
    expect(phoneToTelHref("1-312-585-1111")).toBe("tel:+13125851111");
    expect(phoneToTelHref("13125851111")).toBe("tel:+13125851111");
    expect(phoneToTelHref("+1 312 585 1111")).toBe("tel:+13125851111");
    expect(phoneToTelHref("+13125851111")).toBe("tel:+13125851111");
  });

  it("keeps international numbers that already have a plus", () => {
    expect(phoneToTelHref("+44 20 7946 0958")).toBe("tel:+442079460958");
  });

  it("strips a trailing extension from the dial href", () => {
    expect(phoneToTelHref("312-585-1111 x23")).toBe("tel:+13125851111");
    expect(phoneToTelHref("(312) 585-1111 ext. 4")).toBe("tel:+13125851111");
  });

  it("returns null when the value is not a dialable number", () => {
    expect(phoneToTelHref(null)).toBeNull();
    expect(phoneToTelHref(undefined)).toBeNull();
    expect(phoneToTelHref("")).toBeNull();
    expect(phoneToTelHref("   ")).toBeNull();
    expect(phoneToTelHref("n/a")).toBeNull();
    expect(phoneToTelHref("123")).toBeNull();
    expect(phoneToTelHref("555-1212")).toBeNull();
  });
});
