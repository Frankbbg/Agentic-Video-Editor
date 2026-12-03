import type { NextConfig } from "next";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const nextConfig: NextConfig = {
  /** Avoid picking a parent folder lockfile as workspace root on Windows. */
  outputFileTracingRoot: __dirname,
  devIndicators: {
    position: "bottom-right",
  },
};

export default nextConfig;
