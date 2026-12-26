/**
 * Pure TypeScript Audio Silence & Dead-Air Detector (PCM / WAV / Peak Envelope).
 *
 * Computes sliding-window RMS in dBFS, detects silent pauses above `minSilenceMs`,
 * applies natural breathing `paddingMs`, downsamples waveform peaks for timeline UI,
 * and generates non-destructive cut segments + time-saved telemetry.
 *
 * 100% browser-safe — zero Node imports.
 */
import { type SilenceRegion, type VideoSegment, clamp } from "../types/project.js";
import { type TimeSavedReport, applySilenceRegionsToSegments } from "./timeline.js";

export interface DecodedWav {
  sampleRate: number;
  channels: number;
  bitDepth: number;
  /** Mono downmixed normalized PCM samples in [-1, 1] */
  samples: Float32Array;
  durationMs: number;
}

export interface SilenceDetectionOptions {
  /** Silence threshold in dBFS (default: -34 dB) */
  thresholdDb?: number;
  /** Minimum contiguous silence duration to qualify as dead air (default: 450 ms) */
  minSilenceMs?: number;
  /** Natural speech margin preserved on both sides of each silence cut (default: 120 ms) */
  paddingMs?: number;
  /** Sliding RMS analysis window (default: 20 ms) */
  windowMs?: number;
  /** Number of downsampled peak buckets for timeline rendering (default: 160) */
  waveformBuckets?: number;
}

export interface SilenceCutResult {
  silenceRegions: SilenceRegion[];
  waveformPeaks: number[];
  videoSegments: VideoSegment[];
  report: TimeSavedReport;
  thresholdDb: number;
  minSilenceMs: number;
  paddingMs: number;
}

function readAscii(view: DataView, offset: number, length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += String.fromCharCode(view.getUint8(offset + i));
  }
  return out;
}

/**
 * Parses a standard RIFF WAVE buffer (8-bit PCM, 16-bit PCM, 24-bit PCM, 32-bit IEEE Float)
 * into mono normalized Float32 PCM samples.
 */
export function parseWavBuffer(input: ArrayBuffer | Uint8Array): DecodedWav {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.byteLength < 44) {
    throw new Error("Invalid WAV buffer: file is shorter than 44-byte RIFF header.");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(view, 0, 4) !== "RIFF" || readAscii(view, 8, 4) !== "WAVE") {
    throw new Error("Invalid WAV buffer: missing RIFF/WAVE signature.");
  }

  let audioFormat = 1;
  let channels = 1;
  let sampleRate = 16000;
  let bitDepth = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, pos, 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const payloadStart = pos + 8;
    if (chunkId === "fmt ") {
      if (payloadStart + 16 > bytes.byteLength) {
        throw new Error("Invalid WAV buffer: truncated fmt chunk.");
      }
      audioFormat = view.getUint16(payloadStart, true);
      channels = Math.max(1, view.getUint16(payloadStart + 2, true));
      sampleRate = Math.max(1000, view.getUint32(payloadStart + 4, true));
      bitDepth = view.getUint16(payloadStart + 14, true);
    } else if (chunkId === "data") {
      dataOffset = payloadStart;
      dataSize = Math.min(chunkSize, bytes.byteLength - payloadStart);
      break;
    }
    pos = payloadStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) {
    throw new Error("Invalid WAV buffer: missing audio data chunk.");
  }

  const bytesPerSample = Math.max(1, bitDepth / 8);
  const frameStride = bytesPerSample * channels;
  const frameCount = Math.floor(dataSize / frameStride);
  const samples = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let monoSum = 0;
    for (let ch = 0; ch < channels; ch++) {
      const samplePos = dataOffset + i * frameStride + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 3 && bitDepth === 32) {
        val = view.getFloat32(samplePos, true);
      } else if (bitDepth === 16) {
        val = view.getInt16(samplePos, true) / 32768;
      } else if (bitDepth === 8) {
        val = (view.getUint8(samplePos) - 128) / 128;
      } else if (bitDepth === 24) {
        const b0 = view.getUint8(samplePos);
        const b1 = view.getUint8(samplePos + 1);
        const b2 = view.getUint8(samplePos + 2);
        let int24 = b0 | (b1 << 8) | (b2 << 16);
        if (int24 & 0x800000) int24 |= ~0xffffff;
        val = int24 / 8388608;
      } else if (bitDepth === 32) {
        val = view.getInt32(samplePos, true) / 2147483648;
      }
      monoSum += val;
    }
    samples[i] = clamp(monoSum / channels, -1, 1);
  }

  const durationMs = Math.round((frameCount / sampleRate) * 1000);
  return { sampleRate, channels, bitDepth, samples, durationMs };
}

