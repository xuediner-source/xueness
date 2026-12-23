import React, { useEffect, useRef, useState } from "react";
import { Sparkle, Undo2 } from "lucide-react";
import { t as tr } from "../../i18n";
import { getRunChoices, post } from "../../xuenessBridge";
import "./prompt-refine.css";

/** A few words need no rewriting, and a slash command must stay exactly as typed. */
export const canRefine = (text: string): boolean => { const value = text.trim(); return value.length >= 12 && value.length <= 8000 && !value.startsWith("/"); };

const REASONS: Readonly<Record<string, string>> = {
  no_model: "当前没有启用模型请求。",
  no_text: "模型没有给出可用的改写，原文没有变。",
};

/**
 * Rewrites the draft with the model that is selected, on request. The original
 * stays one click away until the text is edited or sent.
 */
export function PromptRefine({ text, scope, sessionId, disabled, onReplace }: {
  text: string;
  /** Which draft this is: an answer that arrives after a switch must not land in another one. */
  scope: string;
  sessionId?: string;
  disabled: boolean;
  onReplace: (text: string) => void;
}): React.JSX.Element | null {
  const [state, setState] = useState<{ scope: string; busy: boolean; before: string; after: string; error: string }>({ scope, busy: false, before: "", after: "", error: "" });
  const current = useRef({ scope, text });
  current.current = { scope, text };
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [scope]);
  const own = state.scope === scope ? state : { scope, busy: false, before: "", after: "", error: "" };
  const refined = own.after !== "" && own.after === text;

  const refine = async () => {
    const asked = current.current, controller = new AbortController(), choices = getRunChoices();
    request.current?.abort();
    request.current = controller;
    setState({ scope: asked.scope, busy: true, before: "", after: "", error: "" });
    try {
      const { text: better } = await post<{ text: string }>("/api/composer/refine", { text: asked.text, sessionId, providerId: choices.provider_id, model: choices.model }, controller.signal);
      if (controller.signal.aborted || current.current.scope !== asked.scope) return;
      // Typed on while waiting: the person's own words win.
      if (current.current.text !== asked.text) { setState({ scope: asked.scope, busy: false, before: "", after: "", error: tr("等待时你改过内容，所以没有替换。") }); return; }
      onReplace(better);
      setState({ scope: asked.scope, busy: false, before: asked.text, after: better, error: "" });
    } catch (error) {
      if (controller.signal.aborted) return;
      const code = (error as { code?: unknown } | null)?.code, reason = typeof code === "string" ? REASONS[code] : undefined;
      setState({ scope: asked.scope, busy: false, before: "", after: "", error: tr(reason ?? "润色没有成功，原文没有变。") });
    }
  };

  if (!own.busy && !refined && !own.error && (disabled || !canRefine(text))) return null;
  return (
    <span className="xn-prompt-refine" data-testid="prompt-refine">
      {own.error && <span className="xn-prompt-refine__note" role="alert">{own.error}</span>}
      {refined
        ? <button type="button" onClick={() => { onReplace(own.before); setState({ ...own, after: "", before: "" }); }}><Undo2 size={13} aria-hidden="true" />{tr("换回原文")}</button>
        : own.busy
          ? <button type="button" onClick={() => { request.current?.abort(); setState({ ...own, busy: false }); }} aria-label={tr("停止润色")} title={tr("停止润色")}><Sparkle size={13} aria-hidden="true" className="xn-prompt-refine__busy" />{tr("正在润色…")}</button>
          : !disabled && canRefine(text) && <button type="button" onClick={() => void refine()} title={tr("用当前模型把这段话改得更清楚，不添加新要求；可以换回原文")}><Sparkle size={13} aria-hidden="true" />{tr("润色")}</button>}
    </span>
  );
}
