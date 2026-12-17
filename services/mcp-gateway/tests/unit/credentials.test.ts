import { describe, expect, it } from "vitest";
import { gatewayConfigSchema } from "../../src/config/schema.js";
import {
  credentialSubjectSuffix,
  EnvironmentCredentialProvider
} from "../../src/credentials/environment-provider.js";

const config = gatewayConfigSchema.parse({
  version: 1,
  jenkinsServers: [
    {
      id: "token", baseUrl: "https://one.example.test",
      credential: { mode: "api-token", envRef: "TOKEN", usernameEnvRef: "TOKEN_USER" },
      policy: { identities: [{ sub: "alice", roles: ["read"] }] }
    },
    {
      id: "basic", baseUrl: "https://two.example.test",
      credential: { mode: "basic", usernameEnvRef: "BASIC_USER", passwordEnvRef: "BASIC_PASS" },
      policy: { identities: [{ sub: "alice", roles: ["read"] }] }
    }
  ],
  security: { rateLimit: { max: 10, timeWindowMs: 1000 } }
});
const provider = new EnvironmentCredentialProvider(
  new Map(config.jenkinsServers.map((server) => [server.id, server])),
  { TOKEN_USER: "alice", TOKEN: "api-secret", BASIC_USER: "bob", BASIC_PASS: "password-secret" }
);

describe("environment credential provider", () => {
  it.each([
    ["token", "api-token", "api-secret"],
    ["basic", "basic", "password-secret"]
  ])("resolves %s credentials from local environment only", async (server, kind, secret) => {
    await expect(provider.resolve(server, "alice")).resolves.toMatchObject({ kind, secret });
  });

  it("fails closed for a missing secret", async () => {
    const missing = new EnvironmentCredentialProvider(
      new Map(config.jenkinsServers.map((server) => [server.id, server])),
      {}
    );
    await expect(missing.resolve("token", "alice")).rejects.toThrow("credentials are unavailable");
  });

  it("fails closed for a missing API-token username", async () => {
    const missing = new EnvironmentCredentialProvider(
      new Map(config.jenkinsServers.map((server) => [server.id, server])),
      { TOKEN: "api-secret" }
    );
    await expect(missing.resolve("token", "alice")).rejects.toThrow("credentials are unavailable");
  });

  it("prefers subject-scoped environment variables", async () => {
    const aliceSuffix = credentialSubjectSuffix("alice");
    const scoped = new EnvironmentCredentialProvider(
      new Map(config.jenkinsServers.map((server) => [server.id, server])),
      {
        TOKEN_USER: "shared",
        TOKEN: "shared",
        [`TOKEN_USER__${aliceSuffix}`]: "alice",
        [`TOKEN__${aliceSuffix}`]: "alice-secret"
      }
    );
    await expect(scoped.resolve("token", "alice")).resolves.toEqual({
      kind: "api-token", username: "alice", secret: "alice-secret"
    });
  });

  it("does not collide when distinct subjects normalize to the same string", async () => {
    const first = "user-a";
    const second = "user_a";
    const firstSuffix = credentialSubjectSuffix(first);
    const secondSuffix = credentialSubjectSuffix(second);
    expect(firstSuffix).not.toBe(secondSuffix);
    const scoped = new EnvironmentCredentialProvider(
      new Map(config.jenkinsServers.map((server) => [server.id, server])),
      {
        [`TOKEN_USER__${firstSuffix}`]: "first-user",
        [`TOKEN__${firstSuffix}`]: "first-secret",
        [`TOKEN_USER__${secondSuffix}`]: "second-user",
        [`TOKEN__${secondSuffix}`]: "second-secret"
      }
    );
    await expect(scoped.resolve("token", first)).resolves.toEqual({
      kind: "api-token", username: "first-user", secret: "first-secret"
    });
    await expect(scoped.resolve("token", second)).resolves.toEqual({
      kind: "api-token", username: "second-user", secret: "second-secret"
    });
  });

  it("requires and honors an explicit API-token username environment reference", () => {
    const base = config.jenkinsServers[0]!;
    expect(() => gatewayConfigSchema.parse({
      version: 1,
      jenkinsServers: [{
        id: "missing-user", baseUrl: "https://jenkins.example.test",
        credential: { mode: "api-token", envRef: "TOKEN" },
        policy: { identities: [{ sub: "alice", roles: ["read"] }] }
      }],
      security: { rateLimit: { max: 10, timeWindowMs: 1000 } }
    })).toThrow();
    expect(base.credential).toMatchObject({
      mode: "api-token", usernameEnvRef: "TOKEN_USER"
    });
  });
});