/**
 * Encodes mono Float32 PCM samples into a standard 16-bit PCM RIFF WAVE byte array.
 */
export function encodeWavBuffer(samples: Float32Array, sampleRate = 16000): Uint8Array {
  const numSamples = samples.length;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk length
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  for (let i = 0; i < numSamples; i++) {
    const s = clamp(samples[i]!, -1, 1);
    const int16 = s < 0 ? Math.round(s * 32768) : Math.round(s * 32767);
    view.setInt16(44 + i * 2, clamp(int16, -32768, 32767), true);
  }

  return new Uint8Array(buffer);
}

/**
 * Computes normalized [0..1] peak buckets for timeline waveform visualization.
 */
export function computeWaveformPeaks(
  samples: Float32Array,
  bucketCount = 160,
): number[] {
  const count = clamp(Math.round(bucketCount), 16, 2000);
  if (samples.length === 0) return new Array<number>(count).fill(0);

  const rawPeaks = new Array<number>(count).fill(0);
  let globalMax = 1e-6;
  for (let b = 0; b < count; b++) {
    const start = Math.floor((b * samples.length) / count);
    const end = Math.max(start + 1, Math.floor(((b + 1) * samples.length) / count));
    let peak = 0;
    for (let i = start; i < end && i < samples.length; i++) {
      const a = Math.abs(samples[i]!);
      if (a > peak) peak = a;
    }
    rawPeaks[b] = peak;
    if (peak > globalMax) globalMax = peak;
  }

  // Normalize gently so silent regions stay near zero and speech stays readable
  const scale = globalMax > 0.05 ? 1 / globalMax : 1;
  return rawPeaks.map((p) => Math.round(clamp(p * scale, 0, 1) * 1000) / 1000);
}

function amplitudeToDb(amp: number): number {
  return 20 * Math.log10(Math.max(amp, 1e-6));
}

/**
 * Pure TypeScript RMS envelope silence detector on mono Float32 PCM samples.
 */
