# Claude-For-HarmonyOS

在 HarmonyOS PC 上运行**最新版 Claude Code（2.1.337）**的非官方项目。

> **免责声明（摘要）**：本项目与 Anthropic PBC 无任何隶属、赞助或背书关系，不分发、
> 不托管 Claude Code 的代码或二进制。使用需自备合法账号，并遵守 Anthropic 的服务条款。
> 完整条款见 [免责声明](#免责声明)。

## 背景

官方从 2.1.113 起只发原生二进制包，而该包依赖 Bun ≥ 1.4.1，在 HarmonyOS 上启动约 119ms
就 `panic: abort()`（exit 134），签名与 `LD_PRELOAD` 都救不回来。本项目采用**混合运行**：

> 用官方 2.1.337 包的 JS 模块图（从二进制中解出）+ HarmonyBrew 提供的 Bun 运行，再由
> `ant-polyfill.js` 补齐官方私有的 `Bun.ant.CellSegmenter` 原生契约。

官方二进制**只被读取，从不执行**。项目同时提供 **Homebrew 自定义 tap 公式**
（`cc-hybrid`），把整套方案封装成一条 `brew install`。公式与任何 bottle 都不含 Anthropic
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

### 第 1 步：安装 cc-hybrid

```sh
brew tap sxgou/cc-hybrid https://github.com/sxgou/Claude-For-HarmonyOS
brew trust sxgou/cc-hybrid
brew install cc-hybrid
cc-hybrid --version    # 首次会下载并解包，最后输出 2.1.337 (Claude Code)
```

说明：

- 仓库名不是 `homebrew-*`，所以 `brew tap` 必须带完整 URL。
- HarmonyOS 上使用普通 `brew install`；`--build-from-source`、`--build-bottle`、
  `brew fetch` 会被 HarmonyBrew 拒绝，不要写进安装命令。
- 公式的源码 `url` 指向本仓库的 tag 归档（约 30 KB），安装时不会下载 Anthropic
  的包；官方包只在首次运行时下载。
- 安装前缀只有本项目的启动器、polyfill 与解包工具（12 个文件，约 60 KB），
  不含任何 Anthropic 产物。
- 公式依赖核心 tap 的 `bun`，`brew install` 会一并装好；不需要另外准备运行时。

### 首次运行

第一次运行 `cc-hybrid` 时：

1. 从 **npm 官方 registry** 下载
   `@anthropic-ai/claude-code-linux-arm64-musl-2.1.337.tgz`（约 185 MB）；
2. 校验公式中固定的 sha256（`6459d3fa…e392`），不匹配立即删除并报错；
3. 用 `tar` 解出 `package/claude`，再由 `extract337.js --auto` 解出内嵌 JS 模块图，
   `rewrite-hyb.js` 改写虚拟路径；
4. 产物写入 `${XDG_CACHE_HOME:-$HOME/.cache}/cc-hybrid`（约 100 MB）。

官方二进制只被读取，从不执行。之后每次启动直接使用缓存，热启动约 2 秒。

### 配置（环境变量）

一般**不需要**设置任何变量。仅在离线、调试或自定义运行时使用：

| 变量 | 作用 | 默认 |
|---|---|---|
| `CC_HYBRID_TARBALL` | 用本地已有的 tgz（仍会校验 sha256） | 从 registry 下载 |
| `CC_HYBRID_FORCE=1` | 忽略已完成缓存，强制重新下载/解包 | 不强制 |
| `CC_HYBRID_BUN` | 指定别的 bun 可执行文件 | `PATH` 中的 `bun` |
| `XDG_CACHE_HOME` | 缓存根目录 | `$HOME/.cache` |
| `XDG_RUNTIME_DIR` | 私有 socket/临时目录 | 缓存下的 `run/` |

配置规则：

- 不要把这些变量写进 shell profile，除非你明确需要离线或调试模式。
- **不要把 `ANTHROPIC_AUTH_TOKEN`、API key 或任何凭证写进本仓库、脚本或提交记录。**
- 缓存目录是本机私有数据，包含解包产物，**不要打包、上传或分享**。

### 日常使用

- 启动用 `cc-hybrid`，**不会替换/覆盖原来的 `claude`**，两者并存。
- 首次进入某个目录会照常出现"是否信任此文件夹"的提示。
- 自动更新已关闭（启动器设置 `DISABLE_AUTOUPDATER=1`）；升级请更新公式。
- 登录与凭证沿用 Claude Code 自身的方式（订阅登录或 API key），启动器只清理从父会话
  继承的 `CLAUDE_*` 标记，不会改动 `ANTHROPIC_*` 凭证。
- 卸载：`brew uninstall cc-hybrid`；缓存可手动删除 `~/.cache/cc-hybrid`。
- 不想再用了直接不要再运行 `cc-hybrid` 即可，本方案不修改系统里的任何其他文件。

### 使用规则

1. 仅用于你有权使用的账号和凭证。
2. 遵守 Anthropic 的服务条款与使用政策；本项目不绕过任何付费、鉴权或技术保护措施。
3. 不得将本项目用于侵权、规避限制或其他违法用途。
4. 不要重新分发缓存中的 bundle、官方 tarball 或任何解包产物。
5. 商业使用或大规模分发前，请自行评估合规风险并咨询专业律师。

### 手工安装（不使用 Homebrew 时）

前置条件：本机可用的 `bun`（推荐直接用 HarmonyBrew：`brew install bun`）；官方 tgz；
`tar`。

```sh
# 1. 解出 npm 包里的原生二进制
mkdir -p /tmp/cc337 && tar xzf anthropic-ai-claude-code-linux-arm64-musl-2.1.337.tgz -C /tmp/cc337

# 2. 从二进制中提取内嵌 JS 文件图。--auto 从 ELF 的 .bun 段自动推导偏移
bun tools/extract337.js /tmp/cc337/package/claude /tmp/cc337/bundle337 --auto

# 3. 布置安装目录
H=~/.local/share/claude-2.1.337-hyb
mkdir -p "$H" && cp -r /tmp/cc337/bundle337 "$H/bundle"

# 4. 改写 bunfs 虚拟路径为真实绝对路径，并生成入口 bundle/cli.js
bun tools/rewrite-hyb.js "$H"

# 5. 放入 polyfill、入口模块与启动脚本
cp hybrid/ant-polyfill.js hybrid/hyb-entry.js hybrid/claude-hybrid.sh "$H/"
chmod +x "$H/claude-hybrid.sh"

# 6. 启动
"$H/claude-hybrid.sh"
```

`extract337.js` 顶部的 `SEC / BC / MOFF / MLEN` 是 2.1.337 `linux-arm64-musl` 二进制里的
偏移量；换版本时用 `--auto`（底层 `tools/bunfs-offsets.js` 从 `.bun` 段推导）或手工传入
`--sec= --bc= --moff= --mlen=`。推导与踩坑见 [docs/REPRODUCE.md](docs/REPRODUCE.md)。
**不要试图直接运行原生二进制。**

## 升级

- 公式方式：更新公式里的 `url` / `sha256` / `version`，同步 `tools/setup-cache.js` 的
  `VERSION` / `URL` / `SHA256`，然后 `brew reinstall cc-hybrid`。
- 手工方式：按 [docs/REPRODUCE.md](docs/REPRODUCE.md) 的升级 checklist 重新提取。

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
- 签名相关口令（如 `~/.ohos/config` 的 debugKey）只在内存中解密使用，不落盘、不写进 shell
  历史或脚本。

## 目录结构

```
Formula/c/cc-hybrid.rb  Homebrew 自定义 tap 公式（运行时下载官方包并解包，安装前缀无 Anthropic 内容）
hybrid/
  ant-polyfill.js      Bun.ant.CellSegmenter 的 JS 实现（segment / paint / setCell + 持久数组契约）
  hyb-entry.js         入口模块：先 import polyfill 再 import cli.js（避免 Bun --preload 的 EPERM 扫描）
  claude-hybrid.sh     手工安装用启动脚本：环境清理、私有 socket 目录（运行时用 PATH 中的 bun）
docs/
  REPRODUCE.md         复现与升级手册：根因、bunfs 偏移推导、polyfill 契约、排错表
  CUSTOM-TAP.md        tap 目录要求、HarmonyOS 构建限制、Homebrew 安装语义坑、发布步骤
tools/
  bunfs-offsets.js     从 ELF 的 .bun 段自动推导 SEC/BC/MOFF/MLEN（换版本用）
  extract337.js        从 standalone 二进制中解出内嵌文件图（bunfs），支持 --auto
  rewrite-hyb.js       把模块图里的 /$bunfs/root/… 路径改写成安装目录绝对路径
  setup-cache.js       公式首次运行用：下载官方 tgz → 校验 sha256 → 解包到用户缓存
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
