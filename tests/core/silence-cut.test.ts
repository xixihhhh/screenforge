import { describe, expect, it } from "vitest";
import {
  computeWaveformPeaks,
  detectSilenceFromPeaks,
  detectSilenceFromSamples,
  detectSilenceFromWav,
  encodeWavBuffer,
  parseWavBuffer,
  synthesizeDemoSpeechPcm,
} from "../../src/browser-engine.js";

describe("Audio Silence & Dead-Air Detector (PCM / WAV / Peak Envelope)", () => {
  it("encodes and decodes 16-bit PCM RIFF WAV buffers accurately", () => {
    const sampleRate = 16000;
    const pcm = synthesizeDemoSpeechPcm(2000, sampleRate);
    const wav = encodeWavBuffer(pcm, sampleRate);
    const decoded = parseWavBuffer(wav);

    expect(decoded.sampleRate).toBe(sampleRate);
    expect(decoded.channels).toBe(1);
    expect(decoded.bitDepth).toBe(16);
    expect(decoded.samples.length).toBe(pcm.length);
    expect(decoded.durationMs).toBe(2000);
    // Max 16-bit quantization error <= 1/32768
    let maxErr = 0;
    for (let i = 0; i < pcm.length; i += 37) {
      maxErr = Math.max(maxErr, Math.abs(decoded.samples[i]! - pcm[i]!));
    }
    expect(maxErr).toBeLessThan(0.0005);
  });

  it("parses stereo 32-bit float WAV and rejects corrupted headers", () => {
    // Construct a minimal stereo 32-bit IEEE float WAV (format=3)
    const frames = 800;
    const dataSize = frames * 2 * 4;
    const buf = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buf);
    const put = (off: number, s: string) => {
      for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    };
    put(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    put(8, "WAVE");
    put(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 3, true); // IEEE float
    view.setUint16(22, 2, true); // stereo
    view.setUint32(24, 16000, true);
    view.setUint32(28, 16000 * 8, true);
    view.setUint16(32, 8, true);
    view.setUint16(34, 32, true);
    put(36, "data");
    view.setUint32(40, dataSize, true);
    for (let i = 0; i < frames; i++) {
      view.setFloat32(44 + i * 8, 0.4, true);
      view.setFloat32(44 + i * 8 + 4, 0.2, true);
    }

    const decoded = parseWavBuffer(buf);
    expect(decoded.channels).toBe(2);
    expect(decoded.bitDepth).toBe(32);
    expect(decoded.samples[10]).toBeCloseTo(0.3, 4);
    expect(() => parseWavBuffer(new Uint8Array(10))).toThrow(/shorter/);
    expect(() => parseWavBuffer(new Uint8Array(64))).toThrow(/RIFF\/WAVE/);
  });

  it("accurately locates both deliberate dead-air pauses in synthetic 16s speech WAV", () => {
    const pcm = synthesizeDemoSpeechPcm(16000, 16000);
    const wav = encodeWavBuffer(pcm, 16000);
    const res = detectSilenceFromWav(wav, {
      thresholdDb: -34,
      minSilenceMs: 450,
      paddingMs: 120,
    });

    expect(res.silenceRegions.length).toBe(2);
    // Pause 1: ~4100..5400ms with 120ms padding -> ~4220..5280ms
    expect(res.silenceRegions[0]!.startMs).toBeGreaterThanOrEqual(4150);
    expect(res.silenceRegions[0]!.endMs).toBeLessThanOrEqual(5350);
    expect(res.silenceRegions[0]!.avgDb).toBeLessThan(-45);

    // Pause 2: ~10200..11700ms with 120ms padding -> ~10320..11580ms
    expect(res.silenceRegions[1]!.startMs).toBeGreaterThanOrEqual(10250);
    expect(res.silenceRegions[1]!.endMs).toBeLessThanOrEqual(11650);

    // Non-destructive cut segments should split into 3 contiguous spoken clips
    expect(res.videoSegments.length).toBe(3);
    expect(res.videoSegments[0]!.startMs).toBe(0);
    expect(res.videoSegments[1]!.startMs).toBe(res.videoSegments[0]!.endMs);
    expect(res.videoSegments[2]!.startMs).toBe(res.videoSegments[1]!.endMs);
    expect(res.report.savedMs).toBeGreaterThan(2000);
    expect(res.report.savedPct).toBeGreaterThan(12);
  });

  it("ignores short micro-pauses below minSilenceMs", () => {
    const sampleRate = 16000;
    const samples = new Float32Array(sampleRate * 4);
    for (let i = 0; i < samples.length; i++) {
      const tMs = (i / sampleRate) * 1000;
      // 200ms short pause at 1000..1200ms, 900ms long pause at 2500..3400ms
      if ((tMs >= 1000 && tMs <= 1200) || (tMs >= 2500 && tMs <= 3400)) {
        samples[i] = 0;
      } else {
        samples[i] = Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 0.5;
      }
    }
    const res = detectSilenceFromSamples(samples, sampleRate, {
      thresholdDb: -34,
      minSilenceMs: 500,
      paddingMs: 80,
    });
    expect(res.silenceRegions.length).toBe(1);
    expect(res.silenceRegions[0]!.startMs).toBeGreaterThan(2450);
    expect(res.silenceRegions[0]!.endMs).toBeLessThan(3450);
  });

  it("respects thresholdDb sensitivity tuning", () => {
    const sampleRate = 16000;
    const samples = new Float32Array(sampleRate * 3);
    for (let i = 0; i < samples.length; i++) {
      const tMs = (i / sampleRate) * 1000;
      // Quiet hum (~ -26 dBFS, amp ~0.05) in middle second
      const amp = tMs >= 1000 && tMs <= 2000 ? 0.05 : 0.6;
      samples[i] = Math.sin((2 * Math.PI * 300 * i) / sampleRate) * amp;
    }
    const strictRes = detectSilenceFromSamples(samples, sampleRate, {
      thresholdDb: -40,
      minSilenceMs: 400,
      paddingMs: 50,
    });
    const aggressiveRes = detectSilenceFromSamples(samples, sampleRate, {
      thresholdDb: -20,
      minSilenceMs: 400,
      paddingMs: 50,
    });
    expect(strictRes.silenceRegions.length).toBe(0);
    expect(aggressiveRes.silenceRegions.length).toBe(1);
  });

  it("computes normalized waveform peak buckets with deep valleys during dead air", () => {
    const pcm = synthesizeDemoSpeechPcm(16000, 16000);
    const peaks = computeWaveformPeaks(pcm, 160);
    expect(peaks.length).toBe(160);
    expect(Math.max(...peaks)).toBeCloseTo(1.0, 2);
    // Bucket 45 corresponds to ~4.5s (middle of pause 1)
    expect(peaks[45]!).toBeLessThan(0.02);
    // Bucket 20 corresponds to ~2.0s (active speech)
    expect(peaks[20]!).toBeGreaterThan(0.3);
  });

  it("detects silence directly from downsampled waveform peak arrays", () => {
    const pcm = synthesizeDemoSpeechPcm(16000, 16000);
    const peaks = computeWaveformPeaks(pcm, 160);
    const peakRes = detectSilenceFromPeaks(peaks, 16000, {
      thresholdDb: -32,
      minSilenceMs: 450,
      paddingMs: 100,
    });
    expect(peakRes.silenceRegions.length).toBe(2);
    expect(peakRes.videoSegments.length).toBe(3);
    expect(peakRes.report.savedMs).toBeGreaterThan(1800);
  });
});
