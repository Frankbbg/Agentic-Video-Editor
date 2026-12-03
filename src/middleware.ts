import { NextResponse, type NextRequest } from "next/server";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type BucketConfig = { maxTokens: number; refillPerSec: number };

const RATE_BUCKETS: Record<string, BucketConfig> = {
  chat: { maxTokens: 20, refillPerSec: 0.5 },
  export: { maxTokens: 8, refillPerSec: 0.2 },
  upload: { maxTokens: 30, refillPerSec: 1 },
  default: { maxTokens: 120, refillPerSec: 4 },
};

const buckets = new Map<string, { tokens: number; updatedAt: number }>();

function classifyBucket(pathname: string): string {
  if (pathname.startsWith("/api/chat")) return "chat";
  if (pathname.startsWith("/api/export")) return "export";
  if (pathname.startsWith("/api/media/upload")) return "upload";
  return "default";
}

function consumeToken(clientKey: string, bucketName: string): { allowed: boolean; retryAfterSec: number } {
  const cfg = RATE_BUCKETS[bucketName] ?? RATE_BUCKETS.default;
  const key = `${clientKey}:${bucketName}`;
  const now = Date.now();
  const prev = buckets.get(key) ?? { tokens: cfg.maxTokens, updatedAt: now };
  const elapsedSec = Math.max(0, (now - prev.updatedAt) / 1000);
  const replenished = Math.min(cfg.maxTokens, prev.tokens + elapsedSec * cfg.refillPerSec);

  if (buckets.size > 2000) {
    buckets.clear();
  }

  if (replenished < 1) {
    buckets.set(key, { tokens: replenished, updatedAt: now });
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil((1 - replenished) / cfg.refillPerSec)),
    };
  }

  buckets.set(key, { tokens: replenished - 1, updatedAt: now });
  return { allowed: true, retryAfterSec: 0 };
}

function isSameOriginMutation(req: NextRequest): boolean {
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin" && secFetchSite !== "none") {
    return false;
  }

  const origin = req.headers.get("origin");
  if (!origin) {
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  const expectedHost = (
    req.headers.get("x-forwarded-host") ??
    req.headers.get("host") ??
    req.nextUrl.host
  )
    .split(",")[0]
    .trim()
    .toLowerCase();

  return Boolean(expectedHost) && originHost === expectedHost;
}

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (!pathname.startsWith("/api/")) {
    return NextResponse.next();
  }

  if (MUTATING_METHODS.has(req.method)) {
    if (!isSameOriginMutation(req)) {
      return NextResponse.json(
        {
          error: "Cross-origin state-changing request rejected.",
          code: "CSRF_ORIGIN_MISMATCH",
        },
        { status: 403 },
      );
    }

    const clientIp =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "local";
    const bucketName = classifyBucket(pathname);
    const rate = consumeToken(clientIp, bucketName);
    if (!rate.allowed) {
      return NextResponse.json(
        {
          error: "Too many requests. Please slow down and try again.",
          code: "RATE_LIMITED",
        },
        {
          status: 429,
          headers: { "Retry-After": String(rate.retryAfterSec) },
        },
      );
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/api/:path*"],
};
