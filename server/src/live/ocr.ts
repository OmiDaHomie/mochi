import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface OcrResult {
  ok: boolean;
  text: string;
  lines: string[];
  engine: 'windows_media_ocr' | 'mock' | 'unavailable';
  durationMs: number;
  error?: string;
}

/** Decide whether OCR fallback should run when UIA exposes too few controls or an image/canvas is active. */
export function shouldUseOcrFallback(elementCount: number, title = '', app = ''): boolean {
  if (elementCount <= 3) return true;
  if (/\b(?:photos|paint|image|pdf|preview|canvas|figma|blender|error|crash)\b/i.test(`${app} ${title}`)) {
    return elementCount < 8;
  }
  return false;
}

/**
 * Built-in Windows OCR (`Windows.Media.Ocr`) via hidden PowerShell.
 * Zero extra VRAM, zero cloud calls, zero console window flashes.
 * Never persists the source screenshot to disk by this helper.
 */
export async function runWindowsOcrOnFile(
  imagePath: string,
  deps?: { runner?: (path: string) => Promise<OcrResult> },
): Promise<OcrResult> {
  const t0 = performance.now();
  if (deps?.runner) {
    return deps.runner(imagePath);
  }
  if (process.platform !== 'win32') {
    return {
      ok: false,
      text: '',
      lines: [],
      engine: 'unavailable',
      durationMs: Math.round(performance.now() - t0),
      error: 'Windows.Media.Ocr is only available on Windows.',
    };
  }
  if (!imagePath || !existsSync(imagePath)) {
    return {
      ok: false,
      text: '',
      lines: [],
      engine: 'windows_media_ocr',
      durationMs: Math.round(performance.now() - t0),
      error: 'Image file not found for OCR.',
    };
  }

  const psScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
function Await($op, $type) {
  $m = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation\`1' })[0].MakeGenericMethod($type)
  $task = $m.Invoke($null, @($op))
  $task.Wait() | Out-Null
  return $task.Result
}
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($env:MOCHI_OCR_PATH)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bmp = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
if (-not $engine) { $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('en-US')) }
$result = Await ($engine.RecognizeAsync($bmp)) ([Windows.Media.Ocr.OcrResult])
$lines = @($result.Lines | ForEach-Object { $_.Text })
@{ ok = $true; text = $result.Text; lines = $lines } | ConvertTo-Json -Compress
`;

  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      {
        env: { ...process.env, MOCHI_OCR_PATH: imagePath },
        timeout: 12_000,
        windowsHide: true,
        maxBuffer: 2 * 1024 * 1024,
      },
    );
    const parsed = JSON.parse(stdout.trim()) as { ok?: boolean; text?: string; lines?: string[] };
    const lines = Array.isArray(parsed.lines) ? parsed.lines.map(String) : [];
    const text = typeof parsed.text === 'string' ? parsed.text : lines.join('\n');
    return {
      ok: Boolean(parsed.ok),
      text,
      lines,
      engine: 'windows_media_ocr',
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
    };
  } catch (err) {
    return {
      ok: false,
      text: '',
      lines: [],
      engine: 'windows_media_ocr',
      durationMs: Math.max(1, Math.round(performance.now() - t0)),
      error: err instanceof Error ? err.message : 'Windows OCR failed.',
    };
  }
}
