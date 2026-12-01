import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import pLimit from "p-limit";

export interface MonthlyImageSource {
  absolutePath: string;
  fileName: string;
}

const imageOptions = { animated: false, limitInputPixels: 250_000_000 };
const supportCaptureName = /(?:^|[-_\s])(?:p4v|perforce|changelist|版本号|构建号|提交记录)(?:[-_.\s]|$)/i;
const toolCaptureText = /\b(?:p4v|perforce|helix\s+core|changelists?|swarm|unreal\s+editor|current depot or workspace)\b|提交的更改|仓库路径|内容浏览器|企业微信|修改历史|当前处理人|创建时间.{0,35}处理人/is;

const recognizeDesktop = `
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.IRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Media.Ocr,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and
  $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -like 'IAsyncOperation*'
} | Select-Object -First 1
function Wait-Runtime($operation, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$paths = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
$result = foreach ($filePath in $paths) {
  $stream = $null
  $bitmap = $null
  try {
    $file = Wait-Runtime ([Windows.Storage.StorageFile]::GetFileFromPathAsync($filePath)) ([Windows.Storage.StorageFile])
    $stream = Wait-Runtime ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Wait-Runtime ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    if ($decoder.PixelWidth -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension -or $decoder.PixelHeight -gt [Windows.Media.Ocr.OcrEngine]::MaxImageDimension) { '' ; continue }
    $bitmap = Wait-Runtime ($decoder.GetSoftwareBitmapAsync([Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8, [Windows.Graphics.Imaging.BitmapAlphaMode]::Premultiplied)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    (Wait-Runtime ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])).Text
  } catch { '' }
  finally {
    if ($bitmap) { $bitmap.Dispose() }
    if ($stream) { $stream.Dispose() }
  }
}
[Console]::Write((ConvertTo-Json -InputObject @($result) -Compress))
`;

async function readDesktopText(files: string[]) {
  if (!files.length || process.platform !== "win32" || !process.env.SystemRoot) return [];
  const executable = path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  const encoded = Buffer.from(recognizeDesktop, "utf16le").toString("base64");
  return new Promise<string[]>((resolve) => {
    const child = execFile(executable, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded],
      { windowsHide: true, timeout: 40_000, maxBuffer: 1024 * 1024 }, (error, stdout) => {
        if (error) { resolve([]); return; }
        try { resolve(JSON.parse(stdout)); } catch { resolve([]); }
      });
    child.stdin?.on("error", () => {});
    child.stdin?.end(JSON.stringify(files));
  });
}

async function inspect<T extends MonthlyImageSource>(source: T) {
  const pipeline = sharp(await readFile(source.absolutePath), imageOptions);
  const metadata = await pipeline.metadata();
  const { width, height } = metadata.autoOrient;
  if (!width || !height) throw new Error("图片尺寸无效");
  const ratio = Math.max(width / height, height / width);
  // TAPD's cropped server/build banners are narrow, unlike full game frames.
  if ((Math.min(width, height) <= 145 && ratio >= 5.5) || supportCaptureName.test(source.fileName))
    return null;
  const sample = await pipeline.rotate().flatten({ background: "white" }).toColourspace("srgb")
    .resize(96, 54, { fit: "fill" }).removeAlpha().raw().toBuffer();
  let white = 0, bright = 0, colorful = 0, darkTop = 0, darkBottom = 0;
  for (let i = 0; i < sample.length; i += 3) {
    const max = Math.max(sample[i], sample[i + 1], sample[i + 2]);
    const min = Math.min(sample[i], sample[i + 1], sample[i + 2]);
    if (min >= 225 && max - min < 24) white++;
    if (min >= 170 && max - min < 80) bright++;
    if (max - min > 33 && max > 75) colorful++;
    if (max <= 90 && max - min <= 28) {
      if (i < 96 * 3 * 5) darkTop++;
      else if (i >= 96 * 3 * 49) darkBottom++;
    }
  }
  const pixels = sample.length / 3;
  // White application pages with sparse colored text are common in submission and chat captures.
  if (white / pixels > 0.78 && colorful / pixels < 0.12) return null;
  const lightBackground = bright / pixels > 0.60;
  const desktopFrame = darkTop > 96 * 3.5 && darkBottom > 96 * 3.5;
  return { source, width, height, sample, lightBackground, needsOcr:
    colorful / pixels < 0.33 || lightBackground || desktopFrame || (height <= 145 && ratio >= 4) };
}

function nearlyIdentical(a: Buffer, b: Buffer) {
  let difference = 0, changed = 0;
  for (let i = 0; i < a.length; i += 3) {
    const r = Math.abs(a[i] - b[i]), g = Math.abs(a[i + 1] - b[i + 1]), blue = Math.abs(a[i + 2] - b[i + 2]);
    difference += r + g + blue;
    if (Math.max(r, g, blue) > 34) changed++;
    if (difference > a.length * 1.35 || changed > (a.length / 3) * 0.012) return false;
  }
  return difference / a.length <= 1.35 && changed / (a.length / 3) <= 0.012;
}

export async function prepareMonthlyImages<T extends MonthlyImageSource>(sources: T[]) {
  const limit = pLimit(3);
  const inspected = await Promise.all(sources.map((source) => limit(async () => {
    try { return await inspect(source); } catch { return undefined; }
  })));
  let failedCount = inspected.filter((image) => image === undefined).length;
  const candidates = inspected.filter((image) => !!image);
  const uncertain = candidates.filter((image) => image.needsOcr);
  const texts = await readDesktopText(uncertain.map(({ source }) => source.absolutePath));
  const toolImages = new Set(uncertain.filter((candidate, i) => {
    const text = (texts[i] ?? "").replace(/(?<=\p{Script=Han})\s+(?=\p{Script=Han})/gu, "");
    const paths = text.match(/\/\s*\/\s*[\w.-]+\s*\/\s*[\w.-]+/g) ?? [];
    const editorTools = text.match(/\b(?:DataTable|CookedAsset|FX_editor|PixUI|AudioMenu|NGRTools|PXDevHub)\b/gi) ?? [];
    const designSheet = /子活动主页.{0,250}(?:角色名字七个字|角色名七个字)/s.test(text);
    const conversation = candidate.lightBackground && /tapd\.tencent\.com\/|\bPM\s*@|聊天记录|群聊成员/i.test(text);
    const versionCrop = candidate.height <= 145 && /\bk8s[-\s]operator\b|构建号/i.test(text);
    return toolCaptureText.test(text) || paths.length >= 2 || editorTools.length >= 2 || designSheet || conversation || versionCrop;
  }));
  const seen = new Set<string>();
  const kept: typeof candidates = [];
  const images = [];
  for (const candidate of candidates) {
    if (toolImages.has(candidate)) continue;
    const { sample, width, height, source } = candidate;
    const hash = createHash("sha256").update(`${width}x${height}\0`).update(sample).digest("hex");
    if (seen.has(hash) || kept.some((image) =>
      Math.abs((width / height) / (image.width / image.height) - 1) <= 0.035 &&
      nearlyIdentical(sample, image.sample))) continue;
    try {
      // Bound workbook size while retaining enough detail to zoom on the issue.
      const data = await sharp(await readFile(source.absolutePath), imageOptions).rotate().flatten({ background: "white" })
        .resize({ width: 2560, height: 2560, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 91, chromaSubsampling: "4:4:4" }).toBuffer();
      images.push({ source, data });
      seen.add(hash);
      kept.push(candidate);
    } catch { failedCount++; }
  }
  return { images, failedCount };
}
