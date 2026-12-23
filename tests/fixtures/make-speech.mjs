// Makes the test clip with a Windows voice. Nothing leaves this machine.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runProcess } from "../../workers/media-worker/src/process.mjs";
import { ffmpeg } from "./media.mjs";
import { clipPath, paragraphs } from "./speech.mjs";

if (process.platform !== "win32") {
  throw new Error("Needs a Windows voice. Record the script in speech.md instead.");
}
const directory = await mkdtemp(path.join(os.tmpdir(), "reelchemy-speech-"));
try {
  const textFile = path.join(directory, "script.txt");
  const wav = path.join(directory, "speech.wav");
  await writeFile(textFile, paragraphs.join("\n"));
  // The paths are our own, in a new folder, with no characters to escape.
  const script = `
    Add-Type -AssemblyName System.Speech
    $voice = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $voice.Rate = 2
    $voice.SetOutputToWaveFile('${wav}')
    $prompt = New-Object System.Speech.Synthesis.PromptBuilder
    foreach ($line in Get-Content -Encoding UTF8 '${textFile}') {
      $prompt.AppendText($line)
      $prompt.AppendBreak([TimeSpan]::FromMilliseconds(900))
    }
    $voice.Speak($prompt)
    $voice.Dispose()`;
  await runProcess(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { timeoutMs: 60_000 },
  );
  await mkdir(path.dirname(clipPath), { recursive: true });
  await ffmpeg([
    ...["-f", "lavfi", "-i", "testsrc=size=720x1280:rate=30", "-i", wav],
    ...["-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p"],
    ...["-c:a", "aac", "-ar", "48000", "-shortest", clipPath],
  ]);
  console.log(`Created ${clipPath}`);
} finally {
  await rm(directory, { recursive: true, force: true });
}
