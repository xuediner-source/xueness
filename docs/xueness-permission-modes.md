# 会话权限设置

会话过程中可从标题栏的权限菜单切换设置。审批卡支持允许一次、项目内允许、完全访问、拒绝，以及补充处理方式；选择作用域按卡片提示生效。

审批卡用数字键或上下键选择，回车确认。焦点还在空的输入框里时也一样；如果你其实想写字，接着打就行，之前按的数字会回到输入框，不会替你批准任何东西。输入框里已经有文字时，按键只属于输入框。

| 设置 | 行为 |
|---|---|
| 计划 | 只读并先形成计划。 |
| 变更前确认 | 文件和命令变更按当前规则请求确认。 |
| 自动编辑 | 自动编辑文件；其它操作继续按规则确认。 |
| 守护执行 | 常规命令自动执行，危险的和看不懂的命令逐次确认，见[下文](#守护执行会问什么)。 |
| 完全访问 | 跳过应用内 disallow、deny、ask、alwaysAsk、远程逐项确认与工具工作区路径限制，不再逐条审批。 |

切回其它模式后恢复相应规则。完全访问的调用授权由宿主在内存中签发，模型、请求参数和状态文件不能自行伪造该能力。插件生命周期、HTTP 身份/Origin/CSRF、操作系统权限及工具输入、编码、版本和原子写入契约继续生效。

旧 CLI `--allow-write`、`--allow-edit`、`--allow-exec` 等参数继续用于显式授权当前运行；持久会话设置和 CLI 参数以当前入口帮助为准。功能由 permissions 基础设施以及 planning、sessions、files、remote 等所属插件共同落实，不应通过修改配置文本绕过批准入口。

有的工具平时要执行命令，但某一次调用并不执行，例如只核对已保存文件的 `delivery_verify`。工具可以为这样的调用声明「不执行任何东西」（`runsNothing`），宿主就不再为它弹出普通确认。拒绝规则、`alwaysAsk`、计划模式和守护执行照常生效，MCP 工具不能作这个声明。

## 守护执行会问什么

守护执行自己读命令，PowerShell、命令提示符（cmd）和 Bash 都读得懂：别名（`rm`、`ri`、`iex`…）、参数的简写、嵌套的 `powershell -Command`、`cmd /c`、`bash -c`、`Invoke-Expression`、管道和脚本块里的命令都会看，编码过的 `-EncodedCommand` 先解码再看。写在前面的 `noglob`、`nocorrect`、`repeat`、`caffeinate`、`arch` 会先去掉，再看后面真正的命令，拒绝规则也一样。用 `echo`、`printf` 写进脚本文件的内容，也按命令来读。下面这些会先问，卡片上用一句话说明为什么：

| 会问的 | 例子 |
| --- | --- |
| 删除整个文件夹或一批文件，一次清空多个文件 | `Remove-Item -Recurse`、`rd /s /q`、`rm -rf`、`find … -delete`、`robocopy /MIR`、`rsync --delete` |
| 丢掉还没提交的改动 | `git reset --hard`、`git checkout .`、`git restore .`、`git clean -f`、`git stash drop` |
| 覆盖或改写提交历史 | `git push --force`、`git branch -D`、`git filter-branch`、清理 reflog |
| Mac 上抹掉磁盘、删除快照、改系统安全设置、用 AppleScript 删东西或关机 | `diskutil eraseDisk`、`tmutil deletelocalsnapshots`、`csrutil disable`、`osascript -e 'tell application "Finder" to empty trash'` |
| 删除数据库、容器或远端的东西，公开发布 | `docker volume rm`、`gh repo delete`、`npm publish` |
| 改动磁盘、分区、系统设置、大范围的文件权限 | `Format-Volume`、`diskpart`、`reg delete`、`chmod -R 777 /` |
| 按名称结束程序、关机重启、用管理员权限运行 | `Stop-Process -Name`、`shutdown`、`Start-Process -Verb RunAs` |
| 直接运行从网上下载的内容 | `irm … \| iex`、`curl … \| sh` |
| 要到运行时才知道会执行什么 | `& $程序`、`iex $文字` |

它只读命令的文字，不是沙箱：程序自己在里面做什么，它看不到。

## 批准卡片显示什么

多行命令按行显示，看得出哪一行是注释、哪一行会执行。看不见的字符（零宽字符、改变文字方向的字符）、一长串空格和成片的空行会标出来，不会把后面的内容推到看不见的地方。很长的命令只收起中间，写明还有多少行或多少字，点「显示完整命令」看全部。

## 终端里的「始终允许」规则

规则按你写的文字匹配命令。命令交给 PowerShell 时，只有 PowerShell 读出来的命令和规则看到的完全一样，规则才生效；例如用弯引号（`‘ ’ “ ”`）藏进第二条命令，就不会被宽泛的规则放行，而是照常问你。拒绝规则不分大小写，也管别名、完整路径，以及交给 `cmd /c`、`powershell -Command`、`iex` 和 `Start-Process` 的命令。

连接器的工具名带大写、点、连字符或中文时，也可以选「始终允许」。

## 计划模式

计划模式只读。看图片（`inspect_image`）只读取你给的图片，所以在计划模式里也能用，仍然按设置先问你。

## 蜂群计划与成员权限（2026-11-14）

- `swarm_start` 按 `exec` 门类检查，并且总是询问（`alwaysAsk`，不能记成规则）：用户一次批准整个蜂群计划。计划模式拒绝启动蜂群；完全访问模式按上表跳过这次询问；CLI 中 `--allow-exec` 视为批准。
- 成员在自己的权限会话里运行：只允许写计划里自己拥有的路径、只允许按原样运行列出的命令，其它一律由总是拒绝的审批者拒绝。**完全访问模式下也一样**（项目所有者决定）：归属是成员之间的约定，不是审批。见 [蜂群](xueness-swarm.md)。
- 工具调用判定不是权限闸门：它不改变任何模式的审批；修正后的调用照常经过参数校验和权限检查。见 [工具调用判定](xueness-tool-judge.md)。
