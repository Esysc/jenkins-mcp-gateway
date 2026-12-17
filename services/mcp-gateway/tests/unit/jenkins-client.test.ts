import { beforeEach, describe, expect, it, vi } from "vitest";
import { Headers, Response } from "undici";

vi.mock("undici", async (importOriginal) => {
  const original = await importOriginal<typeof import("undici")>();
  return { ...original, fetch: vi.fn() };
});

import { fetch } from "undici";
import { gatewayConfigSchema } from "../../src/config/schema.js";
import { JenkinsClient, MAX_RESPONSE_BYTES } from "../../src/jenkins/client.js";
import { MAX_CRUMB_RESPONSE_BYTES } from "../../src/jenkins/crumb.js";

const mockedFetch = vi.mocked(fetch);
const server = gatewayConfigSchema.parse({
  version: 1,
  jenkinsServers: [{
    id: "local",
    baseUrl: "http://127.0.0.1:8080",
    allowPrivateNetwork: true,
    credential: { mode: "basic", usernameEnvRef: "U", passwordEnvRef: "P" },
    policy: { identities: [{ sub: "alice", roles: ["read", "write"] }] }
  }],
  security: { rateLimit: { max: 10, timeWindowMs: 1000 } }
}).jenkinsServers[0]!;
const credential = { kind: "basic" as const, username: "jenkins-user", secret: "jenkins-secret" };

describe("Jenkins REST client", () => {
  beforeEach(() => mockedFetch.mockReset());

  it("encodes nested job paths for status reads", async () => {
    mockedFetch.mockResolvedValueOnce(new Response(JSON.stringify({ color: "blue" }), {
      status: 200, headers: { "content-type": "application/json" }
    }));
    const result = await new JenkinsClient(1000).status(server, credential, "folder/release job");
    expect(result).toEqual({ color: "blue" });
    expect(String(mockedFetch.mock.calls[0]![0])).toContain("/job/folder/job/release%20job/api/json");
    const headers = mockedFetch.mock.calls[0]![1]!.headers as Headers;
    expect(headers.get("authorization")).toMatch(/^Basic /);
  });

  it("adds a crumb and XML content type for writes", async () => {
    mockedFetch
      .mockResolvedValueOnce(new Response(JSON.stringify({
        crumbRequestField: "Jenkins-Crumb",
        crumb: "crumb-value"
      }), { status: 200, headers: { "content-type": "application/json" } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    await new JenkinsClient(1000).update(server, credential, "deploy", "<project/>");

    const write = mockedFetch.mock.calls[1]!;
    const headers = write[1]!.headers as Headers;
    expect(headers.get("jenkins-crumb")).toBe("crumb-value");
    expect(headers.get("content-type")).toBe("application/xml");
    expect(write[1]!.redirect).toBe("manual");
  });

  it("rejects redirects instead of forwarding credentials", async () => {
    mockedFetch.mockResolvedValueOnce(new Response(null, {
      status: 302, headers: { location: "https://attacker.example.test/" }
    }));
    await expect(new JenkinsClient(1000).status(server, credential, "deploy"))
      .rejects.toThrow("redirects are not allowed");
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it("accepts an exact-boundary text response", async () => {
    mockedFetch.mockResolvedValueOnce(new Response("x".repeat(MAX_RESPONSE_BYTES)));
    await expect(new JenkinsClient(1000).config(server, credential, "deploy"))
      .resolves.toHaveLength(MAX_RESPONSE_BYTES);
  });

  it("rejects oversized chunked responses", async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(Buffer.alloc(MAX_RESPONSE_BYTES));
        controller.enqueue(Buffer.from("x"));
        controller.close();
      }
    });
    mockedFetch.mockResolvedValueOnce(new Response(stream));
    await expect(new JenkinsClient(1000).config(server, credential, "deploy"))
      .rejects.toThrow("too large");
  });

  it("rejects malformed Content-Length defensively", async () => {
    mockedFetch.mockResolvedValueOnce(new Response("{}", {
      headers: { "content-length": "not-a-length" }
    }));
    await expect(new JenkinsClient(1000).status(server, credential, "deploy"))
      .rejects.toThrow("invalid Content-Length");
  });

  it("maps Jenkins status and timeout failures without changing public behavior", async () => {
    mockedFetch
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));
    const client = new JenkinsClient(1000);
    await expect(client.status(server, credential, "deploy")).rejects.toMatchObject({
      statusCode: 502, code: "JENKINS_AUTH_FAILED"
    });
    await expect(client.status(server, credential, "missing")).rejects.toMatchObject({
      statusCode: 404, code: "JENKINS_NOT_FOUND"
    });
    await expect(client.status(server, credential, "slow")).rejects.toMatchObject({
      statusCode: 504, code: "JENKINS_TIMEOUT"
    });
  });

  it("rejects escaped job paths before making a request", async () => {
    expect(() => new JenkinsClient(1000).status(server, credential, "../deploy"))
      .toThrow("valid Jenkins job path");
    await expect(new JenkinsClient(1000).create(server, credential, ".", "<project/>"))
      .rejects.toThrow("valid Jenkins job path");
    expect(mockedFetch).not.toHaveBeenCalled();
  });

  it("accepts a crumb exactly at its independent body limit and attaches it", async () => {
    const prefix = JSON.stringify({
      crumbRequestField: "Jenkins-Crumb", crumb: "crumb-value", padding: ""
    });
    const paddingLength = MAX_CRUMB_RESPONSE_BYTES - Buffer.byteLength(prefix);
    const crumbBody = JSON.stringify({
      crumbRequestField: "Jenkins-Crumb",
      crumb: "crumb-value",
      padding: "x".repeat(paddingLength)
    });
    expect(Buffer.byteLength(crumbBody)).toBe(MAX_CRUMB_RESPONSE_BYTES);
    mockedFetch
      .mockResolvedValueOnce(new Response(crumbBody))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));

    await new JenkinsClient(1000).update(server, credential, "deploy", "<project/>");
    const headers = mockedFetch.mock.calls[1]![1]!.headers as Headers;
    expect(headers.get("jenkins-crumb")).toBe("crumb-value");
  });

  it("fails a write closed when the crumb exceeds its independent limit", async () => {
    const crumbBody = JSON.stringify({
      crumbRequestField: "Jenkins-Crumb", crumb: "crumb-value",
      padding: "x".repeat(MAX_CRUMB_RESPONSE_BYTES)
    });
    mockedFetch.mockResolvedValueOnce(new Response(crumbBody));
    await expect(new JenkinsClient(1000).update(server, credential, "deploy", "<project/>"))
      .rejects.toThrow("too large");
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  it("continues writes when Jenkins does not expose a crumb endpoint", async () => {
    mockedFetch
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(new JenkinsClient(1000).update(server, credential, "deploy", "<project/>"))
      .resolves.toBeUndefined();
    const headers = mockedFetch.mock.calls[1]![1]!.headers as Headers;
    expect(headers.has("jenkins-crumb")).toBe(false);
  });
});
