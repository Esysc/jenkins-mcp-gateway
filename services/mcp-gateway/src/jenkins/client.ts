import type { JenkinsServerConfig } from "../config/schema.js";
import type { JenkinsCredential } from "../credentials/provider.js";
import { Agent, fetch, Headers, type Response } from "undici";
import type { LookupFunction } from "node:net";
import { CredentialError, GatewayError } from "../errors.js";
import {
  ResponseBodyLimitError,
  readBoundedResponseBody,
  readBoundedResponseJson,
  readBoundedResponseText
} from "../http/response-body.js";
import { assertAllowedJenkinsOrigin } from "./allowlist.js";
import { getCrumb } from "./crumb.js";

export interface JenkinsResponse<T> {
  status: number;
  body: T;
}

export interface JenkinsBuildLog {
  text: string;
  next: string;
  hasMore: boolean;
}

export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function jobPath(job: string): string {
  const segments = job.split("/").filter(Boolean);
  if (!segments.length || segments.some((segment) => segment === "." || segment === "..")) {
    throw new GatewayError("A valid Jenkins job path is required", 422, "INVALID_JOB");
  }
  return segments.map((segment) => `job/${encodeURIComponent(segment)}`).join("/");
}

function checkedServerUrl(server: JenkinsServerConfig): URL {
  const url = new URL(server.baseUrl);
  if (url.username || url.password) throw new CredentialError();
  url.pathname = `${url.pathname.replace(/\/?$/, "/")}`;
  url.search = "";
  url.hash = "";
  return url;
}

export class JenkinsClient {
  constructor(private readonly timeoutMs: number) {}

  private async request(
    server: JenkinsServerConfig,
    credential: JenkinsCredential,
    path: string,
    options: { method: "GET" | "POST"; body?: string; contentType?: string; write?: boolean }
  ): Promise<{ response: Response; dispatcher: Agent }> {
    const addresses = await assertAllowedJenkinsOrigin(server);
    const pinnedLookup = ((...args: Parameters<LookupFunction>) => {
      const options = args[1];
      const callback = args[2];
      const first = addresses[0]!;
      if (typeof options === "object" && options.all) {
        callback(null, addresses.map(({ address, family }) => ({ address, family })));
      } else {
        callback(null, first.address, first.family);
      }
    }) as LookupFunction;
    const dispatcher = new Agent({
      connect: {
        lookup: pinnedLookup,
        ...(server.insecureSkipTlsVerify
          ? { rejectUnauthorized: false }
          : {})
      }
    });
    const base = checkedServerUrl(server);
    const url = new URL(path, base);
    if (
      path.startsWith("/") || path.includes("\\") || url.origin !== base.origin
      || !url.pathname.startsWith(base.pathname)
    ) {
      throw new GatewayError("Jenkins request escaped the configured origin", 403, "ORIGIN_BLOCKED");
    }
    const authorization = `Basic ${Buffer.from(
      `${credential.username}:${credential.secret}`
    ).toString("base64")}`;
    const headers = new Headers({ Authorization: authorization, Accept: "application/json, text/xml, text/plain" });
    if (options.contentType && options.body !== undefined) headers.set("Content-Type", options.contentType);
    try {
      if (options.write) {
        const crumb = await getCrumb(base, credential, this.timeoutMs, dispatcher);
        if (crumb) headers.set(crumb.field, crumb.value);
      }
      const response = await fetch(url, {
        method: options.method,
        headers,
        ...(options.body !== undefined ? { body: options.body } : {}),
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        dispatcher
      });
      if (response.status >= 300 && response.status < 400) {
        await readBoundedResponseBody(response, MAX_RESPONSE_BYTES);
        throw new GatewayError("Jenkins redirects are not allowed", 502, "JENKINS_REDIRECT");
      }
      return { response, dispatcher };
    } catch (error) {
      await dispatcher.close();
      throw error;
    }
  }

