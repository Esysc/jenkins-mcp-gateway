import type { FastifyBaseLogger } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { authorize, type AuthenticatedIdentity } from "../auth/authorization.js";
import { audit } from "../audit/logger.js";
import type { GatewayConfig, JenkinsServerConfig } from "../config/schema.js";
import type { CredentialProvider } from "../credentials/provider.js";
import { AuthorizationError, GatewayError, publicError } from "../errors.js";
import { getAllowedServer } from "../jenkins/allowlist.js";
import { JenkinsClient } from "../jenkins/client.js";

const serverInput = { server: z.string().min(1).max(64), job: z.string().min(1).max(500) };
const maxXmlBytes = 2 * 1024 * 1024;

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

export interface ToolDependencies {
  config: GatewayConfig;
  servers: ReadonlyMap<string, JenkinsServerConfig>;
  identity: AuthenticatedIdentity;
  credentials: CredentialProvider;
  jenkins: JenkinsClient;
  logger: FastifyBaseLogger;
  correlationId: string;
}

function jsonResult(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function checkXml(xml: string): void {
  if (Buffer.byteLength(xml) > maxXmlBytes) {
    throw new GatewayError("Configuration XML exceeds 2 MiB", 422, "INVALID_XML");
  }
  if (/<\?xml-stylesheet\b/i.test(xml) || /<!ENTITY\b/i.test(xml) || /<!DOCTYPE\b/i.test(xml)) {
    throw new GatewayError("Configuration XML declarations and entities are not allowed", 422, "INVALID_XML");
  }
}

export function createMcpServer(dependencies: ToolDependencies): McpServer {
  const server = new McpServer({ name: "jenkins-mcp-gateway", version: "1.0.0" });
  const invoke = async <T>(
    action: string,
    operation: "read" | "write",
    serverId: string,
    job: string,
    handler: (jenkinsServer: JenkinsServerConfig, clientCredential: Awaited<ReturnType<CredentialProvider["resolve"]>>) => Promise<T>
  ): Promise<ToolResult> => {
    const started = Date.now();
    try {
      const jenkinsServer = getAllowedServer(dependencies.servers, serverId);
      authorize(
        dependencies.identity,
        jenkinsServer,
        operation,
        dependencies.config.security.allowedReadRoles,
        dependencies.config.security.allowedWriteRoles
      );
      const credential = await dependencies.credentials.resolve(serverId, dependencies.identity.subject);
      const result = await handler(jenkinsServer, credential);
      audit(dependencies.logger, {
        action, outcome: "success", subject: dependencies.identity.subject,
        server: serverId, job, durationMs: Date.now() - started,
        correlationId: dependencies.correlationId
      });
      return jsonResult(result);
    } catch (error) {
      const failure = publicError(error);
      audit(dependencies.logger, {
        action,
        outcome: error instanceof AuthorizationError ? "denied" : "failure",
        subject: dependencies.identity.subject,
        server: serverId, job, durationMs: Date.now() - started,
        reason: failure.code, correlationId: dependencies.correlationId
      });
      return { ...jsonResult({ error: failure.error, code: failure.code }), isError: true };
    }
  };

  server.registerTool("jenkins_get_job_status", {
    description: "Retrieve Jenkins job or pipeline status from an allowlisted server.",
    inputSchema: serverInput
  }, async ({ server: serverId, job }) =>
    invoke("jenkins_get_job_status", "read", serverId, job, (jenkinsServer, credential) =>
      dependencies.jenkins.status(jenkinsServer, credential, job)
    )
  );

  server.registerTool("jenkins_get_job_config", {
    description: "Retrieve a Jenkins job or pipeline config.xml.",
    inputSchema: serverInput
  }, async ({ server: serverId, job }) =>
    invoke("jenkins_get_job_config", "read", serverId, job, async (jenkinsServer, credential) => ({
      job,
      xml: await dependencies.jenkins.config(jenkinsServer, credential, job)
    }))
  );

  server.registerTool("jenkins_get_build_log", {
    description: "Retrieve a paged Jenkins build or pipeline log.",
    inputSchema: {
      ...serverInput,
      build: z.string().regex(/^(lastBuild|[1-9]\d*)$/).default("lastBuild"),
      start: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(0)
    }
  }, async ({ server: serverId, job, build, start }) =>
    invoke("jenkins_get_build_log", "read", serverId, job, (jenkinsServer, credential) =>
      dependencies.jenkins.log(jenkinsServer, credential, job, build, start)
    )
  );

  const mutation = (name: "create" | "update", pipeline: boolean) => {
    server.registerTool(`jenkins_${name}_${pipeline ? "pipeline" : "job"}`, {
      description: `${name === "create" ? "Create" : "Modify"} a Jenkins ${pipeline ? "pipeline" : "job"} using config.xml and supported Jenkins REST APIs.`,
      inputSchema: { ...serverInput, xml: z.string().min(1).max(maxXmlBytes) }
    }, async ({ server: serverId, job, xml }) => {
      const result = await invoke(
        `jenkins_${name}_${pipeline ? "pipeline" : "job"}`,
        "write",
        serverId,
        job,
        async (jenkinsServer, credential) => {
          checkXml(xml);
          await dependencies.jenkins[name](jenkinsServer, credential, job, xml);
          return { ok: true, operation: name, job };
        }
      );
      return result;
    });
  };
  mutation("create", false);
  mutation("update", false);
  mutation("create", true);
  mutation("update", true);

  return server;
}
