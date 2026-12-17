import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildServer } from "../../src/server.js";
import { gatewayConfigSchema } from "../../src/config/schema.js";
import { JenkinsClient } from "../../src/jenkins/client.js";

const config = gatewayConfigSchema.parse({
  version: 1,
  jenkinsServers: [{
    id: "primary", baseUrl: "https://jenkins.example.test",
    credential: { mode: "basic", usernameEnvRef: "U", passwordEnvRef: "P" },
    policy: { identities: [{ sub: "alice", roles: ["read", "write"] }] }
  }],
  security: { rateLimit: { max: 100, timeWindowMs: 60000 } }
});

describe("MCP transport contract", () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    app = await buildServer({
      loaded: { path: "/config", config },
      verifier: {
        ready: async () => true,
        verify: async (header) => ({ subject: header === "Bearer bob" ? "bob" : "alice", claims: {} })
      },
      credentials: { resolve: async () => ({ kind: "basic", username: "a", secret: "b" }) }
    });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await app.close();
  });

  it("initializes a session and lists the seven Jenkins tools", async () => {
    const response = await app.inject({
      method: "POST", url: "/mcp",
      headers: { authorization: "Bearer valid", accept: "application/json, text/event-stream", "content-type": "application/json" },
      payload: {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "contract-test", version: "1" }
        }
      }
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers["mcp-session-id"]).toBeTruthy();

    const list = await app.inject({
      method: "POST", url: "/mcp",
      headers: {
        authorization: "Bearer valid",
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-session-id": response.headers["mcp-session-id"] as string
      },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().result.tools).toHaveLength(7);
    expect(response.body).not.toContain('"secret"');
  });

  it("rejects unknown streamable-HTTP sessions", async () => {
    const response = await app.inject({
      method: "GET", url: "/mcp",
      headers: { authorization: "Bearer valid", "mcp-session-id": "00000000-0000-4000-8000-000000000000" }
    });
    expect(response.statusCode).toBe(404);
  });

  it("invokes a Jenkins tool through the MCP session without a real Jenkins server", async () => {
    const status = vi.spyOn(JenkinsClient.prototype, "status").mockResolvedValue({
      name: "deploy", color: "blue"
    });
    const initialized = await app.inject({
      method: "POST", url: "/mcp",
      headers: {
        authorization: "Bearer valid",
        accept: "application/json, text/event-stream",
        "content-type": "application/json"
      },
      payload: {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "contract-test", version: "1" }
        }
      }
    });

    const invocation = await app.inject({
      method: "POST", url: "/mcp",
      headers: {
        authorization: "Bearer valid",
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-session-id": initialized.headers["mcp-session-id"] as string
      },
      payload: {
        jsonrpc: "2.0", id: 2, method: "tools/call",
        params: {
          name: "jenkins_get_job_status",
          arguments: { server: "primary", job: "deploy" }
        }
      }
    });

    expect(invocation.statusCode).toBe(200);
    expect(invocation.json().result.isError).not.toBe(true);
    expect(invocation.json().result.content[0].text).toContain('"color": "blue"');
    expect(status).toHaveBeenCalledWith(
      expect.objectContaining({ id: "primary" }),
      expect.objectContaining({ kind: "basic" }),
      "deploy"
    );
  });

  it("exposes all read and write Jenkins operations through local doubles", async () => {
    vi.spyOn(JenkinsClient.prototype, "config").mockResolvedValue("<project/>");
    vi.spyOn(JenkinsClient.prototype, "log").mockResolvedValue({
      text: "build complete", next: "14", hasMore: false
    });
    const create = vi.spyOn(JenkinsClient.prototype, "create").mockResolvedValue();
    const update = vi.spyOn(JenkinsClient.prototype, "update").mockResolvedValue();
    const initialized = await app.inject({
      method: "POST", url: "/mcp",
      headers: {
        authorization: "Bearer valid",
        accept: "application/json, text/event-stream",
        "content-type": "application/json"
      },
      payload: {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "contract-test", version: "1" }
        }
      }
    });
    const commonHeaders = {
      authorization: "Bearer valid",
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-session-id": initialized.headers["mcp-session-id"] as string
    };
    const calls = [
      ["jenkins_get_job_config", { server: "primary", job: "deploy" }],
      ["jenkins_get_build_log", { server: "primary", job: "deploy", build: "7", start: 0 }],
      ["jenkins_create_job", { server: "primary", job: "deploy", xml: "<project/>" }],
      ["jenkins_update_job", { server: "primary", job: "deploy", xml: "<project/>" }],
      ["jenkins_create_pipeline", { server: "primary", job: "deploy", xml: "<flow-definition/>" }],
      ["jenkins_update_pipeline", { server: "primary", job: "deploy", xml: "<flow-definition/>" }]
    ] as const;

    for (const [index, [name, args]] of calls.entries()) {
      const response = await app.inject({
        method: "POST", url: "/mcp", headers: commonHeaders,
        payload: { jsonrpc: "2.0", id: index + 2, method: "tools/call", params: { name, arguments: args } }
      });
      expect(response.statusCode, name).toBe(200);
      expect(response.json().result.isError, name).not.toBe(true);
    }
    expect(create).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenCalledTimes(2);
  });

  it("binds an MCP session to the authenticated subject", async () => {
    const initialized = await app.inject({
      method: "POST", url: "/mcp",
      headers: {
        authorization: "Bearer valid",
        accept: "application/json, text/event-stream",
        "content-type": "application/json"
      },
      payload: {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "contract-test", version: "1" }
        }
      }
    });

    const stolenSession = await app.inject({
      method: "POST", url: "/mcp",
      headers: {
        authorization: "Bearer bob",
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        "mcp-session-id": initialized.headers["mcp-session-id"] as string
      },
      payload: { jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }
    });

    expect(stolenSession.statusCode).toBe(404);
    expect(stolenSession.json()).toMatchObject({ code: "MCP_SESSION_NOT_FOUND" });
  });

  it("terminates an initialized MCP session", async () => {
    const initialized = await app.inject({
      method: "POST", url: "/mcp",
      headers: {
        authorization: "Bearer valid",
        accept: "application/json, text/event-stream",
        "content-type": "application/json"
      },
      payload: {
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "contract-test", version: "1" }
        }
      }
    });
    const sessionId = initialized.headers["mcp-session-id"] as string;

    const terminated = await app.inject({
      method: "DELETE", url: "/mcp",
      headers: { authorization: "Bearer valid", "mcp-session-id": sessionId }
    });

    expect(terminated.statusCode).toBe(200);
    const reused = await app.inject({
      method: "GET", url: "/mcp",
      headers: { authorization: "Bearer valid", "mcp-session-id": sessionId }
    });
    expect(reused.statusCode).toBe(404);
  });
});
