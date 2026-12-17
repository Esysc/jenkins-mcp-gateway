import { readFile } from "node:fs/promises";
import { Ajv2020 } from "ajv/dist/2020.js";
import formatsPlugin from "ajv-formats";
import { describe, expect, it } from "vitest";
import { gatewayConfigJsonSchema } from "../../src/config/json-schema.js";
import { gatewayConfigSchema } from "../../src/config/schema.js";

const valid = {
  version: 1,
  jenkinsServers: [{
    id: "jenkins",
    baseUrl: "https://jenkins.example.test",
    credential: {
      mode: "api-token",
      envRef: "JENKINS_TOKEN",
      usernameEnvRef: "JENKINS_USER"
    },
    policy: {
      identities: [{ sub: "alice", roles: ["read"] }]
    }
  }],
  security: {
    rateLimit: { max: 10, timeWindowMs: 1000 }
  }
};

describe("gateway configuration schema contract", () => {
  it("keeps the checked-in schema synchronized with the Zod generator", async () => {
    const source = await readFile(
      new URL("../../../../config/gateway.schema.json", import.meta.url),
      "utf8"
    );
    expect(JSON.parse(source)).toEqual(gatewayConfigJsonSchema());
  });

  it("accepts and rejects the same valid and invalid configuration corpus", () => {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    (formatsPlugin as unknown as (instance: Ajv2020) => Ajv2020)(ajv);
    const validate = ajv.compile(gatewayConfigJsonSchema());
    const cases = [
      valid,
      {
        ...valid,
        jenkinsServers: [{
          ...valid.jenkinsServers[0],
          baseUrl: "http://127.0.0.1:8080",
          allowPrivateNetwork: true
        }]
      },
      {
        ...valid,
        security: { ...valid.security, requestTimoutMs: 10000 }
      },
      {
        ...valid,
        jenkinsServers: [{
          ...valid.jenkinsServers[0],
          credential: { mode: "api-token", envRef: "JENKINS_TOKEN" }
        }]
      },
      {
        ...valid,
        jenkinsServers: [{
          ...valid.jenkinsServers[0],
          baseUrl: "http://jenkins.example.test"
        }]
      },
      {
        ...valid,
        jenkinsServers: [{
          ...valid.jenkinsServers[0],
          baseUrl: "https://user:secret@jenkins.example.test"
        }]
      },
      {
        ...valid,
        jenkinsServers: [{
          ...valid.jenkinsServers[0],
          policy: { identities: [], groups: [] }
        }]
      },
      {
        ...valid,
        jenkinsServers: [{
          ...valid.jenkinsServers[0],
          unexpected: true
        }]
      }
    ];

    for (const candidate of cases) {
      const zodValid = gatewayConfigSchema.safeParse(candidate).success;
      const jsonValid = validate(structuredClone(candidate));
      expect(jsonValid, JSON.stringify(candidate)).toBe(zodValid);
    }
  });

  it("rejects unknown and misspelled security properties", () => {
    expect(() => gatewayConfigSchema.parse({
      ...valid,
      security: { ...valid.security, allowedReadRols: ["read"] }
    })).toThrow();
  });
});
