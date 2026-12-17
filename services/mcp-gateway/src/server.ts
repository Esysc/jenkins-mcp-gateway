import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { LogController } from "fastify";
import rateLimit from "@fastify/rate-limit";
import { randomUUID } from "node:crypto";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { rolesFor } from "./auth/authorization.js";
import {
  LocalIdentityVerifier,
  assertLocalOnlyBinding,
  gatewayAuthMode,
  isLoopbackAddress,
  localAuthSubject
} from "./auth/local.js";
import {
  RemoteJwksOidcVerifier,
  oidcConfigurationFromEnvironment,
  type GatewayVerifier
} from "./auth/oidc.js";
import { audit, correlationId } from "./audit/logger.js";
import { loadConfig, type LoadedConfig } from "./config/loader.js";
import type { JenkinsServerConfig } from "./config/schema.js";
import { EnvironmentCredentialProvider } from "./credentials/environment-provider.js";
import type { CredentialProvider } from "./credentials/provider.js";
import { AuthenticationError, publicError } from "./errors.js";
import { JenkinsClient } from "./jenkins/client.js";
import { createMcpServer } from "./mcp/tools.js";

declare module "fastify" {
  interface FastifyRequest {
    identity?: Awaited<ReturnType<GatewayVerifier["verify"]>>;
    correlationId?: string;
  }
}

export interface ServerDependencies {
  loaded?: LoadedConfig;
  verifier?: GatewayVerifier;
  credentials?: CredentialProvider;
  environment?: NodeJS.ProcessEnv;
}

class GatewayLogController extends LogController {
  constructor() {
    super({ disableRequestLogging: true });
  }
}

