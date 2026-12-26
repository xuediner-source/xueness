/** Why a connector can not be used, in the reader's language. The names come from `ts/plugins/mcp/src/problems.ts`. */
import { t } from '../../i18n';

export type ConnectorFailure = { id: string; problem: string };
const TEXTS: Record<string, string> = {
  address: '地址不对：要以 https:// 开头，不能带用户名、密码或 #。',
  http_computer: '这是用 HTTP 连本机的地址。要用的话，请勾选「允许本机 HTTP」。',
  http_network: '这是局域网里的 HTTP 地址，内容不加密。要用的话，请勾选「允许局域网 HTTP」。',
  http_internet: '这个地址会不加密地连到外网，不能用。请改成 https，或直接填局域网里的 IP 地址。',
  env: '没有找到放密钥的环境变量，或者它是空的。',
  auth: '对方不接受密钥，或需要先登录授权。',
  not_found: '这个地址上没有 MCP 服务，请检查网址里的路径。',
  moved: '服务搬到了别的地址，请到它的网站查新的网址。',
  certificate: '对方的安全证书不受信任。',
  unreachable: '没有人应答：服务可能没开，或者网络不通。',
  timeout: '没有在时限内应答。',
  server: '对方服务内部出错，可以晚点再试。',
  not_mcp: '那里有应答，但不是 MCP 服务。请检查网址和传输方式。',
  refused: '对方拒绝了请求。',
  version: '对方用的协议版本，这里还不支持。',
  program: '程序启动不了：找不到它，或没有权限。请检查程序路径。',
  exited: '程序刚启动就结束了。可以在终端里用同样的命令运行，看看它说什么。',
  too_large: '对方的回复太大。',
  other: '连接失败。',
};
export const connectorProblemText = (problem: unknown): string => t(TEXTS[typeof problem === 'string' && Object.hasOwn(TEXTS, problem) ? problem : 'other']!);

/** A refused save names the problem of the address by its code; anything else keeps its own words. */
export function connectorSaveError(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code, name = typeof code === 'string' && code.startsWith('mcp_') ? code.slice(4) : '';
  return name && Object.hasOwn(TEXTS, name) ? connectorProblemText(name) : error instanceof Error ? error.message : String(error);
}
