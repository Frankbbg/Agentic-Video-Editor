import type { ExportFormat } from "@/render/export-format";

export type RenderJobStatus = "queued" | "running" | "completed" | "failed";

export type RenderJob = {
  id: string;
  status: RenderJobStatus;
  createdAt: string;
  updatedAt: string;
  outputFilename: string;
  outputFormat?: ExportFormat;
  outputPath?: string;
  error?: string;
  ffmpegArgs?: string[];
};
