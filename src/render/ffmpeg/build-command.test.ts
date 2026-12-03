import fs from "fs/promises";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ProjectState } from "@/lib/project-types";
import { getMediaDir } from "@/lib/paths";
import {
  buildAtempoFilters,
  buildFfmpegFilterComplexExport,
  toEvenDimension,
} from "@/render/ffmpeg/build-command";

let tmpDataDir = "";
let prevDataDir: string | undefined;
let mediaFileX = "";
let mediaFileY = "";
let mediaFileImgAsMp4 = "";
let mediaFileAudioAsMp4 = "";
let mediaFileSynth = "";

beforeAll(async () => {
  prevDataDir = process.env.DATA_DIR;
  tmpDataDir = await fs.mkdtemp(
    path.join(os.tmpdir(), "video-editor-build-cmd-test-"),
  );
  process.env.DATA_DIR = tmpDataDir;

  const mediaDir = getMediaDir();
  await fs.mkdir(mediaDir, { recursive: true });
  mediaFileX = path.join(mediaDir, "x.mp4");
  mediaFileY = path.join(mediaDir, "y.mp4");
  mediaFileImgAsMp4 = path.join(mediaDir, "still.mp4");
  mediaFileAudioAsMp4 = path.join(mediaDir, "music.mp4");
  mediaFileSynth = path.join(mediaDir, "synth.mp4");
  await fs.writeFile(mediaFileX, Buffer.from("stub-x"));
  await fs.writeFile(mediaFileY, Buffer.from("stub-y"));
  await fs.writeFile(mediaFileImgAsMp4, Buffer.from("stub-img"));
  await fs.writeFile(mediaFileAudioAsMp4, Buffer.from("stub-aud"));
  const { spawnSync } = await import("child_process");
  const gen = spawnSync(
    "ffmpeg",
    [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=2:size=320x240:rate=30",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      mediaFileSynth,
    ],
    { encoding: "utf8" },
  );
  if (gen.status !== 0) {
    const detail =
      gen.stderr?.trim() ||
      gen.error?.message ||
      `ffmpeg exited with status ${String(gen.status)}`;
    throw new Error(`Failed to generate synth test media: ${detail}`);
  }
});

afterAll(async () => {
  if (prevDataDir === undefined) {
    delete process.env.DATA_DIR;
  } else {
    process.env.DATA_DIR = prevDataDir;
  }
  if (tmpDataDir) {
    await fs.rm(tmpDataDir, { recursive: true, force: true });
  }
});

function getFilterComplex(args: string[]): string {
  const idx = args.indexOf("-filter_complex");
  expect(idx).toBeGreaterThanOrEqual(0);
  return args[idx + 1] ?? "";
}

function getInputPaths(args: string[]): string[] {
  const inputs: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "-i" && i + 1 < args.length) {
      inputs.push(args[i + 1]);
    }
  }
  return inputs;
}

function projectWithV1Clip(
  overrides?: Partial<ProjectState>,
): ProjectState {
  return {
    id: "p",
    name: "T",
    assets: [
      {
        id: "a1",
        filename: "x.mp4",
        storagePath: mediaFileX,
      },
    ],
    tracks: [
      {
        id: "v1",
        type: "video",
        label: "V1",
        clips: [
          {
            id: "c1",
            assetId: "a1",
            trackId: "v1",
            startSec: 0,
            durationSec: 10,
          },
        ],
      },
    ],
    playheadSec: 0,
    clipMetadata: {},
    ...overrides,
  };
}

describe("toEvenDimension", () => {
  it("rounds down to even integers with minimum 2", () => {
    expect(toEvenDimension(1280, 1280)).toBe(1280);
    expect(toEvenDimension(1281, 1280)).toBe(1280);
    expect(toEvenDimension(721, 720)).toBe(720);
    expect(toEvenDimension(641.9, 1280)).toBe(640);
    expect(toEvenDimension(3, 1280)).toBe(2);
    expect(toEvenDimension(undefined, 720)).toBe(720);
  });
});

describe("buildAtempoFilters", () => {
  it("chains atempo filters across [0.25, 4.0]", () => {
    expect(buildAtempoFilters(1)).toEqual([]);
    expect(buildAtempoFilters(4)).toEqual(["atempo=2.0", "atempo=2.0"]);
    expect(buildAtempoFilters(0.25)).toEqual(["atempo=0.5", "atempo=0.5"]);
  });
});

