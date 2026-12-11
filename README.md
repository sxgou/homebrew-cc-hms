# cc-hms

在 HarmonyOS PC 上运行**最新版 Claude Code（2.1.337）**的非官方启动器。

> **免责声明（摘要）**：本项目与 Anthropic PBC 无任何隶属、赞助或背书关系，不分发、
> 不托管 Claude Code 的代码或二进制。使用需自备合法账号，并遵守 Anthropic 的服务条款。
> 完整条款见 [免责声明](#免责声明)。

## 背景

官方从 2.1.113 起只发单个二进制包。本项目不直接运行它，而是取出其中打包的 **JS 模块图**，
交给 HarmonyBrew 提供的 Bun 执行，再用 `ant-polyfill.js` 补齐官方私有的
`Bun.ant.CellSegmenter` 原生契约：

> 官方 2.1.337 包的 JS 模块图（从二进制中解出）+ HarmonyBrew 提供的 Bun + `ant-polyfill.js`。

官方二进制**只被读取，从不执行**。项目同时提供 **Homebrew 自定义 tap 公式**
（`cc-hms`），把整套方案封装成一条 `brew install`。公式与任何 bottle 都不含 Anthropic
的代码或二进制，详见 [docs/CUSTOM-TAP.md](docs/CUSTOM-TAP.md)。

## 使用与配置规则

### 前置条件

| 项 | 要求 |
|---|---|
| 系统 | HarmonyOS PC（arm64） |
| 包管理 | HarmonyBrew（Homebrew 的鸿蒙移植版），见下方安装步骤 |
| 运行时 | HarmonyBrew 核心 tap 的 `bun`（公式会自动依赖，无需单独安装） |
| 账号 | 你自己的 Claude 订阅或 API 凭证 |
| 网络/磁盘 | 首次运行下载约 185 MB；解包缓存约 100 MB |

### 第 0 步：安装 HarmonyBrew

全新的机器上先装 HarmonyBrew（官方安装指南：
<https://atomgit.com/Harmonybrew/docs/blob/main/zh-CN/user/install.md>）。

1. 在“设置 → 系统 → 开发者选项”中打开开发者选项；在“设置 → 隐私和安全 → 高级”中
   打开“运行来自非应用市场的扩展程序”。
2. 在终端中执行官方安装脚本：

   ```sh
   zsh -c "$(curl -fsSL https://harmonybrew.atomgit.com/install.sh)"
   ```

3. 按脚本提示把 brew 加入 PATH：

   ```sh
   echo 'eval "$(/storage/Users/currentUser/.harmonybrew/bin/brew shellenv)"' >> ~/.zshrc
   eval "$(/storage/Users/currentUser/.harmonybrew/bin/brew shellenv)"
   ```

4. 确认可用：`brew --version`。以后每个新终端都会自动加载（也可以先 `brew update`）。

### 第 1 步：安装 cc-hms

```sh
brew tap sxgou/cc-hms
brew trust sxgou/cc-hms
brew install cc-hms
cc-hms --version    # 首次会下载并解包，最后输出 2.1.337 (Claude Code)
```

说明：

- 仓库按 Homebrew 约定命名为 `homebrew-cc-hms`，所以 `brew tap sxgou/cc-hms`
  不需要再带 URL。
- HarmonyOS 上使用普通 `brew install`；`--build-from-source`、`--build-bottle`、
  `brew fetch` 会被 HarmonyBrew 拒绝，不要写进安装命令。
- 公式的源码 `url` 指向本仓库的 tag 归档（约 30 KB），安装时不会下载 Anthropic
  的包；官方包只在首次运行时下载。
- 安装前缀只有本项目的启动器、polyfill 与解包工具（12 个文件，约 60 KB），
  不含任何 Anthropic 产物。
- 公式依赖核心 tap 的 `bun`，`brew install` 会一并装好；不需要另外准备运行时。

### 首次运行

第一次运行 `cc-hms` 时：

1. 从 **npm 官方 registry** 下载
   `@anthropic-ai/claude-code-linux-arm64-musl-2.1.337.tgz`（约 185 MB）；
2. 校验公式中固定的 sha256（`6459d3fa…e392`），不匹配立即删除并报错；
3. 用 `tar` 解出 `package/claude`，再由 `extract337.js --auto` 解出内嵌 JS 模块图，
   `rewrite-hyb.js` 改写虚拟路径；
4. 产物写入 `${XDG_CACHE_HOME:-$HOME/.cache}/cc-hms/<version>`（约 100 MB），
   最后跑一次 `--version` 冒烟检查，失败就不留下“看起来已完成”的缓存。

官方二进制只被读取，从不执行。之后每次启动直接使用缓存，热启动约 2 秒。
缓存按版本分目录：升级公式不会继续用旧 bundle，正在运行的旧会话也不会被抽掉文件。

### 配置（环境变量）

一般**不需要**设置任何变量。仅在离线、调试或自定义运行时使用：

| 变量 | 作用 | 默认 |
|---|---|---|
| `CC_HMS_TARBALL` | 用本地已有的 tgz（仍会校验 sha256） | 从 registry 下载 |
| `CC_HMS_FORCE=1` | 忽略已完成缓存，强制重新下载/解包 | 不强制 |
| `CC_HMS_BUN` | 指定别的 bun 可执行文件 | `PATH` 中的 `bun` |
| `CC_HMS_ALLOW_ANY_DIR=1` | 允许把缓存解到非 `<version>` 目录（仅手动调试） | 不允许 |
| `XDG_CACHE_HOME` | 缓存根目录 | `$HOME/.cache` |
| `XDG_RUNTIME_DIR` | 私有 socket/临时目录 | 缓存下的 `run/` |

配置规则：

- 不要把这些变量写进 shell profile，除非你明确需要离线或调试模式。
- **不要把 `ANTHROPIC_AUTH_TOKEN`、API key 或任何凭证写进本仓库、脚本或提交记录。**
- 缓存目录是本机私有数据，包含解包产物，**不要打包、上传或分享**。

### 日常使用

- 启动用 `cc-hms`，**不会替换/覆盖原来的 `claude`**，两者并存。
- 首次进入某个目录会照常出现"是否信任此文件夹"的提示。
- 自动更新已关闭（启动器设置 `DISABLE_AUTOUPDATER=1`）；升级请更新公式。
- 登录与凭证沿用 Claude Code 自身的方式（订阅登录或 API key），启动器只清理从父会话
  继承的 `CLAUDE_*` 标记，不会改动 `ANTHROPIC_*` 凭证。
- 卸载：`brew uninstall cc-hms`；缓存可手动删除 `~/.cache/cc-hms`。
- 不想再用了直接不要再运行 `cc-hms` 即可，本方案不修改系统里的任何其他文件。

### 使用规则

1. 仅用于你有权使用的账号和凭证。
2. 遵守 Anthropic 的服务条款与使用政策；本项目不绕过任何付费、鉴权或技术保护措施。
3. 不得将本项目用于侵权、规避限制或其他违法用途。
4. 不要重新分发缓存中的 bundle、官方 tarball 或任何解包产物。
5. 商业使用或大规模分发前，请自行评估合规风险并咨询专业律师。

## 升级

`tools/bump.js` 把版本抬升收敛成两步（默认 dry-run，不改文件，也不会 commit/push）：

```sh
bun tools/bump.js             # 查 npm latest → 下载 tgz → 打印改动和 sha256
bun tools/bump.js --write     # 改 tools/setup-cache.js，并在 HEAD 打 tag cc-hms-<版本>
git push origin cc-hms-<版本>    # 只推 tag，main 不动
bun tools/bump.js --finish    # 抓取该 tag 归档算 sha256，改写公式的 url/sha256/version
git add Formula/c/cc-hms.rb tools/setup-cache.js
git commit -m "formula: <版本>"
git push origin main
```

然后 `brew update && brew upgrade cc-hms`。下一次启动会自动为新版本下载并解包到
`cc-hms/<新版本>/`，旧缓存原样保留，可以直接删掉以回收空间。

tag 必须在版本提交**之前**打：公式的 `url` 指向本仓库的 tag 归档，归档里的公式副本
又含它自己的 sha256，形成自指，所以只能先推 tag、再算归档哈希、最后改公式。
离线或本地测试可以加 `--tarball=<tgz>`；`--finish --archive=<归档>` 可跳过下载。

**上游从 2.1.339 起改成 AOT 打包**：官方二进制把程序主体编译成 `BUNAOT01` 镜像，`.bun`
里只剩入口桩和资源，没有可提取的 JS 模块图，混合运行方式无法使用。`bump.js` 下载后会检测
这一点并直接拒绝；本项目可用的上游版本停在 **2.1.337**。原因与证据见
[docs/REPRODUCE.md](docs/REPRODUCE.md) 第 1.2 节。

`bump.js` 只负责打包和版本号。如果新版又引入 `Bun.ant.*` 原生接口，`--version` 可能
通过而 TUI 异常，这时仍要按 [docs/REPRODUCE.md](docs/REPRODUCE.md) 第 7 节补 polyfill。

只改了本项目代码、没换 Claude Code 版本时，不必动 `version`：把公式的 `revision`
加一（没有就从 1 开始）再推送，`brew upgrade cc-hms` 就会重装。

手动步骤（不用脚本时）：更新公式里的 `version`、`tools/setup-cache.js` 的
`VERSION` / `URL` / `SHA256`（新版本删掉或重置 `revision`），tag 顺序同上。

公式带 `livecheck`，跟踪的是 npm 上 Claude Code 的 latest，而不是本仓库的 tag。
本机 rubygems 镜像鉴权有问题时 `brew livecheck` 会失败（同 `brew test`），
这时直接看 <https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64-musl/latest>。

完整步骤（偏移定位 → 提取 → 改写 → 验证 → 排错）见 [docs/REPRODUCE.md](docs/REPRODUCE.md)。

## 已知问题

- **用 `bun --preload` 启动时会先打 `error: Cannot read directory "/storage/Users/": EPERM`**：
  Bun 的 `--preload` 启动路径会扫描 cwd 祖先目录，鸿蒙上 `/storage/Users` 是 711（可穿过、
  不可列）。本项目改用入口模块 `hyb-entry.js`（同样先加载 polyfill），不触发该扫描。
- **`this.sgrKeys.length` TypeError**：polyfill 必须按官方契约原地维护
  `graphemes / sgrKeys / sgrCloseKeys / uris` 四个持久数组，不能每次调用重建。
- **看起来「画完就卡死」**：多数是自己加的调试语句在错误对象上取属性、异常被吞掉。
  排查时先确认 `patches=0` 是否只是内容未变的正常帧。
- **跨会话消息「不安全」警告**：2.1.337 要求 socket 目录属主为自己/root 且非组可写，
  `/tmp` 本身不满足；私有目录 + `--messaging-socket-path` 可消除。
- **`/exit` 在 pty 测试里进程不返回**：属于测试台现象，真实终端以用户实测为准。
- **`brew test` 报 rubygems 鉴权失败**：本机 gem 镜像的环境问题，不是公式问题。

## 安全注意

- 不要提交 `~/.claude.json`、`~/.claude/settings.json` 或任何含 `ANTHROPIC_AUTH_TOKEN`
  的文件；令牌只存在于本机用户配置中。

## 目录结构

```
Formula/c/cc-hms.rb  Homebrew 自定义 tap 公式（运行时下载官方包并解包，安装前缀无 Anthropic 内容）
hybrid/
  ant-polyfill.js      Bun.ant.CellSegmenter 的 JS 实现（segment / paint / setCell + 持久数组契约）
  hyb-entry.js         入口模块：先 import polyfill 再 import cli.js（避免 Bun --preload 的 EPERM 扫描）
  cc-hms.sh     开发/调试用启动脚本：环境清理、私有 socket 目录（运行时用 PATH 中的 bun）
docs/
  REPRODUCE.md         复现与升级手册：根因、bunfs 偏移推导、polyfill 契约、排错表
  CUSTOM-TAP.md        tap 目录要求、HarmonyOS 构建限制、Homebrew 安装语义坑、发布步骤
tools/
  bunfs-offsets.js     从 ELF 的 .bun 段自动推导 SEC/BC/MOFF/MLEN（换版本用）
  extract337.js        从官方二进制包中解出内嵌的 JS 模块图（bunfs），支持 --auto
  rewrite-hyb.js       把模块图里的 /$bunfs/root/… 路径改写成安装目录绝对路径
  setup-cache.js       公式首次运行用：下载官方 tgz → 校验 sha256 → 解包到用户缓存
  bump.js              版本抬升：查 npm latest、算 sha256、分两阶段改 setup-cache/公式并打 tag
  envrun.sh            仅设置混合环境的包装器（跑测试或不直接跑 cli.js 时用）
  pty_drive.py         pty 测试驱动：应答终端能力查询，驱动 TUI 并抓屏
```

## 免责声明

1. **非官方项目**：本项目由个人维护，与 Anthropic PBC 无任何隶属、赞助或背书关系。
   "Claude"、"Claude Code" 是 Anthropic 的商标，此处仅作指示性说明，表示兼容性。
2. **不含官方软件**：本仓库、Homebrew 公式及 bottle 均不含 Claude Code 的代码、二进制或
   解包产物。首次运行时由用户机器从 npm 官方 registry 下载，并校验发布方固定的 sha256。
3. **需自备账号**：使用前需自行取得合法的 Claude 账号或 API 凭证，并遵守 Anthropic 的
   服务条款与使用政策。本项目不绕过任何付费、鉴权或技术保护措施。
4. **按"现状"提供**：不对本项目提供任何明示或默示担保，包括适销性、特定用途适用性和
   不侵权担保。作者不对数据丢失、账号受限、服务中断或任何直接/间接损失承担责任。
5. **可能失效**：Claude Code 的打包方式或条款随时可能变化，本项目可能随之失效或被停止
   维护，恕不另行通知。
6. **风险自担**：请在遵守当地法律与 Anthropic 条款的前提下使用；不得用于侵权、规避限制
   或其他违法用途。
7. **商标与内容归属**：所有 Anthropic 相关内容归 Anthropic 所有；本项目仅包含独立编写的
   启动器与解包工具。
8. **非法律意见**：README 与文档中关于合规的说明仅为工程视角的梳理，不构成法律意见。

## 许可证

本仓库代码未声明开源许可证。除本仓库随附的方式外，不授予复制、修改或再分发许可。

## 参考

- HarmonyBrew 安装指南：
  https://atomgit.com/Harmonybrew/docs/blob/main/zh-CN/user/install.md
- HarmonyBrew 自定义 tap 说明：
  https://atomgit.com/Harmonybrew/docs/blob/main/zh-CN/contributor/custom-tap.md
- HarmonyBrew 贡献指南：
  https://atomgit.com/Harmonybrew/docs/blob/main/zh-CN/contributor/contributing.md
- Anthropic 法律与条款：https://www.anthropic.com/legal
