import type { Response } from "undici";

export type ResponseBodyLimitReason = "invalid-content-length" | "too-large";

export class ResponseBodyLimitError extends Error {
  constructor(readonly reason: ResponseBodyLimitReason) {
    super(reason === "too-large" ? "Response body is too large" : "Response Content-Length is invalid");
    this.name = "ResponseBodyLimitError";
  }
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel("Response body rejected");
  } catch {
    // The body may already have been consumed or cancelled by the transport.
  }
}

function declaredLength(response: Response, maxBytes: number): number | undefined {
  const value = response.headers.get("content-length");
  if (value === null) return undefined;
  if (!/^(0|[1-9]\d*)$/.test(value)) throw new ResponseBodyLimitError("invalid-content-length");
  const length = Number(value);
  if (!Number.isSafeInteger(length)) throw new ResponseBodyLimitError("invalid-content-length");
  if (length > maxBytes) throw new ResponseBodyLimitError("too-large");
  return length;
}

export async function readBoundedResponseBody(response: Response, maxBytes: number): Promise<Buffer> {
  try {
    declaredLength(response, maxBytes);
  } catch (error) {
    await cancelBody(response);
    throw error;
  }

  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = Buffer.from(value);
      total += chunk.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel("Response body limit exceeded");
        } catch {
          // Preserve the size-limit error even if transport cancellation fails.
        }
        throw new ResponseBodyLimitError("too-large");
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks, total);
  } finally {
    reader.releaseLock();
  }
}

export async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string> {
  return (await readBoundedResponseBody(response, maxBytes)).toString("utf8");
}

export async function readBoundedResponseJson<T>(response: Response, maxBytes: number): Promise<T> {
  return JSON.parse(await readBoundedResponseText(response, maxBytes)) as T;
}