describe("buildFfmpegFilterComplexExport", () => {
  it("builds black canvas overlay graph for one clip", async () => {
    const project = projectWithV1Clip();
    const { args } = await buildFfmpegFilterComplexExport(
      project,
      "/tmp/test-out.mp4",
      { width: 640, height: 360, fps: 24, crf: 20, preset: "fast" },
    );
    expect(args[0]).toBe("-y");
    const fc = getFilterComplex(args);
    expect(fc).toContain("color=c=black:s=640x360:r=24:d=10");
    expect(fc).toContain("overlay=0:0:eof_action=pass");
    expect(fc).toContain("scale=640:360:force_original_aspect_ratio=decrease");
    expect(fc).toContain("setpts=PTS-STARTPTS+0/TB");
    expect(fc).toContain("amix=inputs=2");
    expect(fc).toContain("adelay=0|0");
    const joined = args.join(" ");
    expect(joined).toContain("-preset");
    expect(joined).toContain("fast");
    expect(joined).toContain("-crf");
    expect(joined).toContain("20");
  });

  it("uses VP9+Opus for webm", async () => {
    const { args } = await buildFfmpegFilterComplexExport(
      projectWithV1Clip(),
      "/tmp/o.webm",
      { format: "webm" },
    );
    const joined = args.join(" ");
    expect(joined).toContain("libvpx-vp9");
    expect(joined).not.toContain("+faststart");
  });

  it("throws when no visible video clips", async () => {
    const project: ProjectState = {
      id: "p",
      name: "T",
      assets: [],
      tracks: [{ id: "v1", type: "video", label: "V1", clips: [] }],
      playheadSec: 0,
    };
    await expect(
      buildFfmpegFilterComplexExport(project, "/tmp/o.mp4"),
    ).rejects.toThrow(/No clips on V1/);
  });

  it("positions delayed clips on the timeline (gaps stay black)", async () => {
    const project = projectWithV1Clip({
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            {
              id: "c1",
              assetId: "a1",
              trackId: "v1",
              startSec: 5,
              durationSec: 4,
            },
          ],
        },
      ],
    });
    const fc = getFilterComplex(
      (await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4")).args,
    );
    expect(fc).toContain("color=c=black:s=1280x720:r=30:d=9");
    expect(fc).toContain("setpts=PTS-STARTPTS+5/TB");
    expect(fc).toContain("adelay=5000|5000");
  });

  it("overlays V2 above V1", async () => {
    const project = projectWithV1Clip({
      assets: [
        { id: "a1", filename: "x.mp4", storagePath: mediaFileX, hasAudio: true },
        { id: "a2", filename: "y.mp4", storagePath: mediaFileY, hasAudio: false },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            {
              id: "c1",
              assetId: "a1",
              trackId: "v1",
              startSec: 0,
              durationSec: 6,
            },
          ],
        },
        {
          id: "v2",
          type: "video",
          label: "V2",
          clips: [
            {
              id: "c2",
              assetId: "a2",
              trackId: "v2",
              startSec: 2,
              durationSec: 3,
            },
          ],
        },
      ],
    });
    const fc = getFilterComplex(
      (await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4")).args,
    );
    expect(fc.match(/overlay=/g)?.length).toBeGreaterThanOrEqual(2);
    expect(fc).toContain("setpts=PTS-STARTPTS+2/TB");
  });

  it("mixes A1 audio via adelay and amix", async () => {
    const project = projectWithV1Clip({
      assets: [
        { id: "a1", filename: "x.mp4", storagePath: mediaFileX, hasAudio: true },
        {
          id: "aud",
          filename: "music.mp4",
          storagePath: mediaFileSynth,
          mediaType: "audio",
          hasAudio: true,
        },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            {
              id: "c1",
              assetId: "a1",
              trackId: "v1",
              startSec: 0,
              durationSec: 5,
            },
          ],
        },
        {
          id: "a1",
          type: "audio",
          label: "A1",
          clips: [
            {
              id: "ac1",
              assetId: "aud",
              trackId: "a1",
              startSec: 1,
              durationSec: 4,
            },
          ],
        },
      ],
    });
    const fc = getFilterComplex(
      (await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4")).args,
    );
    expect(fc).toContain("adelay=1000|1000");
    expect(fc).toContain("amix=inputs=3");
  });

  it("applies fade, drawtext, subtitles, loudnorm, and transform", async () => {
    const project = projectWithV1Clip({
      clipMetadata: {
        c1: {
          fadeInSec: 0.5,
          fadeOutSec: 0.25,
          normalizeLufs: -16,
          textOverlay: {
            text: "Hello: world",
            startSec: 0,
            endSec: 3,
            x: "center",
            y: "bottom",
            fontSize: 40,
            color: "#ffcc00",
          },
          subtitles: "1\n00:00:01,000 --> 00:00:03,000\nTest caption",
          transform: {
            scale: 0.5,
            x: 100,
            y: 80,
            rotation: 15,
            opacity: 0.8,
          },
        },
      },
    });
    const fc = getFilterComplex(
      (
        await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4", {
          workDir: tmpDataDir,
        })
      ).args,
    );
    expect(fc).toContain("fade=t=in:st=0:d=0.5");
    expect(fc).toContain("fade=t=out:");
    expect(fc).toContain("drawtext=text=");
    expect(fc).toContain("subtitles=");
    expect(fc).toContain("loudnorm=I=-16");
    expect(fc).toContain("colorchannelmixer=aa=0.8");
    expect(fc).toContain("rotate=");
  });

  it("uses xfade for crossfade transitions on the same track", async () => {
    const project = projectWithV1Clip({
      assets: [
        { id: "a1", filename: "x.mp4", storagePath: mediaFileX, hasAudio: true },
        { id: "a2", filename: "y.mp4", storagePath: mediaFileY, hasAudio: true },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            {
              id: "c1",
              assetId: "a1",
              trackId: "v1",
              startSec: 0,
              durationSec: 4,
            },
            {
              id: "c2",
              assetId: "a2",
              trackId: "v1",
              startSec: 4,
              durationSec: 4,
            },
          ],
        },
      ],
      transitions: [
        {
          id: "t1",
          fromClipId: "c1",
          toClipId: "c2",
          type: "crossfade",
          durationSec: 0.5,
        },
      ],
    });
    const fc = getFilterComplex(
      (await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4")).args,
    );
    expect(fc).toContain("xfade=transition=fade");
    expect(fc).toContain("acrossfade=d=0.5");
  });

  it("loops image inputs with -loop 1", async () => {
    const project = projectWithV1Clip({
      assets: [
        {
          id: "img",
          filename: "still.mp4",
          storagePath: mediaFileImgAsMp4,
          mediaType: "image",
        },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            {
              id: "c1",
              assetId: "img",
              trackId: "v1",
              startSec: 0,
              durationSec: 3,
            },
          ],
        },
      ],
    });
    const { args } = await buildFfmpegFilterComplexExport(
      project,
      "/tmp/o.mp4",
    );
    expect(args).toContain("-loop");
    expect(args).toContain("1");
    expect(getFilterComplex(args)).toContain("[0:v]trim=start=0");
  });

  it("skips hidden tracks", async () => {
    const project = projectWithV1Clip({
      assets: [
        { id: "a1", filename: "x.mp4", storagePath: mediaFileX },
        { id: "a2", filename: "y.mp4", storagePath: mediaFileY },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            {
              id: "c1",
              assetId: "a1",
              trackId: "v1",
              startSec: 0,
              durationSec: 5,
            },
          ],
        },
        {
          id: "v2",
          type: "video",
          label: "V2",
          hidden: true,
          clips: [
            {
              id: "c2",
              assetId: "a2",
              trackId: "v2",
              startSec: 0,
              durationSec: 5,
            },
          ],
        },
      ],
    });
    const inputs = getInputPaths(
      (await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4")).args,
    );
    expect(inputs).toEqual([mediaFileX]);
  });

  it("skips muted clip audio in amix but keeps silent base", async () => {
    const fcMuted = getFilterComplex(
      (
        await buildFfmpegFilterComplexExport(
          projectWithV1Clip({
            assets: [
              {
                id: "a1",
                filename: "x.mp4",
                storagePath: mediaFileX,
                hasAudio: true,
              },
            ],
            clipMetadata: { c1: { muted: true } },
          }),
          "/tmp/o.mp4",
        )
      ).args,
    );
    expect(fcMuted).not.toContain("[0:a]");
    expect(fcMuted).toContain("[amix0]asetpts=PTS-STARTPTS[outa]");

    const fcNoAudio = getFilterComplex(
      (
        await buildFfmpegFilterComplexExport(
          projectWithV1Clip({
            assets: [
              {
                id: "a1",
                filename: "x.mp4",
                storagePath: mediaFileX,
                hasAudio: false,
              },
            ],
          }),
          "/tmp/o.mp4",
        )
      ).args,
    );
    expect(fcNoAudio).not.toContain("[0:a]");
  });

  it("deduplicates identical video inputs", async () => {
    const project = projectWithV1Clip({
      assets: [
        { id: "a1", filename: "x.mp4", storagePath: mediaFileX, hasAudio: true },
        { id: "a2", filename: "y.mp4", storagePath: mediaFileY, hasAudio: true },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            { id: "c1", assetId: "a1", trackId: "v1", startSec: 0, durationSec: 3 },
            { id: "c2", assetId: "a2", trackId: "v1", startSec: 3, durationSec: 2 },
            { id: "c3", assetId: "a1", trackId: "v1", startSec: 5, durationSec: 3 },
          ],
        },
      ],
    });
    const inputs = getInputPaths(
      (await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4")).args,
    );
    expect(inputs).toEqual([mediaFileX, mediaFileY]);
  });

  it("defaults output size from aspectRatio when width/height omitted", async () => {
    const vert = getFilterComplex(
      (
        await buildFfmpegFilterComplexExport(
          { ...projectWithV1Clip(), aspectRatio: "9:16" },
          "/tmp/o.mp4",
        )
      ).args,
    );
    expect(vert).toContain("color=c=black:s=720x1280");
  });

  it("burns styled captions with drawtext instead of the subtitles filter", async () => {
    const project = projectWithV1Clip({
      clipMetadata: {
        c1: {
          captionStyle: "bold-center",
          subtitleCues: [
            { startSec: 1, endSec: 3, text: "Big line" },
          ],
        },
      },
    });
    const fc = getFilterComplex(
      (
        await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4", {
          workDir: tmpDataDir,
        })
      ).args,
    );
    expect(fc).toContain("fontsize=52");
    expect(fc).toContain("Big line");
    expect(fc).not.toContain("subtitles=");
  });

  it("ducks a music clip under speech after the timeline delay", async () => {
    const project = projectWithV1Clip({
      assets: [
        {
          id: "a1",
          filename: "x.mp4",
          storagePath: mediaFileX,
          hasAudio: true,
        },
        {
          id: "aud",
          filename: "music.mp4",
          storagePath: mediaFileAudioAsMp4,
          hasAudio: true,
          mediaType: "audio",
        },
      ],
      tracks: [
        {
          id: "v1",
          type: "video",
          label: "V1",
          clips: [
            {
              id: "c1",
              assetId: "a1",
              trackId: "v1",
              startSec: 0,
              durationSec: 4,
            },
          ],
        },
        {
          id: "a1",
          type: "audio",
          label: "A1",
          clips: [
            {
              id: "music",
              assetId: "aud",
              trackId: "a1",
              startSec: 0,
              durationSec: 4,
            },
          ],
        },
      ],
      clipMetadata: {
        music: { duckUnderSpeechDb: 12 },
      },
    });
    const fc = getFilterComplex(
      (await buildFfmpegFilterComplexExport(project, "/tmp/o.mp4")).args,
    );
    expect(fc).toContain("between(t,0,4)");
    expect(fc).toContain("eval=frame");
    expect(fc).toContain("0.251189");
  });
});

