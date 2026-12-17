import { readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";
import YAML from "yaml";
import { ConfigurationError } from "../errors.js";
import { gatewayConfigSchema, type GatewayConfig } from "./schema.js";

export interface LoadedConfig {
  config: GatewayConfig;
  path: string;
}

export async function loadConfig(
  path = process.env.GATEWAY_CONFIG_PATH ?? "./config/gateway.local.yaml"
): Promise<LoadedConfig> {
  const absolutePath = resolve(path);
  try {
    const fileInfo = await stat(absolutePath);
    if (process.platform !== "win32" && (fileInfo.mode & 0o077) !== 0) {
      throw new ConfigurationError(
        "Gateway configuration must not be group- or world-readable; use chmod 600"
      );
    }
    const source = await readFile(absolutePath, "utf8");
    const parsed = YAML.parse(source) as unknown;
    const result = gatewayConfigSchema.safeParse(parsed);
    if (!result.success) {
      throw new ConfigurationError(
        `Invalid gateway configuration: ${result.error.issues
          .map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`)
          .join("; ")}`
      );
    }
    return { config: result.data, path: absolutePath };
  } catch (error) {
    if (error instanceof ConfigurationError) throw error;
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      throw new ConfigurationError(`Gateway configuration not found: ${absolutePath}`);
    }
    throw new ConfigurationError("Gateway configuration could not be loaded");
  }
}
