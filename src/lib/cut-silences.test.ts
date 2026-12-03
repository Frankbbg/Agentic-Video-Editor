import { describe, expect, it } from "vitest";
import type { ProjectState } from "@/lib/project-types";
import {
  cutSilencesFromClip,
  keepRangesAfterSilences,
} from "@/lib/timeline-mutations";

function projectWithTwoClips(): ProjectState {
  return {
    id: "p",
    name: "t",
    playheadSec: 0,
    assets: [
      {
        id: "a",
        filename: "a.mp4",
        storagePath: "media/a.mp4",
        durationSec: 20,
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
            assetId: "a",
            trackId: "v1",
            startSec: 0,
            durationSec: 10,
            sourceStartSec: 0,
          },
          {
            id: "c2",
            assetId: "a",
            trackId: "v1",
            startSec: 10,
            durationSec: 2,
            sourceStartSec: 0,
          },
        ],
      },
    ],
    clipMetadata: {
      c1: {
        fadeInSec: 0.4,
        fadeOutSec: 0.5,
        subtitleCues: [{ startSec: 0, endSec: 5, text: "Hello there" }],
        subtitles: "1\n00:00:00,000 --> 00:00:05,000\nHello there\n",
      },
    },
    transitions: [
      {
        id: "tr",
        fromClipId: "c1",
        toClipId: "c2",
        type: "crossfade",
        durationSec: 0.4,
      },
    ],
  };
}

describe("keepRangesAfterSilences", () => {
  it("inverts silence ranges and drops slivers", () => {
    const keeps = keepRangesAfterSilences(
      0,
      10,
      [
        { startSec: 2, endSec: 4 },
        { startSec: 6, endSec: 7 },
      ],
      { padSec: 0, minKeepSec: 0.05 },
    );
    expect(keeps).toEqual([
      { start: 0, end: 2 },
      { start: 4, end: 6 },
      { start: 7, end: 10 },
    ]);
  });
});

describe("cutSilencesFromClip", () => {
  it("ripple-removes silence, keeps the first id, and shifts later clips", () => {
    const project = projectWithTwoClips();
    const res = cutSilencesFromClip(
      project,
      "c1",
      [
        { startSec: 2, endSec: 4 },
        { startSec: 6, endSec: 7 },
      ],
      { padSec: 0, minKeepSec: 0.05 },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.changed).toBe(true);
    expect(res.removedSec).toBeCloseTo(3, 5);
    expect(res.beforeDurationSec).toBe(10);
    expect(res.afterDurationSec).toBeCloseTo(7, 5);
    expect(res.shiftedClips).toBe(1);
    expect(res.clipIds[0]).toBe("c1");
    expect(res.clipIds).toHaveLength(3);

    const clips = project.tracks[0].clips;
    expect(clips.map((c) => c.durationSec)).toEqual([2, 2, 3, 2]);
    expect(clips[0].sourceStartSec).toBe(0);
    expect(clips[1].sourceStartSec).toBe(4);
    expect(clips[2].sourceStartSec).toBe(7);
    expect(clips[3].id).toBe("c2");
    expect(clips[3].startSec).toBeCloseTo(7, 5);

    expect(project.clipMetadata?.c1?.fadeInSec).toBe(0.4);
    expect(project.clipMetadata?.c1?.fadeOutSec).toBeUndefined();
    expect(project.clipMetadata?.[res.clipIds[2]]?.fadeOutSec).toBe(0.5);
    expect(project.clipMetadata?.c1?.subtitleCues).toEqual([
      { startSec: 0, endSec: 2, text: "Hello there" },
    ]);
    expect(project.clipMetadata?.[res.clipIds[1]]?.subtitleCues).toEqual([
      { startSec: 0, endSec: 1, text: "Hello there" },
    ]);
    expect(project.transitions?.[0].fromClipId).toBe(res.clipIds[2]);
    expect(project.transitions?.[0].toClipId).toBe("c2");
  });

  it("honors playback speed when measuring the source window", () => {
    const project = projectWithTwoClips();
    project.clipMetadata = { c1: { speed: 2 } };
    project.tracks[0].clips[0].durationSec = 5;
    project.tracks[0].clips[1].startSec = 5;
    const res = cutSilencesFromClip(
      project,
      "c1",
      [{ startSec: 2, endSec: 6 }],
      { padSec: 0, minKeepSec: 0.05 },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.removedSec).toBeCloseTo(2, 5);
    expect(project.tracks[0].clips[0].durationSec).toBeCloseTo(1, 5);
    expect(project.tracks[0].clips[1].durationSec).toBeCloseTo(2, 5);
    expect(project.tracks[0].clips[1].sourceStartSec).toBe(6);
    expect(project.tracks[0].clips[2].startSec).toBeCloseTo(3, 5);
  });

  it("leaves a fully silent clip in place", () => {
    const project = projectWithTwoClips();
    const res = cutSilencesFromClip(
      project,
      "c1",
      [{ startSec: 0, endSec: 10 }],
      { padSec: 0 },
    );
    expect(res).toEqual({
      ok: false,
      error: "This clip is entirely silence, so it was left in place.",
    });
    expect(project.tracks[0].clips).toHaveLength(2);
    expect(project.tracks[0].clips[1].startSec).toBe(10);
  });

  it("does nothing when silence misses the clip", () => {
    const project = projectWithTwoClips();
    const res = cutSilencesFromClip(
      project,
      "c1",
      [{ startSec: 20, endSec: 22 }],
      { padSec: 0 },
    );
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.changed).toBe(false);
    expect(res.removedSec).toBe(0);
    expect(project.tracks[0].clips[0].durationSec).toBe(10);
    expect(project.tracks[0].clips[1].startSec).toBe(10);
  });
});
