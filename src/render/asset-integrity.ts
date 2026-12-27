import { createHash } from "node:crypto";
import { constants, type BigIntStats } from "node:fs";
import { open, type FileHandle } from "node:fs/promises";
import type { MediaAsset } from "../types/project.js";

// Seeking triggers many HTTP Range requests. Reuse a successful check only
// while every file identity and change field still matches the open handle.
const verified = new Map<string, string>();

function fingerprint(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join("/");
}

export async function openVerifiedAsset(asset: MediaAsset, force = false): Promise<FileHandle | null> {
  if (asset.assetId !== asset.sha256 || !/^[0-9a-f]{64}$/.test(asset.sha256)) return null;
  const file = await open(asset.path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)).catch(() => null);
  if (!file) return null;
  let keep = false;
  try {
    const stat = await file.stat({ bigint: true });
    if (!stat.isFile() || Number(stat.size) !== asset.sizeBytes) return null;
    const identity = fingerprint(stat);
    if (force || verified.get(asset.sha256) !== identity) {
      const digest = createHash("sha256");
      for await (const chunk of file.createReadStream({ start: 0, autoClose: false })) digest.update(chunk);
      if (digest.digest("hex") !== asset.sha256 || identity !== fingerprint(await file.stat({ bigint: true }))) {
        verified.delete(asset.sha256);
        return null;
      }
      if (verified.size >= 512) verified.clear();
      verified.set(asset.sha256, identity);
    }
    keep = true;
    return file;
  } finally {
    if (!keep) await file.close();
  }
}

export async function verifyAsset(asset: MediaAsset, force = false): Promise<boolean> {
  const file = await openVerifiedAsset(asset, force);
  if (!file) return false;
  await file.close();
  return true;
}
