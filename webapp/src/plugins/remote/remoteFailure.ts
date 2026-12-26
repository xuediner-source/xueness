/** What to say about a connection over SSH that did not come about, and what to do about it. The codes are those of `connect-failure.ts`. */
import { t as tr, tf } from '../../i18n';

export type RemoteTarget = { host?: string; user?: string; port?: number; directory?: string };
export type RemoteFailureView = { title: string; advice: string; /** A command for the user's own terminal, on this computer or on the host. */ command?: string; where?: 'here' | 'host' };

const login = (target: RemoteTarget): string => `ssh ${target.port && target.port !== 22 ? `-p ${target.port} ` : ''}${target.user ?? ''}@${target.host ?? ''}`;

export function remoteFailureView(reason: string | undefined, target: RemoteTarget, message = ''): RemoteFailureView {
  switch (reason) {
    case 'ssh_missing': return { title: tr('这台电脑上没有 ssh 程序'), advice: tr('Windows 可以在「设置 → 系统 → 可选功能」里添加 OpenSSH 客户端，装好后重开 Xueness。') };
    case 'ssh_host_key': return { title: tr('这台电脑还不认得这台主机'), advice: tr('先在终端连一次，核对并确认主机指纹，再回来连接。'), command: login(target), where: 'here' };
    case 'ssh_host_key_changed': return { title: tr('主机的指纹跟上次不一样'), advice: tr('主机可能重装过，也可能有人在中间冒充。弄清楚原因之前，先不要连接。') };
    case 'ssh_auth': return { title: tr('主机不接受这台电脑的 SSH 密钥'), advice: tr('这里不会问密码。先设好密钥登录，让下面这条命令不输密码也能连上。'), command: login(target), where: 'here' };
    case 'ssh_refused': return { title: tf('主机拒绝了 {0} 端口的连接', [target.port ?? 22]), advice: tr('检查端口有没有填对，主机上的 SSH 服务有没有开。') };
    case 'ssh_name': return { title: tf('找不到主机「{0}」', [target.host ?? '']), advice: tr('检查主机地址有没有写错。') };
    case 'ssh_timeout': return { title: tr('主机没有回应'), advice: tr('检查网络、VPN 和防火墙，再试一次。') };
    case 'folder_missing': return { title: tf('主机上没有这个文件夹：{0}', [target.directory ?? '']), advice: tr('在「管理连接」里改成主机上已有的项目文件夹。') };
    case 'folder_broad': return { title: tr('这个文件夹太大了'), advice: tr('不能用整个磁盘。请在「管理连接」里改成一个项目文件夹。') };
    case 'xueness_missing': return { title: tr('主机上找不到 xueness 命令'), advice: tr('先在主机上安装 Xueness，并确认登录后能运行下面这条命令。'), command: 'xueness doctor', where: 'host' };
    case 'remote_off': return { title: tr('主机上的 Xueness 没有打开「远程」插件'), advice: tr('在主机上运行下面这条命令，再回来连接。'), command: 'xueness plugins enable remote', where: 'host' };
    case 'version': return { title: tr('两边的 Xueness 版本不兼容'), advice: tr('把这台电脑和主机上的 Xueness 都更新到最新版。') };
    case 'closed': return { title: tr('连接在主机回应之前就断了'), advice: tr('再试一次。还是不行，就在主机的项目文件夹里运行下面这条命令，看它说什么。'), command: 'xueness app-server --workspace-root .', where: 'host' };
    default: return { title: tr('没有连上'), advice: message };
  }
}

/** Why a saved form would be refused, in the words of the form. */
export function connectionProblem(fields: { id: string; host: string; user: string; port: number; directory: string }): string | null {
  if (!/^[A-Za-z0-9_-]{1,64}$/u.test(fields.id)) return tr('连接名称只能用英文字母、数字、- 和 _，最多 64 个字。');
  if (!/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/u.test(fields.host)) return tr('主机地址只填主机名或 IP，不要带 ssh://、用户名或端口。');
  if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(fields.user)) return tr('SSH 用户只能用英文字母、数字、- 和 _，而且不能以数字开头。');
  if (!Number.isInteger(fields.port) || fields.port < 1 || fields.port > 65535) return tr('端口要在 1 到 65535 之间。');
  if (!fields.directory.trim()) return tr('请填写主机上的项目文件夹。');
  return null;
}
