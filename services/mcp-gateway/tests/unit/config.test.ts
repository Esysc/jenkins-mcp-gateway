import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/config/loader.js";
import { gatewayConfigSchema } from "../../src/config/schema.js";

const valid = {
  version: 1,
  jenkinsServers: [{
    id: "jenkins",
    baseUrl: "https://jenkins.example.test",
    credential: { mode: "api-token", envRef: "TOKEN", usernameEnvRef: "USER" },
    policy: { identities: [{ sub: "alice", roles: ["read"] }] }
  }],
  security: { rateLimit: { max: 10, timeWindowMs: 1000 } }
};

describe("configuration", () => {
  it("validates and applies secure defaults", () => {
    const config = gatewayConfigSchema.parse(valid);
    expect(config.jenkinsServers[0]!.allowPrivateNetwork).toBe(false);
    expect(config.security.requestTimeoutMs).toBe(30000);
  });

  it("rejects embedded credentials and duplicate servers", () => {
    expect(() => gatewayConfigSchema.parse({
      ...valid,
      jenkinsServers: [
        { ...valid.jenkinsServers[0], baseUrl: "https://user:secret@jenkins.example.test" },
        valid.jenkinsServers[0]
      ]
    })).toThrow();
  });

  it("loads only owner-readable local files", async () => {
    const directory = await mkdtemp(join(tmpdir(), "gateway-config-"));
    const path = join(directory, "gateway.yaml");
    await writeFile(path, JSON.stringify(valid), { mode: 0o600 });
    await chmod(path, 0o600);
    await expect(loadConfig(path)).resolves.toMatchObject({ path });
    await chmod(path, 0o644);
    await expect(loadConfig(path)).rejects.toThrow("must not be group- or world-readable");
  });
});
