import { describe, expect, it } from "vitest";
import { Response } from "undici";
import {
  readBoundedResponseText,
  ResponseBodyLimitError
} from "../../src/http/response-body.js";

describe("bounded response body reader", () => {
  it("accepts a body exactly at the byte boundary", async () => {
    await expect(readBoundedResponseText(new Response("hello"), 5)).resolves.toBe("hello");
  });

  it("rejects an oversized declared body without reading it", async () => {
    const response = new Response("hello", { headers: { "content-length": "6" } });
    await expect(readBoundedResponseText(response, 5)).rejects.toMatchObject({
      reason: "too-large"
    });
    expect(response.body?.locked).toBe(false);
  });

  it.each(["-1", "1.5", "12, 12", "not-a-number", "9007199254740992"])(
    "rejects malformed Content-Length %s",
    async (contentLength) => {
      const response = new Response("x", { headers: { "content-length": contentLength } });
      await expect(readBoundedResponseText(response, 10)).rejects.toBeInstanceOf(
        ResponseBodyLimitError
      );
    }
  );

  it("bounds chunked responses and cancels the stream on exceedance", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(Buffer.from("abcd"));
      },
      cancel() {
        cancelled = true;
      }
    });
    await expect(
      readBoundedResponseText(new Response(stream), 3)
    ).rejects.toMatchObject({ reason: "too-large" });
    expect(cancelled).toBe(true);
  });
});
