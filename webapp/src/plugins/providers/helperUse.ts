/** A model that does not chat works for one of the helpers: it is put to use in that helper's own settings. */
import { t as tr, tf } from '../../i18n';
import { post } from '../../xuenessBridge';
import { errorText } from './providerDraft';
import type { ProviderSummary } from './providerApi';

/** Answers with what to tell the person; what went wrong is thrown in words for a person. */
export async function useForHelper(provider: ProviderSummary): Promise<string> {
  const voice = provider.kind === 'transcription';
  try {
    await post(voice ? '/api/voice/settings' : '/api/tool_judge/settings', { source: 'profile', profile: { providerId: provider.id, model: provider.model } });
    return tr(voice ? '实时语音现在用它转写。' : '工具调用判定现在用它。');
  } catch (reason) {
    const message = errorText(reason);
    throw message.startsWith('plugin disabled') ? new Error(tf('「{0}」插件没有打开，先在插件里打开它。', [tr(voice ? '实时语音' : '工具调用判定')])) : reason;
  }
}