  private async requireResponse<T>(
    server: JenkinsServerConfig,
    credential: JenkinsCredential,
    path: string,
    options: { method: "GET" | "POST"; body?: string; contentType?: string; write?: boolean },
    parser: (response: Response) => Promise<T>
  ): Promise<T> {
    try {
      const { response, dispatcher } = await this.request(server, credential, path, options);
      try {
        if (!response.ok) {
          await readBoundedResponseBody(response, MAX_RESPONSE_BYTES);
          if (response.status === 401 || response.status === 403) {
            throw new GatewayError("Jenkins rejected the configured credentials", 502, "JENKINS_AUTH_FAILED");
          }
          if (response.status === 404) throw new GatewayError("Jenkins resource not found", 404, "JENKINS_NOT_FOUND");
          if (response.status === 409) throw new GatewayError("Jenkins resource already exists", 409, "JENKINS_CONFLICT");
          throw new GatewayError(`Jenkins request failed with status ${response.status}`, 502, "JENKINS_ERROR");
        }
        return await parser(response);
      } finally {
        await dispatcher.close();
      }
    } catch (error) {
      if (error instanceof GatewayError) throw error;
      if (error instanceof ResponseBodyLimitError) {
        if (error.reason === "invalid-content-length") {
          throw new GatewayError("Jenkins response has an invalid Content-Length", 502, "JENKINS_INVALID_RESPONSE");
        }
        throw new GatewayError("Jenkins response is too large", 502, "JENKINS_RESPONSE_TOO_LARGE");
      }
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new GatewayError("Jenkins request timed out", 504, "JENKINS_TIMEOUT");
      }
      throw new GatewayError("Jenkins request failed", 502, "JENKINS_UNAVAILABLE");
    }
  }

  status(server: JenkinsServerConfig, credential: JenkinsCredential, job: string): Promise<Record<string, unknown>> {
    return this.requireResponse(server, credential, `${jobPath(job)}/api/json?tree=name,url,color,buildable,inQueue,lastBuild[number,url,result,timestamp,duration,building]`, {
      method: "GET"
    }, (response) => readBoundedResponseJson<Record<string, unknown>>(response, MAX_RESPONSE_BYTES));
  }

  config(server: JenkinsServerConfig, credential: JenkinsCredential, job: string): Promise<string> {
    return this.requireResponse(server, credential, `${jobPath(job)}/config.xml`, {
      method: "GET"
    }, (response) => readBoundedResponseText(response, MAX_RESPONSE_BYTES));
  }

  async log(
    server: JenkinsServerConfig,
    credential: JenkinsCredential,
    job: string,
    build: string,
    start: number
  ): Promise<JenkinsBuildLog> {
    const buildSegment = build === "lastBuild" ? build : String(Number.parseInt(build, 10));
    if (!/^(lastBuild|[1-9]\d*)$/.test(build) || buildSegment === "NaN") {
      throw new GatewayError("Build must be lastBuild or a positive build number", 422, "INVALID_BUILD");
    }
    const suffix = `${jobPath(job)}/${buildSegment}/logText/progressiveText?start=${start}`;
    return this.requireResponse(server, credential, suffix, { method: "GET" }, async (response) => {
      const text = await readBoundedResponseText(response, MAX_RESPONSE_BYTES);
      return {
        text,
        next: response.headers.get("x-text-size") ?? String(start + Buffer.byteLength(text)),
        hasMore: response.headers.get("x-more-data") === "true"
      };
    });
  }

  async create(
    server: JenkinsServerConfig,
    credential: JenkinsCredential,
    job: string,
    xml: string
  ): Promise<void> {
    const segments = job.split("/").filter(Boolean);
    const name = segments.pop();
    if (!name || name === "." || name === "..") {
      throw new GatewayError("A valid Jenkins job path is required", 422, "INVALID_JOB");
    }
    const parent = segments.length ? `${jobPath(segments.join("/"))}/` : "";
    await this.requireResponse(
      server,
      credential,
      `${parent}createItem?name=${encodeURIComponent(name)}`,
      { method: "POST", body: xml, contentType: "application/xml", write: true },
      async (response) => {
        await readBoundedResponseBody(response, MAX_RESPONSE_BYTES);
      }
    );
  }

  async update(
    server: JenkinsServerConfig,
    credential: JenkinsCredential,
    job: string,
    xml: string
  ): Promise<void> {
    await this.requireResponse(
      server,
      credential,
      `${jobPath(job)}/config.xml`,
      { method: "POST", body: xml, contentType: "application/xml", write: true },
      async (response) => {
        await readBoundedResponseBody(response, MAX_RESPONSE_BYTES);
      }
    );
  }
}
