import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { AuthorizationError } from "../errors.js";
import type { JenkinsServerConfig } from "../config/schema.js";

function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const a = parts[0]!;
  const b = parts[1]!;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
    || (a === 172 && b !== undefined && b >= 16 && b <= 31)
    || (a === 192 && b === 168) || (a === 100 && b !== undefined && b >= 64 && b <= 127)
    || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function ipv6Groups(address: string): number[] | undefined {
  let input = address.toLowerCase();
  const finalColon = input.lastIndexOf(":");
  const dottedTail = input.slice(finalColon + 1);
  if (dottedTail.includes(".")) {
    if (isIP(dottedTail) !== 4) return undefined;
    const octets = dottedTail.split(".").map(Number);
    input = `${input.slice(0, finalColon + 1)}${((octets[0]! << 8) | octets[1]!).toString(16)}:${((octets[2]! << 8) | octets[3]!).toString(16)}`;
  }

  const compressed = input.split("::");
  if (compressed.length > 2) return undefined;
  const parse = (side: string) => side
    ? side.split(":").map((group) => {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return Number.NaN;
      return Number.parseInt(group, 16);
    })
    : [];
  const left = parse(compressed[0]!);
  const right = parse(compressed[1] ?? "");
  if ([...left, ...right].some((group) => !Number.isInteger(group))) return undefined;
  if (compressed.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return undefined;
    return [...left, ...Array<number>(missing).fill(0), ...right];
  }
  return left.length === 8 ? left : undefined;
}

function mappedIpv4(address: string): string | undefined {
  const groups = ipv6Groups(address);
  if (!groups || groups.length !== 8) return undefined;
  if (groups.slice(0, 5).some((group) => group !== 0) || groups[5] !== 0xffff) return undefined;
  return [
    groups[6]! >> 8,
    groups[6]! & 0xff,
    groups[7]! >> 8,
    groups[7]! & 0xff
  ].join(".");
}

export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) return isPrivateIpv4(address);
  if (isIP(address) === 6) {
    const ipv4 = mappedIpv4(address);
    if (ipv4) return isPrivateIpv4(ipv4);
  }
  const normalized = address.toLowerCase();
  return normalized === "::" || normalized === "::1"
    || normalized.startsWith("fc") || normalized.startsWith("fd")
    || /^fe[89ab]/.test(normalized)
    || normalized.startsWith("ff") || normalized.startsWith("2001:db8:");
}

export function canonicalOrigin(input: string): string {
  const url = new URL(input);
  return url.origin;
}

export async function assertAllowedJenkinsOrigin(
  configured: JenkinsServerConfig,
  resolve: typeof lookup = lookup
): Promise<Array<{ address: string; family: number }>> {
  const url = new URL(configured.baseUrl);
  if (!["http:", "https:"].includes(url.protocol)) throw new AuthorizationError("Unsupported Jenkins origin");
  const direct = isIP(url.hostname.replace(/^\[|\]$/g, ""));
  const addresses = direct
    ? [{ address: url.hostname.replace(/^\[|\]$/g, ""), family: direct }]
    : await resolve(url.hostname, { all: true });
  if (addresses.length === 0) throw new AuthorizationError("Jenkins origin could not be resolved");
  if (!configured.allowPrivateNetwork && addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new AuthorizationError("Private or special-purpose Jenkins addresses are blocked");
  }
  return addresses.map(({ address, family }) => ({ address, family }));
}

export function getAllowedServer(
  servers: ReadonlyMap<string, JenkinsServerConfig>,
  serverId: string
): JenkinsServerConfig {
  const server = servers.get(serverId);
  if (!server) throw new AuthorizationError("Unknown Jenkins server");
  return server;
}
