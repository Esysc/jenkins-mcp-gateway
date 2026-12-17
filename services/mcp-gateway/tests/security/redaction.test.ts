import { describe, expect, it } from "vitest";
import { redact } from "../../src/audit/logger.js";

describe("audit redaction", () => {
  it("removes nested secrets while retaining operational context", () => {
    expect(JSON.stringify(redact({
      action: "update",
      authorization: "Bearer secret",
      nested: { password: "password", job: "deploy" }
    }))).not.toContain("Bearer secret");
    expect(JSON.stringify(redact({ password: "password" }))).not.toContain('"password":"password"');
    expect(redact({ nested: { token: "x" } })).toEqual({
      nested: { token: "[REDACTED]" }
    });
  });
});
