/**
 * The swarm these settings allow, drawn as its members' lines: one line per member, a mark per turn, bright lines
 * for those that may run at once, and the model each one uses. It changes with every setting on the page.
 */
import React from "react";
import { t as tr, tf } from "../../i18n";
import { ROLE_LABELS, type SwarmRole, type SwarmSettingsValue } from "./swarmApi";
import { COORDINATOR_GLYPH, memberColorRgb, VERIFIER_GLYPH, WORKER_GLYPHS } from "./swarmGlyphs";

type Line = { key: string; role: SwarmRole; glyph: string; label: string; model: string };

export function planLines(settings: Pick<SwarmSettingsValue, "maxMembers" | "coordinatorModel" | "workerModels" | "verifierModel">, nameOf: (choice: { providerId: string; model: string | null } | null | undefined) => string): Line[] {
  const verifier = settings.maxMembers > 2, workers = Math.max(1, settings.maxMembers - 1 - (verifier ? 1 : 0)), pool = settings.workerModels;
  return [
    { key: "coordinator", role: "coordinator", glyph: COORDINATOR_GLYPH, label: tr(ROLE_LABELS.coordinator), model: nameOf(settings.coordinatorModel) },
    ...Array.from({ length: workers }, (_, index): Line => ({ key: `worker-${index + 1}`, role: "worker", glyph: WORKER_GLYPHS[index]!, label: workers === 1 ? tr(ROLE_LABELS.worker) : tf("工作者 {0}", [index + 1]), model: nameOf(pool.length ? pool[index % pool.length] : null) })),
    ...(verifier ? [{ key: "verifier", role: "verifier" as const, glyph: VERIFIER_GLYPH, label: tr(ROLE_LABELS.verifier), model: nameOf(settings.verifierModel) }] : []),
  ];
}

export function SwarmPlanFigure({ settings, nameOf }: { settings: SwarmSettingsValue; nameOf: Parameters<typeof planLines>[1] }): React.JSX.Element {
  const lines = planLines(settings, nameOf), together = settings.maxActive ?? 2;
  return <figure className="xn-swarm-plate xn-swarm-plan" data-testid="swarm-plan-figure">
    <ul>{lines.map((line, index) => <li key={line.key} data-running={index > 0 && index <= together || undefined} style={{ color: `rgb(${memberColorRgb(line.key, line.role).join(" ")})` }}>
      <span className="xn-swarm-diagram__glyph" aria-hidden="true">{line.glyph}</span><strong>{line.label}</strong>
      <i aria-hidden="true" style={{ "--turns": settings.memberMaxTurns } as React.CSSProperties} />
      <small title={line.model}>{line.model}</small>
    </li>)}</ul>
    <figcaption>
      <span>{settings.maxActive === null ? tr("同时运行：自动（本机模型 1 个，接口 2 个）") : tf("同时运行 {0} 个", [settings.maxActive])}</span>
      <span>{tf("每条线最多 {0} 轮，每轮 {1} 步", [settings.memberMaxTurns, settings.memberMaxSteps])}</span>
      <span>{tf("{0} 分钟后停下", [settings.wallMinutes])}</span>
    </figcaption>
  </figure>;
}
