import { describe, expect, it } from "vitest";
import { REDACTED, redactArgs, redactUrl } from "./redact.ts";

describe("ActionLog redaction", () => {
  it("redacts text typed into sensitive fields", () => {
    expect(redactArgs("type", { ref: "e3", text: "hunter2" }, true)).toEqual({ ref: "e3", text: REDACTED });
  });
  it("redacts when the agent marks input as sensitive", () => {
    expect(redactArgs("type", { ref: "e3", text: "123456", sensitive: true }).text).toBe(REDACTED);
  });
  it("keeps ordinary text", () => {
    expect(redactArgs("type", { ref: "e3", text: "beagle treats" }).text).toBe("beagle treats");
  });
  it("redacts secrets in URLs", () => {
    const u = redactUrl("https://user:pw@example.com/cb?code=abc&state=1&access_token=xyz");
    expect(u).not.toContain("abc");
    expect(u).not.toContain("xyz");
    expect(u).not.toContain(":pw@");
    expect(u).toContain("state=1");
  });
  it("redacts secret-looking argument names", () => {
    expect(redactArgs("navigate", { url: "https://a.com", apiKey: "k" }).apiKey).toBe(REDACTED);
  });
  it("truncates long values", () => {
    expect((redactArgs("type", { text: "x".repeat(1000) }).text as string).length).toBeLessThan(310);
  });
});
