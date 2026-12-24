import { isDict } from "@xueness/contracts";
import { createExecTool, failure, shellQuote, type ToolDefinition } from "@xueness/engine-tools";
import { checkDelivery, sessionDeliveryOptions, type Row } from "./delivery.ts";
import { importContract, deliveryFingerprint } from "./delivery-verification.ts";
import { importProbePath } from "./import-probe.ts";
import type { PlanningToolsOptions } from "./task-tools.ts";

/** What a verification found wrong, one line per file or module; also carried by the stream event. */
export function verificationGaps(result: Row): string[] {
  const data = isDict(result.data) ? result.data : {}, files = isDict(data.files) ? data.files : {}, imports = isDict(data.imports) ? data.imports : {};
  const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter(isDict) : [];
  const line = (value: unknown): string => String(value ?? "").replace(/\s+/gu, " ").trim().slice(0, 240);
  return [
    ...rows(files.missing).map(item => `${item.path ?? "answer"}: ${line(Array.isArray(item.missing) ? item.missing.join("; ") : "") || "check failed"}`),
    ...rows(imports.items).filter(item => item.passed !== true).map(item => `import ${item.path}: ${line([item.reason ?? "failed", item.stderr].filter(Boolean).join(" "))}`),
  ].slice(0, 12);
}

export function deliveryVerifyTool(options: PlanningToolsOptions): ToolDefinition<{ timeout_ms?: number }> {
  const invocation = (timeout: number) => {
    const spec = importContract(options.session() ?? {});
    return [process.execPath, importProbePath(), spec.silent ? "silent" : "output-allowed", String(timeout), ...spec.paths];
  };
  return {
    name: "delivery_verify", description: "Independently check declared saved outputs and explicitly requested Node module imports. Executes code through a real .mjs consumer under the normal exec permission. Never treat a CLI exit0 as proof of import or full correctness.",
    gate: "exec", mutating: true, concurrencySafe: false, alwaysLoad: true, requires: { exec: ["node"], fs: { read: ["workspace"], write: ["state", "temp"] } },
    inputSchema: { type: "object", additionalProperties: false, properties: { timeout_ms: { type: "integer", minimum: 1, maximum: 30000 } } },
    // Without a module to import nothing is executed: the declared files are read, and nobody is asked about that.
    runsNothing: () => !importContract(options.session() ?? {}).paths.length,
    subject: input => {
      const session = options.session() ?? {};
      if (importContract(session).paths.length) return invocation(input.timeout_ms ?? 10000).map(shellQuote).join(" ");
      const files = (Array.isArray(session.delivery_requirements) ? session.delivery_requirements : []).filter(isDict).map(item => item.path).filter((path): path is string => typeof path === "string");
      return ["delivery_verify", ...files].map(shellQuote).join(" ");
    },
    async run(input, env) {
      const session = options.session();
      if (!session) return failure("invalid_argument", "delivery verification needs a session");
      if (options.enabled?.("files") === false) return failure("plugin_disabled", "files plugin disabled");
      const spec = importContract(session);
      const bound = sessionDeliveryOptions(session);
      const officeText = options.officeText ?? bound?.officeText;
      const configuredRoots = typeof options.hostRoots === "function" ? options.hostRoots() : (options.hostRoots ?? []);
      const hostRoots = [...new Set([
        ...configuredRoots,
        ...(bound?.hostRoots ?? []),
        ...(Array.isArray(env.roots) ? env.roots.filter(root => root !== env.cwd) : []),
      ])];
      const files = await checkDelivery(env.cwd, session, "", {
        enabled: id => options.enabled?.(id) !== false,
        canRead: () => true,
        ...(officeText ? { officeText } : {}),
        ...(hostRoots.length ? { hostRoots } : {}),
      });
      let imports: Row = { status: "not_assessed", items: [] };
      if (spec.paths.length) {
        if (spec.paths.some(path => !deliveryFingerprint(env.cwd, path))) return failure("missing_import_target", "Save the declared module files before running import verification");
        const timeout = input.timeout_ms ?? 10000;
        const result = await createExecTool({ maxCaptureBytes: 64000 }).run({ argv: invocation(timeout), timeout_ms: timeout + 1000, auto_on_timeout: false }, env);
        try { const parsed: unknown = JSON.parse(result.output.replace(/^Exit code \d+\r?\n/, "")); if (isDict(parsed) && Array.isArray(parsed.items)) imports = parsed; }
        catch { imports = { status: "failed", items: spec.paths.map(path => ({ path, sha256: deliveryFingerprint(env.cwd, path), silent: spec.silent, passed: false, reason: result.output.slice(0, 1500) })) }; }
        imports = { ...imports, codeVersion: Number(session.delivery_code_version ?? 0) };
        session.delivery_verification = imports;
      }
      const missing = (Array.isArray(files.items) ? files.items : []).filter(isDict).filter(item => item.passed !== true).map(item => ({ path: item.path, missing: item.missing }));
      const data = { files: { status: files.status, missing }, imports }, ok = files.status !== "failed" && imports.status !== "failed";
      const gaps = verificationGaps({ data });
      return { ok, output: `Files: ${files.status}. Imports: ${imports.status}.\n${gaps.length ? gaps.map(gap => "- " + gap).join("\n").slice(0, 2400) : "Nothing missing."}\nThese checks do not establish full program correctness.`, data,
        ...ok ? {} : { error: { code: "delivery_verification_failed", message: `${gaps.length} item(s) not met: ${gaps.join(" | ").slice(0, 900)}` } } };
    },
  };
}
