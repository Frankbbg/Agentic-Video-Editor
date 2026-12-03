import { afterEach, describe, expect, it, vi } from "vitest";
import { decryptApiKey, encryptApiKey } from "@/security/encryption";

describe("encryption", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("roundtrips api key payload", () => {
    const plain = "sk-test-12345";
    const enc = encryptApiKey(plain);
    expect(enc).not.toContain(plain);
    expect(decryptApiKey(enc)).toBe(plain);
  });

  it("requires API_KEY_ENCRYPTION_SECRET in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    delete process.env.API_KEY_ENCRYPTION_SECRET;
    expect(() => encryptApiKey("x")).toThrow(/API_KEY_ENCRYPTION_SECRET/);
  });
});
