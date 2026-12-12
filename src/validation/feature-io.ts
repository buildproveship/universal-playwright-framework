import { constants as fsConstants } from "node:fs";
import { open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  MAX_FEATURE_BYTES,
  type FileReadResult,
  type ValidateFeatureInput,
} from "./feature-types";

function isWithinDirectory(directory: string, candidate: string): boolean {
  const relativePath = path.relative(directory, candidate);
  return (
    relativePath === "" ||
    (relativePath !== ".." &&
      !relativePath.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relativePath))
  );
}

function isSameFile(
  left: Awaited<ReturnType<typeof stat>>,
  right: Awaited<ReturnType<typeof stat>>,
): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function getDescriptorPath(fileDescriptor: number): string | undefined {
  if (process.platform === "linux") {
    return `/proc/self/fd/${fileDescriptor}`;
  }
  return undefined;
}

export async function readFeatureFile(
  input: ValidateFeatureInput,
): Promise<FileReadResult> {
  if (
    typeof input.workspaceRoot !== "string" ||
    input.workspaceRoot.trim() === ""
  ) {
    return { reason: "A workspace root is required" };
  }
  if (
    typeof input.featurePath !== "string" ||
    input.featurePath.trim() === ""
  ) {
    return { reason: "A workspace-relative feature path is required" };
  }
  if (
    path.isAbsolute(input.featurePath) ||
    path.win32.isAbsolute(input.featurePath)
  ) {
    return { reason: "Feature path must be relative to the workspace" };
  }
  if (!input.featurePath.endsWith(".feature")) {
    return { reason: "Feature path must have the .feature extension" };
  }

  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const workspacePath = await realpath(input.workspaceRoot);
    const unresolvedPath = path.resolve(workspacePath, input.featurePath);
    if (!isWithinDirectory(workspacePath, unresolvedPath)) {
      return { reason: "Feature path must stay within the workspace" };
    }

    const canonicalPath = await realpath(unresolvedPath);
    if (!isWithinDirectory(workspacePath, canonicalPath)) {
      return { reason: "Feature path must stay within the workspace" };
    }

    const expectedStats = await stat(canonicalPath);
    if (!expectedStats.isFile()) {
      return { reason: "Feature path must identify a regular file" };
    }

    // O_NONBLOCK and O_NOFOLLOW do not exist on Windows, although @types/node declares them everywhere.
    const platformFlags: Partial<typeof fsConstants> = fsConstants;
    const openFlags =
      fsConstants.O_RDONLY |
      (platformFlags.O_NONBLOCK ?? 0) |
      (platformFlags.O_NOFOLLOW ?? 0);
    handle = await open(canonicalPath, openFlags);
    const fileStats = await handle.stat();
    if (!fileStats.isFile()) {
      return { reason: "Feature path must identify a regular file" };
    }
    if (!isSameFile(expectedStats, fileStats)) {
      return { reason: "Feature path changed while it was being opened" };
    }
    const descriptorPath = getDescriptorPath(handle.fd);
    let verifiedPath: string;
    if (descriptorPath) {
      verifiedPath = await realpath(descriptorPath);
    } else if (process.platform === "darwin" || process.platform === "win32") {
      verifiedPath = await realpath(canonicalPath);
    } else {
      return {
        reason:
          "Workspace-safe file descriptor verification is unavailable on this platform",
      };
    }
    if (!isWithinDirectory(workspacePath, verifiedPath)) {
      return { reason: "Feature path must stay within the workspace" };
    }
    const verifiedStats = await stat(verifiedPath);
    if (!isSameFile(fileStats, verifiedStats)) {
      return { reason: "Feature path changed while it was being opened" };
    }
    if (fileStats.size > MAX_FEATURE_BYTES) {
      return {
        reason: `Feature file exceeds the ${MAX_FEATURE_BYTES}-byte limit`,
      };
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    while (totalBytes <= MAX_FEATURE_BYTES) {
      const chunk = Buffer.alloc(
        Math.min(64 * 1024, MAX_FEATURE_BYTES + 1 - totalBytes),
      );
      const { bytesRead } = await handle.read(
        chunk,
        0,
        chunk.length,
        totalBytes,
      );
      if (bytesRead === 0) {
        break;
      }
      totalBytes += bytesRead;
      if (totalBytes > MAX_FEATURE_BYTES) {
        return {
          reason: `Feature file exceeds the ${MAX_FEATURE_BYTES}-byte limit`,
        };
      }
      chunks.push(chunk.subarray(0, bytesRead));
    }

    return {
      bytes: Buffer.concat(chunks, totalBytes),
      canonicalPath: verifiedPath,
      workspacePath,
    };
  } catch {
    return { reason: "Feature file could not be read safely" };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
