import { describe, expect, it, vi } from "vitest";
import { Response } from "undici";
import { RemoteJwksOidcVerifier } from "../../src/auth/oidc.js";

const configuration = {
  issuer: "https://issuer.example.test",
  audience: "jenkins-mcp-gateway",
  jwksUri: "https://issuer.example.test/.well-known/jwks.json"
};

describe("OIDC JWKS readiness", () => {
  it("probes and caches a usable JWKS for readiness", async () => {
    const probe = vi.fn(async () => new Response(JSON.stringify({
      keys: [{ kty: "RSA", kid: "key-1" }]
    })));
    const verifier = new RemoteJwksOidcVerifier(configuration, { probe });
    await expect(verifier.ready()).resolves.toBe(true);
    await expect(verifier.ready()).resolves.toBe(true);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["empty JWKS", () => new Response(JSON.stringify({ keys: [] }))],
    ["invalid JWKS", () => new Response("{")],
    ["non-success response", () => new Response(null, { status: 503 })]
  ])("reports false for %s", async (_name, createResponse) => {
    const verifier = new RemoteJwksOidcVerifier(configuration, {
      probe: async () => createResponse()
    });
    await expect(verifier.ready()).resolves.toBe(false);
  });

  it("reports false for an unreachable JWKS", async () => {
    const probe = vi.fn(async () => { throw new Error("network unavailable"); });
    const verifier = new RemoteJwksOidcVerifier(configuration, { probe });
    await expect(verifier.ready()).resolves.toBe(false);
    await expect(verifier.ready()).resolves.toBe(false);
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("bounds the JWKS body", async () => {
    const verifier = new RemoteJwksOidcVerifier(configuration, {
      probe: async () => new Response(JSON.stringify({
        keys: [{ kty: "RSA" }], padding: "x".repeat(256 * 1024)
      }))
    });
    await expect(verifier.ready()).resolves.toBe(false);
  });

  it("replaces stale readiness instead of retaining a true value", async () => {
    let now = 0;
    const probe = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [{}] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ keys: [] })));
    const verifier = new RemoteJwksOidcVerifier(configuration, {
      probe,
      readinessCacheMs: 10,
      now: () => now
    });
    await expect(verifier.ready()).resolves.toBe(true);
    now = 11;
    await expect(verifier.ready()).resolves.toBe(false);
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("still rejects malformed bearer-token headers before verification", async () => {
    const verifier = new RemoteJwksOidcVerifier(configuration, {
      probe: async () => new Response(JSON.stringify({ keys: [{}] }))
    });
    await expect(verifier.verify("Basic not-a-bearer-token")).rejects.toMatchObject({
      statusCode: 401
    });
  });
});