export function detectSilenceFromSamples(
  samples: Float32Array,
  sampleRate: number,
  options: SilenceDetectionOptions = {},
): SilenceCutResult {
  const thresholdDb = options.thresholdDb ?? -34;
  const minSilenceMs = Math.max(100, options.minSilenceMs ?? 450);
  const paddingMs = Math.max(0, options.paddingMs ?? 120);
  const windowMs = clamp(options.windowMs ?? 20, 5, 100);
  const waveformBuckets = options.waveformBuckets ?? 160;

  const durationMs = Math.max(100, Math.round((samples.length / Math.max(1000, sampleRate)) * 1000));
  const waveformPeaks = computeWaveformPeaks(samples, waveformBuckets);

  const winSamples = Math.max(16, Math.round((windowMs / 1000) * sampleRate));
  const hopSamples = Math.max(8, Math.round(winSamples / 2));

  interface FrameEnv {
    startMs: number;
    endMs: number;
    rmsDb: number;
    peakDb: number;
    silent: boolean;
  }

  const frames: FrameEnv[] = [];
  for (let offset = 0; offset < samples.length; offset += hopSamples) {
    const end = Math.min(samples.length, offset + winSamples);
    let sumSq = 0;
    let peak = 0;
    for (let i = offset; i < end; i++) {
      const v = samples[i]!;
      sumSq += v * v;
      const a = Math.abs(v);
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, end - offset));
    const rmsDb = amplitudeToDb(rms);
    const peakDb = amplitudeToDb(peak);
    frames.push({
      startMs: (offset / sampleRate) * 1000,
      endMs: (end / sampleRate) * 1000,
      rmsDb,
      peakDb,
      silent: rmsDb < thresholdDb,
    });
  }

  const silenceRegions: SilenceRegion[] = [];
  let runStartIdx = -1;

  const flushRun = (endIdx: number) => {
    if (runStartIdx < 0 || endIdx < runStartIdx) return;
    const rawStartMs = frames[runStartIdx]!.startMs;
    const rawEndMs = frames[endIdx]!.endMs;
    const rawDur = rawEndMs - rawStartMs;
    if (rawDur < minSilenceMs) return;

    const paddedStart = Math.round(rawStartMs + paddingMs);
    const paddedEnd = Math.round(rawEndMs - paddingMs);
    if (paddedEnd - paddedStart < 120) return;

    let sumDb = 0;
    let maxDb = -120;
    let count = 0;
    for (let i = runStartIdx; i <= endIdx; i++) {
      sumDb += frames[i]!.rmsDb;
      if (frames[i]!.peakDb > maxDb) maxDb = frames[i]!.peakDb;
      count += 1;
    }

    silenceRegions.push({
      id: `sil-${silenceRegions.length + 1}`,
      startMs: clamp(paddedStart, 0, durationMs),
      endMs: clamp(paddedEnd, 0, durationMs),
      avgDb: Math.round((sumDb / Math.max(1, count)) * 10) / 10,
      peakDb: Math.round(maxDb * 10) / 10,
      enabled: true,
    });
  };

  for (let i = 0; i < frames.length; i++) {
    if (frames[i]!.silent) {
      if (runStartIdx < 0) runStartIdx = i;
    } else if (runStartIdx >= 0) {
      flushRun(i - 1);
      runStartIdx = -1;
    }
  }
  if (runStartIdx >= 0) {
    flushRun(frames.length - 1);
  }

  const { segments, report } = applySilenceRegionsToSegments(durationMs, silenceRegions, 0);
  return {
    silenceRegions,
    waveformPeaks,
    videoSegments: segments,
    report,
    thresholdDb,
    minSilenceMs,
    paddingMs,
  };
}

/**
 * Convenience wrapper: parses WAV bytes and detects silence cuts in one call.
 */
export function detectSilenceFromWav(
  wavBuffer: ArrayBuffer | Uint8Array,
  options: SilenceDetectionOptions = {},
): SilenceCutResult & { sampleRate: number; durationMs: number } {
  const decoded = parseWavBuffer(wavBuffer);
  const result = detectSilenceFromSamples(decoded.samples, decoded.sampleRate, options);
  return {
    ...result,
    sampleRate: decoded.sampleRate,
    durationMs: decoded.durationMs,
  };
}

/**
 * Detects silence regions directly from precomputed timeline waveform peaks [0..1],
 * useful in offline browser mode when audio PCM is already summarized.
 */
