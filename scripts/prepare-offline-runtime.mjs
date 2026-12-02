import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import AdmZip from "adm-zip";
import { projectRoot } from "./project-env.mjs";

export async function prepareOfflineRuntime() {
  const stage = path.join(projectRoot, ".local/build/bundled-rt");
  const hash = "35ca7990d09b4bb2464d99ce3bcb38927e4c0ec89cab0d095897020577fd7159";
  const target = path.join(stage, "finder");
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
  // Windows Sandbox and clean Windows installations may have no Visual C++ CRT.
  // Use the redistributable x64 desktop CRT supplied by the build toolchain.
  const vswhere = path.join(process.env["ProgramFiles(x86)"], "Microsoft Visual Studio/Installer/vswhere.exe");
  const visualStudio = execFileSync(vswhere, ["-latest", "-products", "*", "-requires",
    "Microsoft.VisualStudio.Component.VC.Tools.x86.x64", "-property", "installationPath"], { encoding: "utf8" }).trim();
  if (!visualStudio) throw Error("Visual Studio x64 redistributable CRT not found");
  const redist = path.join(visualStudio, "VC/Redist/MSVC");
  const versions = (await fs.readdir(redist)).filter(name => /^\d+(?:\.\d+)+$/.test(name))
    .sort((a,b) => b.localeCompare(a, "en", { numeric: true }));
  let crt;
  for (const version of versions) {
    const arch = path.join(redist, version, "x64");
    const candidates = await fs.readdir(arch).catch(error => { if (error.code === "ENOENT") return []; throw error; });
    const name = candidates.find(name => /^Microsoft\.VC\d+\.CRT$/i.test(name));
    if (name) { crt = path.join(arch, name); break; }
  }
  if (!crt) throw Error("Missing redistributable desktop CRT");
  for (const file of ["msvcp140.dll", "msvcp140_1.dll", "msvcp140_atomic_wait.dll", "vcruntime140.dll", "vcruntime140_1.dll"]) {
    await fs.access(path.join(crt, file));
  }
  for (const file of (await fs.readdir(crt)).filter(name => name.toLowerCase().endsWith(".dll"))) {
    for (const dir of [destination, path.join(target, "worker")]) {
      await fs.copyFile(path.join(crt, file), path.join(dir, file));
    }
  }
  await fs.writeFile(path.join(destination, ".complete"), "bundled");
}