describe("ffmpeg smoke export", () => {
  it("runs a minimal synthetic export in a temp dir", async () => {
    const smokeDir = await fs.mkdtemp(
      path.join(os.tmpdir(), "ve-ai-ffmpeg-smoke-"),
    );
    const outPath = path.join(smokeDir, "out.mp4");
    const { args } = await buildFfmpegFilterComplexExport(
      projectWithV1Clip({
        assets: [
          {
            id: "a1",
            filename: "synth.mp4",
            storagePath: mediaFileSynth,
            hasAudio: true,
          },
        ],
        tracks: [
          {
            id: "v1",
            type: "video",
            label: "V1",
            clips: [
              {
                id: "c1",
                assetId: "a1",
                trackId: "v1",
                startSec: 0,
                durationSec: 1,
              },
            ],
          },
        ],
      }),
      outPath,
      { width: 320, height: 240, fps: 15, workDir: smokeDir },
    );
    const { spawnSync } = await import("child_process");
    const run = spawnSync("ffmpeg", args, { encoding: "utf8" });
    if (run.status !== 0) {
      console.error(run.stderr);
    }
    expect(run.status).toBe(0);
    const st = await fs.stat(outPath);
    expect(st.size).toBeGreaterThan(0);
    await fs.rm(smokeDir, { recursive: true, force: true });
  });
});