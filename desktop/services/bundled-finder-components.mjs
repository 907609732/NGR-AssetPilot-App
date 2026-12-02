import { createHash } from "node:crypto";
import { mkdirSync, realpathSync, symlinkSync } from "node:fs";
import path from "node:path";

// Finder identifies its runtime by this pinned directory name. Keep that name
// out of the NSIS payload paths: its Windows extractor can silently omit DLLs.
export function bundledFinderComponentRoot(userData, resources) {
  const runtime = realpathSync.native(path.join(resources, "rt", "finder"));
  const identity = createHash("sha256").update(runtime.toLowerCase()).digest("hex").slice(0, 16);
  const root = path.join(userData, "runtime-links", identity);
  const parent = path.join(root, "components");
  const link = path.join(parent, "0.7.5-win32-x64-35ca7990d09b4bb2464d99ce3bcb38927e4c0ec89cab0d095897020577fd7159");
  mkdirSync(parent, { recursive: true });
  try {
    symlinkSync(runtime, link, "junction");
  } catch (error) {
    if (error.code !== "EEXIST" || realpathSync.native(link).toLowerCase() !== runtime.toLowerCase()) throw error;
  }
  return root;
}
