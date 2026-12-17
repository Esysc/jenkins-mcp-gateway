import { describe, expect, it } from "vitest";
import { assertAllowedJenkinsOrigin, isPrivateAddress } from "../../src/jenkins/allowlist.js";
import { gatewayConfigSchema } from "../../src/config/schema.js";

const server = (url: string, allowPrivateNetwork = false) => gatewayConfigSchema.parse({
  version: 1,
  jenkinsServers: [{
    id: "jenkins", baseUrl: url, allowPrivateNetwork,
    credential: { mode: "basic", usernameEnvRef: "U", passwordEnvRef: "P" },
    policy: { identities: [{ sub: "alice", roles: ["read"] }] }
  }],
  security: { rateLimit: { max: 10, timeWindowMs: 1000 } }
}).jenkinsServers[0]!;

describe("Jenkins origin allowlist and SSRF protection", () => {
  it.each(["127.0.0.1", "10.1.2.3", "169.254.169.254", "172.31.1.1", "192.168.1.1", "::1", "fc00::1"])(
    "identifies %s as private", address => expect(isPrivateAddress(address)).toBe(true)
  );

  it.each([
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "::ffff:169.254.169.254",
    "::ffff:a9fe:a9fe",
    "::ffff:7f00:1",
    "0000:0000:0000:0000:0000:ffff:0a00:0001"
  ])("normalizes mapped private IPv4 address %s", (address) => {
    expect(isPrivateAddress(address)).toBe(true);
  });

  it.each(["::ffff:8.8.8.8", "::ffff:808:808", "0:0:0:0:0:ffff:0101:0101"])(
    "does not classify mapped public IPv4 address %s as private",
    (address) => expect(isPrivateAddress(address)).toBe(false)
  );

  it("blocks a configured hostname resolving to private addresses", async () => {
    await expect(assertAllowedJenkinsOrigin(
      server("https://jenkins.example.test"),
      (async () => [{ address: "127.0.0.1", family: 4 }]) as never
    )).rejects.toThrow("Private");
  });

  it("blocks mapped private IPv4 DNS answers", async () => {
    await expect(assertAllowedJenkinsOrigin(
      server("https://jenkins.example.test"),
      (async () => [{ address: "::ffff:a9fe:a9fe", family: 6 }]) as never
    )).rejects.toThrow("Private");
  });

  it("permits private networking only with explicit local opt-in", async () => {
    await expect(assertAllowedJenkinsOrigin(
      server("http://127.0.0.1:8080", true),
      (async () => [{ address: "127.0.0.1", family: 4 }]) as never
    )).resolves.toEqual([{ address: "127.0.0.1", family: 4 }]);
  });

  it("blocks a direct mapped IPv4-mapped IPv6 URL", async () => {
    await expect(assertAllowedJenkinsOrigin(server("https://[::ffff:a00:1]")))
      .rejects.toThrow("Private");
  });

  it("allows a direct mapped public IPv4-mapped IPv6 URL", async () => {
    await expect(assertAllowedJenkinsOrigin(
      server("https://[::ffff:808:808]")
    )).resolves.toEqual([{ address: "::ffff:808:808", family: 6 }]);
  });
});