export function detectSilenceFromPeaks(
  waveformPeaks: readonly number[],
  durationMs: number,
  options: Pick<SilenceDetectionOptions, "thresholdDb" | "minSilenceMs" | "paddingMs"> = {},
): SilenceCutResult {
  const thresholdDb = options.thresholdDb ?? -32;
  const minSilenceMs = Math.max(100, options.minSilenceMs ?? 450);
  const paddingMs = Math.max(0, options.paddingMs ?? 100);
  const totalMs = Math.max(100, Math.round(durationMs));
  const peaks = [...waveformPeaks];

  if (peaks.length === 0) {
    const { segments, report } = applySilenceRegionsToSegments(totalMs, []);
    return {
      silenceRegions: [],
      waveformPeaks: [],
      videoSegments: segments,
      report,
      thresholdDb,
      minSilenceMs,
      paddingMs,
    };
  }

  const bucketMs = totalMs / peaks.length;
  const thresholdAmp = Math.pow(10, thresholdDb / 20);
  const silenceRegions: SilenceRegion[] = [];

  let runStart = -1;
  const flush = (endBucket: number) => {
    if (runStart < 0) return;
    const rawStartMs = runStart * bucketMs;
    const rawEndMs = (endBucket + 1) * bucketMs;
    if (rawEndMs - rawStartMs < minSilenceMs) return;

    const startMs = Math.round(clamp(rawStartMs + paddingMs, 0, totalMs));
    const endMs = Math.round(clamp(rawEndMs - paddingMs, 0, totalMs));
    if (endMs - startMs < 120) return;

    let sumDb = 0;
    let maxDb = -120;
    let count = 0;
    for (let i = runStart; i <= endBucket; i++) {
      const db = amplitudeToDb(peaks[i]!);
      sumDb += db;
      if (db > maxDb) maxDb = db;
      count += 1;
    }

    silenceRegions.push({
      id: `sil-${silenceRegions.length + 1}`,
      startMs,
      endMs,
      avgDb: Math.round((sumDb / Math.max(1, count)) * 10) / 10,
      peakDb: Math.round(maxDb * 10) / 10,
      enabled: true,
    });
  };

  for (let i = 0; i < peaks.length; i++) {
    if (peaks[i]! < thresholdAmp) {
      if (runStart < 0) runStart = i;
    } else if (runStart >= 0) {
      flush(i - 1);
      runStart = -1;
    }
  }
  if (runStart >= 0) flush(peaks.length - 1);

  const { segments, report } = applySilenceRegionsToSegments(totalMs, silenceRegions, 0);
  return {
    silenceRegions,
    waveformPeaks: peaks,
    videoSegments: segments,
    report,
    thresholdDb,
    minSilenceMs,
    paddingMs,
  };
}

/**
 * Generates deterministic synthetic speech-like PCM audio (16 seconds by default)
 * with two deliberate dead-air pauses (`4100..5400ms` and `10200..11700ms`) so
 * the interactive demo and tests showcase realistic silence detection & time-saved cuts.
 */
export function synthesizeDemoSpeechPcm(
  durationMs = 16000,
  sampleRate = 16000,
): Float32Array {
  const totalSamples = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const out = new Float32Array(totalSamples);

  // Two deliberate dead-air pauses scaled cleanly to durationMs
  const scale = durationMs / 16000;
  const pause1Start = 4100 * scale;
  const pause1End = 5400 * scale;
  const pause2Start = 10200 * scale;
  const pause2End = 11700 * scale;

  for (let i = 0; i < totalSamples; i++) {
    const tSec = i / sampleRate;
    const tMs = tSec * 1000;

    // Gentle room-tone noise floor (-70 dBFS) during deliberate pauses
    const pseudoNoise = Math.sin(i * 12.9898) * 43758.5453;
    const noiseFloor = ((pseudoNoise - Math.floor(pseudoNoise)) * 2 - 1) * 0.0003;

    const inPause1 = tMs >= pause1Start && tMs <= pause1End;
    const inPause2 = tMs >= pause2Start && tMs <= pause2End;
    if (inPause1 || inPause2) {
      out[i] = noiseFloor;
      continue;
    }

    // Speech-like syllabic cadence (3.8 Hz + 1.4 Hz) modulating harmonic formants
    const syllable =
      0.55 +
      0.32 * Math.sin(2 * Math.PI * 3.6 * tSec + 0.4) +
      0.13 * Math.sin(2 * Math.PI * 1.45 * tSec);
    const env = clamp(syllable, 0.14, 1.0);
    const fundamental = 148 + 26 * Math.sin(2 * Math.PI * 0.65 * tSec);
    const wave =
      0.52 * Math.sin(2 * Math.PI * fundamental * tSec) +
      0.31 * Math.sin(2 * Math.PI * fundamental * 2.02 * tSec + 0.5) +
      0.17 * Math.sin(2 * Math.PI * fundamental * 3.45 * tSec + 1.1);

    // Smooth fade-in/out on clip boundaries
    const edgeFade =
      Math.min(1, tMs / 120) * Math.min(1, Math.max(0, (durationMs - tMs) / 180));
    out[i] = clamp(wave * env * edgeFade * 0.62 + noiseFloor, -1, 1);
  }

  return out;
}
