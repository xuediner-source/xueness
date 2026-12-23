/** What a composer starts with before the person picks anything; shared by the main conversation and split panes. */
import type { RunChoices } from '../../xuenessBridge';
import { runtimeProfileFromSession, type ComposerModel } from '../../xuenessComposer';
import type { WorkbenchSession } from '../../xuenessWorkbench';
import type { DefaultModelSelection } from '../providers/providerApi';

/** What the conversation last ran with. `keepModel` is false when its model is no longer offered. */
export function sessionRunChoices(session: WorkbenchSession, keepModel = true): Partial<RunChoices> {
  const selection = session.model_selection;
  return {
    persistent: session.persistent_mode === true,
    ...(selection && keepModel ? {
      provider_id: selection.provider_id || undefined,
      model: selection.model || undefined,
      reasoning_effort: selection.reasoning_effort || undefined,
    } : {}),
    runtime_profile: runtimeProfileFromSession(session.runtime_profile),
    ...(session.permission_mode ? { permission_mode: session.permission_mode } : {}),
    mode: session.mode === 'plan' ? 'plan' : 'build',
  };
}

/**
 * The model of a run nobody chose one for. The saved default (providers.default_selection) comes first,
 * as the server resolves it; then the environment's model, which needs no choice (null); then the first profile.
 */
export function usualRunChoices(models: readonly ComposerModel[], saved: DefaultModelSelection | null): Partial<RunChoices> | null {
  const preferred = saved?.providerId ? models.find(model => model.configured && model.id === saved.providerId) : undefined;
  if (preferred) return { provider_id: preferred.id, model: saved?.model || undefined, reasoning_effort: saved?.reasoningEffort || undefined };
  if (models.some(model => model.id === '' && model.configured)) return null;
  const first = models.find(model => model.configured);
  return first ? { provider_id: first.id || undefined, model: undefined, reasoning_effort: undefined } : null;
}
