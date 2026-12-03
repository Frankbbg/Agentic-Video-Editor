import { describe, expect, it } from "vitest";
import { assertKimiBaseUrl } from "@/settings/kimi-base-url";

describe("assertKimiBaseUrl", () => {
  it("normalizes global and China Moonshot URLs", () => {
    expect(assertKimiBaseUrl("https://api.moonshot.ai/v1")).toBe(
      "https://api.moonshot.ai/v1",
    );
    expect(assertKimiBaseUrl("https://api.moonshot.cn/v1")).toBe(
      "https://api.moonshot.cn/v1",
    );
  });

  it("strips trailing slashes", () => {
    expect(assertKimiBaseUrl("https://api.moonshot.ai/v1///")).toBe(
      "https://api.moonshot.ai/v1",
    );
  });

  it("rejects non-https", () => {
    expect(() => assertKimiBaseUrl("http://api.moonshot.cn/v1")).toThrow(
      /https/,
    );
  });

  it("rejects non-443 ports", () => {
    expect(() => assertKimiBaseUrl("https://api.moonshot.cn:8443/v1")).toThrow(
      /443/,
    );
  });

  it("rejects disallowed host", () => {
    expect(() =>
      assertKimiBaseUrl("https://evil.example.com/v1"),
    ).toThrow(/host/);
  });

  it("rejects IP hostnames", () => {
    expect(() => assertKimiBaseUrl("https://127.0.0.1/v1")).toThrow();
  });
});
