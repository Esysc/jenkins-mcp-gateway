import type { JenkinsCredential } from "../credentials/provider.js";
import { fetch, Headers, type Dispatcher } from "undici";
import { readBoundedResponseBody, readBoundedResponseJson } from "../http/response-body.js";

export interface JenkinsCrumb {
  field: string;
  value: string;
}

export const MAX_CRUMB_RESPONSE_BYTES = 64 * 1024;

export async function getCrumb(
  baseUrl: URL,
  credential: JenkinsCredential,
  timeoutMs: number,
  dispatcher: Dispatcher
): Promise<JenkinsCrumb | undefined> {
  const headers = new Headers({
    Accept: "application/json",
    Authorization: `Basic ${Buffer.from(`${credential.username}:${credential.secret}`).toString("base64")}`
  });
  const response = await fetch(new URL("crumbIssuer/api/json", baseUrl), {
    method: "GET",
    headers,
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs),
    dispatcher
  });
  if (response.status === 404 || !response.ok) {
    await readBoundedResponseBody(response, MAX_CRUMB_RESPONSE_BYTES);
    return undefined;
  }
  const body = await readBoundedResponseJson<{ crumbRequestField?: unknown; crumb?: unknown }>(
    response,
    MAX_CRUMB_RESPONSE_BYTES
  );
  if (typeof body.crumbRequestField !== "string" || typeof body.crumb !== "string") return undefined;
  return { field: body.crumbRequestField, value: body.crumb };
}
