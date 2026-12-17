import { buildServer } from "./server.js";

const port = Number.parseInt(process.env.PORT ?? "8080", 10);
const host = process.env.HOST ?? "0.0.0.0";

async function main(): Promise<void> {
  const app = await buildServer();
  await app.listen({ host, port });
  const shutdown = async (signal: string) => {
    app.log.info({ signal }, "shutting down gateway");
    await app.close();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error: unknown) => {
  const safe = error instanceof Error ? { name: error.name, message: error.message } : {};
  console.error(JSON.stringify({ level: "fatal", ...safe, message: "Gateway startup failed" }));
  process.exitCode = 1;
});
