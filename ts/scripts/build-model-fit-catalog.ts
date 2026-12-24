/**
 * Write plugins/providers/src/model-fit/data/starter-catalog.json: the models the local deployment
 * picks choose from. Reads GGUF headers and file lists from Hugging Face (byte ranges, no weights).
 *
 *   node scripts/build-model-fit-catalog.ts [--state <cache dir>] [--only <text>]
 *
 * Every repository needs a row in data/quality.json (its capability value), else it cannot be ranked
 * and is reported and left out. Only original models and plain quantisations of them are listed;
 * any other repository can still be checked by name in the app.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { HubClient } from "../plugins/providers/src/model-fit/hf-client.ts";
import { inspectHub } from "../plugins/providers/src/model-fit/inspect.ts";
import { capabilityOf, findModel } from "../plugins/providers/src/model-fit/quality.ts";
import { entryFromInspection, licenseOf, STARTER_CATALOG_SCHEMA, type CatalogEntry, type StarterCatalog } from "../plugins/providers/src/model-fit/starter-catalog.ts";

const REPOS = [
  "unsloth/Qwen3.8-Flash-Next-GGUF",
  "unsloth/NemoChonk-Nano-95B-A7B-Preview-GGUF",
  "unsloth/NVIDIA-Nemotron-3.5-Bolt-74B-A9B-GGUF",
  "unsloth/Muse-Glimmer-1.5-30B-GGUF", "ISTA-DASLab/Muse-Glimmer-1.5-30B-GSQ-RCO-GGUF",
  // ISTA-DASLab's Qwen4 files keep their second shard in a separate ngram/ folder: no engine starts them from the repository name.
  "unsloth/Qwen4-35B-A3B-GGUF",
  "unsloth/Inkling-2-Mini-GGUF", "ISTA-DASLab/Inkling-2-Mini-GSQ-RCO-GGUF",
  "unsloth/Qwen3.8-27B-GGUF", "ISTA-DASLab/Qwen3.8-27B-GSQ-RCO-GGUF", "prism-ml/Ternary-Bonsai-2.5-27B-GGUF",
  "bartowski/Nanbeige_Nanbeige4.3-33B-GGUF", "Nanbeige/Nanbeige4.3-3B-GGUF",
  "bartowski/K2-Horizon-MoVA-36B-A4B-GGUF", "bartowski/K2-Horizon-7B-GGUF", "bartowski/K2-Horizon-3.7B-GGUF",
  "openbmb/MiniCPM5-15B-A2.5B-GGUF", "bartowski/MiniCPM5-15B-A2.5B-GGUF",
  "unsloth/Qwen3.6-35B-A3B-GGUF", "unsloth/Qwen3.6-27B-GGUF",
  "unsloth/Qwen3.5-9B-GGUF", "unsloth/Qwen3.5-4B-GGUF", "unsloth/Qwen3.5-2B-GGUF",
  "unsloth/gemma-4-31B-it-GGUF", "unsloth/gemma-4-26B-A4B-it-GGUF", "unsloth/gemma-4-12b-it-GGUF", "unsloth/gemma-4-E4B-it-GGUF", "unsloth/gemma-4-E2B-it-GGUF",
  "bartowski/Ling-3.0-tiny-GGUF", "unsloth/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-GGUF",
  "ggml-org/gpt-oss-20b-GGUF", "ibm-granite/granite-4.2-8b-GGUF", "LiquidAI/LFM3-1.7B-GGUF",
];

const arg = (name: string): string | null => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] ?? null : null; };
const OUT = resolve(dirname(fileURLToPath(import.meta.url)), "../plugins/providers/src/model-fit/data/starter-catalog.json");
const state = resolve(arg("--state") ?? join(tmpdir(), "xueness-model-fit-catalog"));
const only = arg("--only");
mkdirSync(state, { recursive: true });

const previous = (() => { try { return JSON.parse(readFileSync(OUT, "utf8")) as StarterCatalog; } catch { return null; } })();
const result = new Map<string, CatalogEntry>();
const problems: string[] = [];
let bytes = 0, next = 0;

async function worker(): Promise<void> {
  while (next < REPOS.length) {
    const repo = REPOS[next++]!;
    const kept = previous?.entries.find((e) => e.repo === repo);
    if (only && !repo.toLowerCase().includes(only.toLowerCase())) { if (kept) result.set(repo, kept); continue; }
    const model = findModel(repo);
    if (!model || !capabilityOf(model)) { problems.push(`${repo}: no capability row in data/quality.json`); continue; }
    try {
      const inspection = await inspectHub({ repo }, { timeoutMs: 60_000 }, state);
      bytes += inspection.cached ? 0 : inspection.bytesRead;
      const entry = entryFromInspection(inspection, licenseOf(await new HubClient({ timeoutMs: 60_000 }).repoInfo(repo)));
      if (!entry || !entry.variants.length) { problems.push(`${repo}: no usable GGUF chat model`); continue; }
      result.set(repo, entry);
      process.stdout.write(`${repo}: ${entry.arch}, ${entry.shape.nLayer} layers, ${((entry.params.total ?? 0) / 1e9).toFixed(1)}B, ${entry.variants.length} files\n`);
    } catch (error) {
      problems.push(`${repo}: ${(error as Error).message}${kept ? " (kept the previous entry)" : ""}`);
      if (kept) result.set(repo, kept);
    }
  }
}
await Promise.all(Array.from({ length: 5 }, worker));

const entries = REPOS.flatMap((r) => result.get(r) ?? []);
const catalog: StarterCatalog = { schema: STARTER_CATALOG_SCHEMA, generatedAt: new Date().toISOString().slice(0, 10), entries };
const { entries: rows, ...head } = catalog;
writeFileSync(OUT, `${JSON.stringify(head, null, 2).replace(/\n\}$/, "")},\n  "entries": [\n${rows.map((e) => `    ${JSON.stringify(e)}`).join(",\n")}\n  ]\n}\n`);
process.stdout.write(`\n${entries.length} of ${REPOS.length} repositories, ${(bytes / 1e6).toFixed(0)} MB read\n${problems.map((p) => `! ${p}\n`).join("")}`);
