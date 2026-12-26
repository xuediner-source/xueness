/** What went wrong in the last run, in the reader's language. */
import { getLocale, t, tf } from '../../i18n';

/** The part of a session's `model_failure` that is shown; the server wrote both sentences (plugins/providers/src/failure-text.ts). */
export type ModelFailure = { messageZh?: string; message?: string };

/** Both sentences travel with a failed session and with a failed connection test. */
export function modelFailureText(failure: unknown): string {
  if (!failure || typeof failure !== 'object') return '';
  const { messageZh, message } = failure as ModelFailure, text = getLocale() === 'en' ? message : messageZh;
  return typeof text === 'string' ? text : '';
}

/** `ts/plugins/sessions/src/run-errors.ts` answers in short fixed sentences. */
const ANSWERS: Record<string, string> = {
  'The model service is unavailable from this network region': '模型服务不对你所在的地区开放。',
  'The conversation exceeds the model context limit; compact it or start a new conversation': '对话超过了模型的上下文上限，请压缩上下文或新建会话。',
  'The model service rejected the request due to a context limit': '对话超过了模型的上下文上限，请压缩上下文或新建会话。',
  'The model service rejected the request': '模型服务拒绝了请求，请检查模型和请求设置。',
  'The model service endpoint was not found': '模型服务找不到这个地址或模型，请检查接口地址和模型名称。',
  'The model request timed out': '模型请求超时，请检查连接后重试。',
  'The model service rate-limited the request': '模型服务请求过于频繁，请稍后重试。',
  'The model service is not ready': '模型服务还没有准备好，请确认它已经启动。',
  'The model service returned an error': '模型服务发生错误，请稍后重试。',
  'Could not connect to the model service': '无法连接模型服务，请检查网络后重试。',
  'The model service returned an invalid response': '模型服务的回答不符合接口格式，无法读取。',
  'The model service returned an HTTP error': '模型服务返回了错误，请稍后重试。',
  'The model request failed': '模型请求失败，请检查模型配置后重试。',
  'Local stream callback failed': '处理模型回答时出了错，请重试。',
  'Session state could not be saved locally': '会话没能保存到本机，请检查磁盘空间和文件夹权限。',
  'A local file operation failed': '读写本机文件时出了错，请检查磁盘空间和文件夹权限。',
  'Run failed': '这次运行出了错，没有完成。',
};
/** A run's answer without its reference number for the log, which means nothing to a reader when the reason is known. */
export function runErrorText(message: string): string {
  const parts = /^(.*?)(?: \(HTTP (\d{3})\))?(?: \(reference ([\w-]+)\))?$/su.exec(message), known = parts && ANSWERS[parts[1]!];
  if (!known) return message;
  const status = parts[2] ? tf('（HTTP {0}）', [parts[2]]) : '';
  return t(known) + status + (parts[1] === 'Run failed' && parts[3] ? tf('（编号 {0}）', [parts[3]]) : '');
}

/** The recorded failure of the model first: it says more than the answer and is still there after a reload. */
export function runFailureText(session: { status: string; model_failure?: unknown } | null | undefined, runError = ''): string {
  if (session?.status === 'provider_error') return modelFailureText(session.model_failure) || runErrorText(runError) || t('模型连接失败，可以重试。');
  return runErrorText(runError);
}
