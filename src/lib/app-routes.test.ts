import { describe, expect, it } from "vitest";
import { APP_ROUTES } from "@/lib/app-routes";

describe("APP_ROUTES", () => {
  it("export page path is /export (header regression guard)", () => {
    expect(APP_ROUTES.exportPage).toBe("/export");
  });
});