export async function buildServer(dependencies: ServerDependencies = {}): Promise<FastifyInstance> {
  const environment = dependencies.environment ?? process.env;
  const loaded = dependencies.loaded ?? await loadConfig(environment.GATEWAY_CONFIG_PATH);
  const authMode = gatewayAuthMode(environment);
  if (authMode === "local") assertLocalOnlyBinding(environment);
  const verifier = dependencies.verifier
    ?? (authMode === "local"
      ? new LocalIdentityVerifier(localAuthSubject(environment))
      : new RemoteJwksOidcVerifier(oidcConfigurationFromEnvironment(environment)));
  const servers = new Map<string, JenkinsServerConfig>(
    loaded.config.jenkinsServers.map((server) => [server.id, server])
  );
  const credentials = dependencies.credentials ?? new EnvironmentCredentialProvider(servers, environment);
  const jenkins = new JenkinsClient(loaded.config.security.requestTimeoutMs);

  const app = Fastify({
    logger: { level: environment.LOG_LEVEL ?? "info" },
    logController: new GatewayLogController(),
    bodyLimit: 3 * 1024 * 1024,
    connectionTimeout: loaded.config.security.requestTimeoutMs,
    requestIdHeader: "x-request-id"
  });
  await app.register(rateLimit, {
    global: true,
    max: loaded.config.security.rateLimit.max,
    timeWindow: loaded.config.security.rateLimit.timeWindowMs,
    keyGenerator: (request) => request.identity?.subject ?? request.ip,
    errorResponseBuilder: () => ({
      statusCode: 429,
      error: "Too many requests",
      code: "RATE_LIMITED"
    })
  });

  app.addHook("onRequest", async (request, reply) => {
    request.correlationId = correlationId(request.headers["x-correlation-id"]);
    reply.header("x-correlation-id", request.correlationId);
  });

  app.setErrorHandler(async (error, request, reply) => {
    const response = publicError(error);
    if (response.statusCode >= 500) request.log.error({ err: error, correlationId: request.correlationId }, "request failed");
    return reply.code(response.statusCode).send({ error: response.error, code: response.code });
  });

  const authenticate = async (request: FastifyRequest) => {
    if (authMode === "local" && !isLoopbackAddress(request.ip)) {
      throw new AuthenticationError();
    }
    request.identity = await verifier.verify(request.headers.authorization);
  };

  const readiness = async () => {
    let authentication = false;
    try {
      authentication = await verifier.ready();
    } catch {
      authentication = false;
    }
    const checks = {
      config: true,
      authentication,
      oidc: authMode === "oidc" ? authentication : undefined,
      credentials: Boolean(credentials),
      configuredServers: servers.size
    };
    const ready = checks.authentication && checks.credentials && checks.config;
    return { ready, body: { status: ready ? "ok" : "unready", checks } };
  };

  app.get("/api/live", async (_request, reply) => {
    return reply.code(200).send({
      status: "ok",
      checks: { config: true, credentials: Boolean(credentials), configuredServers: servers.size }
    });
  });

  app.get("/api/ready", async (_request, reply) => {
    const result = await readiness();
    return reply.code(result.ready ? 200 : 503).send(result.body);
  });

  app.get("/api/health", async (_request, reply) => {
    const result = await readiness();
    return reply.code(result.ready ? 200 : 503).send(result.body);
  });

  app.get("/api/jenkins-servers", { preHandler: authenticate }, async (request, reply) => {
    const identity = request.identity!;
    const visible = [...servers.values()]
      .filter((server) => rolesFor(identity, server).size > 0 && !server.internal)
      .map(({ id, internal }) => ({ id, internal }));
    audit(app.log, {
      action: "list_jenkins_servers", outcome: "success", subject: identity.subject,
      correlationId: request.correlationId!
    });
    return reply.send({ servers: visible });
  });

  const sessions = new Map<string, {
    subject: string;
    transport: StreamableHTTPServerTransport;
    mcp: ReturnType<typeof createMcpServer>;
    touchedAt: number;
  }>();

  const handleMcp = async (request: FastifyRequest, reply: FastifyReply) => {
    for (const [id, active] of sessions) {
      if (Date.now() - active.touchedAt > 30 * 60 * 1000) {
        sessions.delete(id);
        void active.mcp.close();
        void active.transport.close();
      }
    }
    const identity = request.identity!;
    const providedSession = request.headers["mcp-session-id"];
    const sessionId = Array.isArray(providedSession) ? providedSession[0] : providedSession;
    let session = sessionId ? sessions.get(sessionId) : undefined;
    if (sessionId && (!session || session.subject !== identity.subject)) {
      return { statusCode: 404, payload: { error: "Unknown MCP session", code: "MCP_SESSION_NOT_FOUND" } };
    }

    let newlyCreated = false;
    let initializedId: string | undefined;
    if (!session) {
      if (sessions.size >= 1000) {
        return { statusCode: 503, payload: { error: "MCP session capacity reached", code: "SESSION_CAPACITY" } };
      }
      newlyCreated = true;
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: randomUUID,
        enableJsonResponse: true,
        onsessioninitialized: (id) => {
          initializedId = id;
          sessions.set(id, {
            subject: identity.subject,
            transport,
            mcp,
            touchedAt: Date.now()
          });
        }
      });
      const mcp = createMcpServer({
        config: loaded.config, servers, identity, credentials, jenkins,
        logger: request.log, correlationId: request.correlationId!
      });
      transport.onclose = () => {
        if (initializedId) sessions.delete(initializedId);
      };
      await mcp.connect(transport);
      session = { subject: identity.subject, transport, mcp, touchedAt: Date.now() };
    }
    session.touchedAt = Date.now();
    reply.hijack();
    reply.raw.setHeader("x-correlation-id", request.correlationId!);
    try {
      await session.transport.handleRequest(request.raw, reply.raw, request.body);
      if (newlyCreated && !initializedId) {
        await session.mcp.close();
        await session.transport.close();
      }
      return undefined;
    } catch (error) {
      request.log.error({ correlationId: request.correlationId }, "MCP transport failed");
      if (!reply.raw.headersSent) reply.raw.writeHead(500, { "content-type": "application/json" });
      if (!reply.raw.writableEnded) reply.raw.end(JSON.stringify({
        jsonrpc: "2.0", error: { code: -32603, message: "MCP transport failure" }, id: null
      }));
      if (newlyCreated && !initializedId) {
        await session.mcp.close();
        await session.transport.close();
      }
      return undefined;
    }
  };

  app.post("/mcp", { preHandler: authenticate }, async (request, reply) => {
    const result = await handleMcp(request, reply);
    if (result) return reply.code(result.statusCode).send(result.payload);
    return reply;
  });
  app.get("/mcp", { preHandler: authenticate }, async (request, reply) => {
    const result = await handleMcp(request, reply);
    if (result) return reply.code(result.statusCode).send(result.payload);
    return reply;
  });
  app.delete("/mcp", { preHandler: authenticate }, async (request, reply) => {
    const result = await handleMcp(request, reply);
    if (result) return reply.code(result.statusCode).send(result.payload);
    return reply;
  });

  app.addHook("onClose", async () => {
    await Promise.all([...sessions.values()].map(async (session) => {
      await session.mcp.close();
      await session.transport.close();
    }));
    sessions.clear();
  });

  return app;
}
