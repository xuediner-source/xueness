/** Why a saved model can not be used yet: the server names the problem, the page says it. */
import { t, tf } from '../../i18n';

const TEXT: Record<string, string> = {
  address: '接口地址不完整，或带了多余的参数。',
  http_computer: '地址用的是 HTTP，还没有允许这个配置连接本机。',
  http_network: '地址用的是未加密 HTTP，还没有允许这个配置连接局域网里的机器。',
  http_internet: '公网地址必须用 https，否则密钥和对话会明文传输。',
  key: '还没有填写 API 密钥。',
  model: '还没有填写模型名称。',
  other: '有一项设置不可用，请打开这个配置检查。',
};
export const modelProblemText = (problem: string): string => t(TEXT[problem] ?? TEXT.other!);

type Offered = { id: string; name: string; configured: boolean; problem?: string };
/** What stands in the way of sending: about the chosen model, or, with no usable model at all, about the first one that is nearly ready. */
export function unusableModelReason(models: readonly Offered[], chosenId: string): string | null {
  const chosen = models.find(model => model.id === chosenId);
  const model = chosen ? (chosen.configured ? undefined : chosen) : models.some(item => item.configured) ? undefined : models.find(item => item.problem);
  return model?.problem ? tf('「{0}」还不能用：{1}', [model.name, modelProblemText(model.problem)]) : null;
}
