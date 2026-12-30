/** The desktop packager builds the Mac's speech helper; end users need no compiler. */
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

if (process.platform === "darwin") {
  const arch = { arm64: "arm64", x64: "x86_64" }[process.arch];
  if (!arch) throw new Error("Unsupported macOS speech build architecture");
  const native = import.meta.dirname, target = process.argv[2] ?? join(native, "../../../dist/node_modules/@xueness/plugin-voice/native");
  if (!existsSync(target)) throw new Error("Build the TypeScript desktop runtime first");
  const helper = join(target, "xueness-speech");
  execFileSync("/usr/bin/xcrun", [
    "swiftc", "-target", arch + "-apple-macosx14.0", "-O", "-parse-as-library", join(native, "Speech.swift"), "-o", helper,
    // macOS asks the person with the words of this file.
    "-Xlinker", "-sectcreate", "-Xlinker", "__TEXT", "-Xlinker", "__info_plist", "-Xlinker", join(native, "Info.plist"),
  ], { stdio: "inherit" });
  const answer = JSON.parse(execFileSync(helper, { input: JSON.stringify({ command: "state" }), encoding: "utf8", timeout: 30_000 }));
  if (answer.ok !== true) throw new Error(`The speech helper did not answer: ${JSON.stringify(answer)}`);
  process.stdout.write(`speech helper: ${JSON.stringify(answer.value).slice(0, 600)}\n`);
}
