import { describe, expect, it } from "vitest";
import { authorize, rolesFor } from "../../src/auth/authorization.js";
import { gatewayConfigSchema } from "../../src/config/schema.js";

const server = gatewayConfigSchema.parse({
  version: 1,
  jenkinsServers: [{
    id: "jenkins",
    baseUrl: "https://jenkins.example.test",
    credential: { mode: "basic", usernameEnvRef: "U", passwordEnvRef: "P" },
    policy: {
      identities: [{ sub: "alice", roles: ["read"] }],
      groups: [{ claim: "groups", values: ["admins"], roles: ["write"] }]
    }
  }],
  security: { rateLimit: { max: 10, timeWindowMs: 1000 } }
}).jenkinsServers[0]!;

describe("authorization", () => {
  it("combines subject and group grants", () => {
    const identity = { subject: "alice", claims: { groups: ["admins"] } };
    expect([...rolesFor(identity, server)]).toEqual(expect.arrayContaining(["read", "write"]));
    expect(() => authorize(identity, server, "write", ["read", "write"], ["write"])).not.toThrow();
  });

  it("denies an identity with no matching write grant", () => {
    expect(() => authorize(
      { subject: "bob", claims: {} },
      server, "write", ["read"], ["write"]
    )).toThrow("not authorized");
  });
});
