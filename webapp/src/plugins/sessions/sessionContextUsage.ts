import type { WorkbenchSession } from '../../xuenessWorkbench';
import type { ComposerModel } from '../../xuenessComposer';
import type { RunChoices } from '../../xuenessBridge';
import { contextUsageReading, contextUsedTokens } from './ContextUsageRing';

function sameModel(session: WorkbenchSession, model: ComposerModel | undefined, choices: RunChoices): boolean {
  const selection = session.model_selection;
  return !!selection && (selection.provider_id ?? '') === (choices.provider_id ?? '') && selection.model === (choices.model ?? model?.model);
}

/** The old request's count must not be paired with a newly selected model. */
export function sessionContextUsage(session: WorkbenchSession | null | undefined, model: ComposerModel | undefined, choices: RunChoices) {
  if (!session || !sameModel(session, model, choices)) return null;
  return contextUsageReading({
    reportedInputTokens: session.runtime_activity?.reportedInputTokens,
    estimatedInputTokens: session.runtime_budget?.estimatedInputTokens,
    contextWindow: session.runtime_budget?.contextWindow ?? model?.contextWindow,
    inputBudgetTokens: session.runtime_budget?.inputBudgetTokens,
  });
}

/** The latest request's input size, for when no capacity is known to compare it with. */
export function sessionContextUsedTokens(session: WorkbenchSession | null | undefined, model: ComposerModel | undefined, choices: RunChoices): number | null {
  if (!session || !sameModel(session, model, choices)) return null;
  return contextUsedTokens({
    reportedInputTokens: session.runtime_activity?.reportedInputTokens,
    estimatedInputTokens: session.runtime_budget?.estimatedInputTokens,
  });
}
