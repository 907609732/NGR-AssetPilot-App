import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { projectRoot } from "./project-env.mjs";

export async function prepareOfflineRuntime() {
  const stage = path.join(projectRoot, ".local/build/offline-runtime");
  const hash = "35ca7990d09b4bb2464d99ce3bcb38927e4c0ec89cab0d095897020577fd7159";
  const target = path.join(stage, "components", "0.7.5-win32-x64-" + hash);
  const zip = path.join(projectRoot, ".local/cache/finder-runtime-0.7.5.zip");
  const url = "https://github.com/907609732/lingtu-interface-finder-releases/releases/download/v0.7.5/quick-interface-finder-0.7.5-extension.zip";
  await fs.mkdir(path.dirname(zip), { recursive: true });
  try {
    await fs.access(zip);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    execFileSync("curl.exe", ["--fail", "--location", "--retry", "2", "--output", zip + ".download", url], { stdio: "inherit" });
    await fs.rename(zip + ".download", zip);
  }
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(zip)) digest.update(chunk);
  if (digest.digest("hex") !== hash) throw Error("Invalid Finder runtime checksum");
  await fs.mkdir(target, { recursive: true });
  const prefix = "quick-interface-finder-0.7.5/resources/";
  const archive = new AdmZip(zip);
  for (const entry of archive.getEntries()) {
    if (entry.isDirectory || !entry.entryName.startsWith(prefix)) continue;
    const relative = entry.entryName.slice(prefix.length);
    if (!relative.startsWith("worker/") && !relative.startsWith("media-tools/")) continue;
    const output = path.resolve(target, relative);
    if (!output.startsWith(target + path.sep)) throw Error("Invalid Finder runtime entry");
    await fs.mkdir(path.dirname(output), { recursive: true });
    await fs.writeFile(output, entry.getData());
  }
  for (const file of ["worker/python.exe", "worker/main.py", "media-tools/ffmpeg.exe", "media-tools/ffprobe.exe"]) {
    await fs.access(path.join(target, file));
  }
  await fs.writeFile(path.join(target, ".complete"), hash);

  const destination = path.join(stage, "onnxruntime/1.30.0-win32-x64-napi6");
  const source = path.join(projectRoot, "node_modules/onnxruntime-node");
  const pkg = JSON.parse(await fs.readFile(path.join(source, "package.json"), "utf8"));
  if (pkg.version !== "1.30.0") throw Error("Unexpected ONNX version");
  await fs.mkdir(destination, { recursive: true });
  for (const name of ["DirectML.dll", "dxcompiler.dll", "dxil.dll", "onnxruntime_binding.node", "onnxruntime.dll"]) {
    await fs.copyFile(path.join(source, "bin/napi-v6/win32/x64", name), path.join(destination, name));
  }
  await fs.writeFile(path.join(destination, ".complete"), "bundled");
}
