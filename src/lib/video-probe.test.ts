import { describe, expect, it } from "vitest";
import { parseFfprobeJson } from "@/lib/video-probe";

describe("parseFfprobeJson", () => {
  it("reads format duration and first video stream size", () => {
    const r = parseFfprobeJson({
      streams: [{ codec_type: "video", width: 1280, height: 720 }],
      format: { duration: "12.5", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    });
    expect(r).toEqual({
      durationSec: 12.5,
      width: 1280,
      height: 720,
      hasAudio: false,
      mediaType: "video",
    });
  });

  it("supports legacy stream objects without codec_type", () => {
    const r = parseFfprobeJson({
      streams: [{ width: 1280, height: 720 }],
      format: { duration: "12.5" },
    });
    expect(r).toEqual({
      durationSec: 12.5,
      width: 1280,
      height: 720,
      hasAudio: false,
      mediaType: "video",
    });
  });

  it("uses stream duration when format duration missing", () => {
    const r = parseFfprobeJson({
      streams: [{ codec_type: "video", width: 640, height: 480, duration: "3.25" }],
      format: {},
    });
    expect(r).toEqual({
      durationSec: 3.25,
      width: 640,
      height: 480,
      hasAudio: false,
      mediaType: "video",
    });
  });

  it("extracts full video + audio metadata including fractional fps and sample rate", () => {
    const r = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1920,
          height: 1080,
          avg_frame_rate: "30000/1001",
          r_frame_rate: "30000/1001",
        },
        {
          codec_type: "audio",
          sample_rate: "48000",
          duration: "15.2",
        },
      ],
      format: { duration: "15.2", format_name: "mov,mp4,m4a,3gp,3g2,mj2" },
    });
    expect(r).toEqual({
      durationSec: 15.2,
      width: 1920,
      height: 1080,
      hasAudio: true,
      fps: 29.97,
      audioSampleRate: 48000,
      mediaType: "video",
    });
  });

  it("parses integer fractional fps and falls back from 0/0 avg_frame_rate to r_frame_rate", () => {
    const direct = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1280,
          height: 720,
          avg_frame_rate: "30/1",
        },
      ],
      format: { duration: "4.0" },
    });
    expect(direct.fps).toBe(30);

    const fallback = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1280,
          height: 720,
          avg_frame_rate: "0/0",
          r_frame_rate: "60000/1001",
        },
      ],
      format: { duration: "4.0" },
    });
    expect(fallback.fps).toBe(59.94);

    const invalidBoth = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1280,
          height: 720,
          avg_frame_rate: "0/0",
          r_frame_rate: "0/0",
        },
      ],
      format: { duration: "4.0" },
    });
    expect(invalidBoth.fps).toBeUndefined();
  });

  it("detects rotation from tags.rotate and side_data_list", () => {
    const fromTag = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1920,
          height: 1080,
          tags: { rotate: "90" },
        },
      ],
      format: { duration: "5.0" },
    });
    expect(fromTag.rotation).toBe(90);

    const fromSideData = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1920,
          height: 1080,
          side_data_list: [
            { side_data_type: "Display Matrix", rotation: -90 },
          ],
        },
      ],
      format: { duration: "5.0" },
    });
    expect(fromSideData.rotation).toBe(-90);

    const zeroRotation = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1920,
          height: 1080,
          tags: { rotate: "0" },
          side_data_list: [{ side_data_type: "Display Matrix", rotation: 0 }],
        },
      ],
      format: { duration: "5.0" },
    });
    expect(zeroRotation.rotation).toBeUndefined();
  });

  it("detects audio-only files", () => {
    const r = parseFfprobeJson({
      streams: [
        {
          codec_type: "audio",
          sample_rate: "44100",
          duration: "42.5",
        },
      ],
      format: { duration: "42.5", format_name: "mp3" },
    });
    expect(r).toEqual({
      durationSec: 42.5,
      hasAudio: true,
      audioSampleRate: 44100,
      mediaType: "audio",
    });
  });

  it("detects silent video (hasAudio: false)", () => {
    const r = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 1280,
          height: 720,
          avg_frame_rate: "24/1",
        },
      ],
      format: { duration: "9.0", format_name: "matroska,webm" },
    });
    expect(r).toEqual({
      durationSec: 9,
      width: 1280,
      height: 720,
      hasAudio: false,
      fps: 24,
      mediaType: "video",
    });
  });

  it("detects image formats and single-frame stills", () => {
    for (const fmt of ["image2", "png_pipe", "jpeg_pipe", "webp_pipe"]) {
      const r = parseFfprobeJson({
        streams: [
          {
            codec_type: "video",
            width: 1024,
            height: 768,
            avg_frame_rate: "0/0",
            r_frame_rate: "25/1",
          },
        ],
        format: { format_name: fmt },
      });
      expect(r).toEqual({
        width: 1024,
        height: 768,
        hasAudio: false,
        mediaType: "image",
      });
    }

    const singleFrame = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 800,
          height: 600,
          avg_frame_rate: "0/0",
          r_frame_rate: "0/0",
        },
      ],
      format: {},
    });
    expect(singleFrame).toEqual({
      width: 800,
      height: 600,
      hasAudio: false,
      mediaType: "image",
    });
  });

  it("ignores zero and negative numbers (n <= 0)", () => {
    const zeroDur = parseFfprobeJson({
      streams: [],
      format: { duration: "0" },
    });
    expect(zeroDur).toEqual({});

    const negDur = parseFfprobeJson({
      streams: [],
      format: { duration: "-12.5" },
    });
    expect(negDur).toEqual({});

    const zeroFields = parseFfprobeJson({
      streams: [
        {
          codec_type: "video",
          width: 0,
          height: -720,
          duration: "0",
          avg_frame_rate: "0/1",
          r_frame_rate: "-30/1",
        },
        {
          codec_type: "audio",
          sample_rate: "0",
          duration: "-1",
        },
      ],
      format: { duration: "0", format_name: "mp4" },
    });
    expect(zeroFields).toEqual({
      hasAudio: true,
      mediaType: "video",
    });
  });

  it("ignores invalid duration strings", () => {
    const r = parseFfprobeJson({
      streams: [],
      format: { duration: "N/A" },
    });
    expect(r).toEqual({});
  });

  it("handles empty input", () => {
    expect(parseFfprobeJson(null)).toEqual({});
    expect(parseFfprobeJson(undefined)).toEqual({});
    expect(parseFfprobeJson("x")).toEqual({});
  });
});
