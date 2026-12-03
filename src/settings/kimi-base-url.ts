const ALLOWED_HOSTS = new Set([
  "api.moonshot.ai",
  "api.moonshot.cn",
  "api-cn.moonshot.cn",
]);

export const KIMI_BASE_URL_PRESETS = [
  { id: "global", label: "Global (api.moonshot.ai)", url: "https://api.moonshot.ai/v1" },
  { id: "cn", label: "Mainland China (api.moonshot.cn)", url: "https://api.moonshot.cn/v1" },
] as const;

function isProbablyIpHostname(host: string): boolean {
  if (host.includes(":")) return true;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
}

/**
 * Normalize and validate Kimi / Moonshot OpenAI-compatible base URL.
 * Allowlist + standard HTTPS port enforcement prevents SSRF via custom base URL settings.
 */
export function assertKimiBaseUrl(raw: string): string {
  const trimmed = raw.trim();
  let u: URL;
  try {
    u = new URL(trimmed);
  } catch {
    throw new Error("Invalid Kimi base URL");
  }
  if (u.protocol !== "https:") {
    throw new Error("Kimi base URL must use https");
  }
  if (u.port && u.port !== "443") {
    throw new Error("Kimi base URL must use the default HTTPS port (443)");
  }
  if (u.username || u.password) {
    throw new Error("Credentials are not allowed in Kimi base URL");
  }
  const host = u.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local")
  ) {
    throw new Error("Kimi base URL host is not allowed");
  }
  if (isProbablyIpHostname(host)) {
    throw new Error("Kimi base URL must use a hostname, not an IP address");
  }
  if (!ALLOWED_HOSTS.has(host)) {
    throw new Error(
      `Kimi base URL host must be one of: ${[...ALLOWED_HOSTS].join(", ")}`,
    );
  }
  const pathname = u.pathname.replace(/\/+$/, "") || "";
  const base = `${u.origin}${pathname}`;
  return base.replace(/\/+$/, "");
}
