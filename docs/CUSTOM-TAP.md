# 用 Homebrew 自定义 tap 分发（cc-hybrid）

本文件记录 `Formula/c/cc-hybrid.rb` 的设计约束、本地验证方法与发布步骤。

以下内容假定机器上已经装好 HarmonyBrew（鸿蒙版 Homebrew）。全新机器的安装步骤见
<https://atomgit.com/Harmonybrew/docs/blob/main/zh-CN/user/install.md>：打开开发者选项与
“运行来自非应用市场的扩展程序”，执行官方安装脚本，再把 `brew shellenv` 加进 shell。
公式依赖核心 tap 的 `bun`，普通 `brew install` 会一并装好。

## 为什么是自定义 tap

HarmonyBrew/homebrew-core 的准入要求是：开源、能从源码构建、不打包预编译二进制（只有
`ohos-sdk` 例外）。Claude Code 是专有软件，只发预编译二进制，因此**不可能进核心 tap**。

HarmonyBrew 官方对这类软件的途径就是**自定义 tap**：公式放在你自己的
`homebrew-<name>` 仓库里，用户 `brew tap <user>/<name> <url>` 后安装。核心 tap 的贡献指南
（`docs/zh-CN/contributor/contributing.md`）也把预编译软件排除在核心 formula 之外。

## 设计：公式与 bottle 不含任何 Anthropic 内容

安装前缀里只有本仓库的代码，共 12 个文件、约 60 KB：

```
bin/cc-hybrid            启动器（sh）
libexec/hyb-entry.js     入口模块
libexec/ant-polyfill.js  Bun.ant.CellSegmenter 的 JS 实现
libexec/tools/           bunfs-offsets.js / extract337.js / rewrite-hyb.js / setup-cache.js
```

流程：

1. `brew install` 只复制上述文件，不下载、不执行任何 Anthropic 产物。公式的 `url`
   是本仓库的 tag 归档（`cc-hybrid-2.1.337.tar.gz`，约 30 KB），不是 Anthropic 的
   tarball；Homebrew 取源码时只拉这个小归档。
2. 首次运行 `cc-hybrid` 时，`tools/setup-cache.js` 从 **npm 官方 registry** 下载
   `@anthropic-ai/claude-code-linux-arm64-musl-2.1.337.tgz`（约 185 MB）。
3. 校验公式里固定的 `sha256`（`6459d3fa…e392`）。
4. 用 `tar` 解出 `package/claude`，`extract337.js --auto` 解出内嵌 JS 模块图，
   `rewrite-hyb.js` 改写 bunfs 虚拟路径，产物写入
   `${XDG_CACHE_HOME:-$HOME/.cache}/cc-hybrid/bundle`。
5. 官方二进制**只被读取，从不执行**；之后每次启动直接跑缓存里的 JS bundle。

这样：没有再分发、没有托管镜像、没有改造官方二进制本身；升级就是改公式的
`url/sha256/version` 和 `tools/setup-cache.js` 里的常量。

缓存准备可以离线/测试：

```sh
CC_HYBRID_TARBALL=/path/to/claude-code-linux-arm64-musl-2.1.337.tgz cc-hybrid --version
CC_HYBRID_FORCE=1 cc-hybrid --version   # 强制重新解包
```

## 本地 tap 的目录要求

`brew tap` 的仓库根目录必须同时包含：

```
Formula/c/cc-hybrid.rb
tools/*.js
hybrid/hyb-entry.js
hybrid/ant-polyfill.js
```

公式在 `install` 里从 tap 根目录（`tap.path`）读取 `tools/` 和 `hybrid/`。用户安装的是
tap 仓库，因此发布时这几项要一起提交，不能只放 formula 文件。

本地创建过 tap（HarmonyBrew 自带 `brew tap-new`）：

```sh
brew tap-new claude-brew/cc-hybrid
TAP="$(brew --repository)/Library/Taps/claude-brew/homebrew-cc-hybrid"
cp -r Formula/c/cc-hybrid.rb "$TAP/Formula/c/"
cp -r tools hybrid "$TAP/"
cd "$TAP" && git add -A && git commit -m "cc-hybrid 2.1.337 (new formula)"
brew install cc-hybrid
```

## HarmonyOS 上的构建限制

HarmonyBrew 的 `Library/Homebrew/commands.rb` 里 `ensure_build_operation_allowed!` 在
HarmonyOS 上直接报错，但它只在**显式构建**时调用：

- `brew install --build-from-source`、`--build-bottle` → 被拒绝；
- `brew fetch` → 被拒绝；
- 普通 `brew install` / `brew reinstall` → **不触发**，可以正常在设备上安装（等于就地构建）。

所以本公式用普通 `brew install` 即可在设备上验证；需要预编译 bottle 对外分发时，用官方
`ci-runner` 打瓶（`brew install --build-bottle` 在容器里执行），再把 bottle 放到 tap 的
release 或 `bottle do ... end` 里。**不要把 `--build-from-source` 写进 README 的安装命令。**

## 两个 Homebrew 实现坑（都实际踩过）

1. **`Pathname#install` 是移动不是复制。**
   `Homebrew/Library/Homebrew/extend/pathname.rb` 的 `install_p` 用 `FileUtils.mv`。
   如果直接 `libexec.install tap_root/"hybrid/hyb-entry.js"`，会把 tap 仓库里的文件搬进
   Cellar，tap 当场被掏空。必须先 `cp_r` 到 `buildpath` 再从那里 install：

   ```ruby
   cp_r tap_root/"hybrid", buildpath
   cp_r tap_root/"tools", buildpath
   libexec.install buildpath/"hybrid/hyb-entry.js"
   ```

2. **`libexec.install "hybrid"` 会得到 `libexec/hybrid/`。**
   本实现的启动器约定入口模块直接位于 `libexec/`，所以逐个安装文件；`tools/` 则要保留
   目录层级（`libexec/tools/setup-cache.js`）。

另外：本版 Homebrew 的 `Formula#tap_path` 返回的是**公式文件路径**而不是 tap 根目录，
取 tap 根目录要用 `tap.path`（或 `path.parent.parent.parent` 兜底）。

## 发布步骤（需要你本人操作，且发布前请先看法律说明）

1. 在 GitHub 新建公开仓库（本仓库为 `sxgou/Claude-For-HarmonyOS`），提交 `Formula/`、
   `tools/`、`hybrid/`、`README.md`、`docs/`。
2. 公式的 `homepage` 指向该仓库。
3. 用户在设备上：

   ```sh
   brew tap sxgou/cc-hybrid https://github.com/sxgou/Claude-For-HarmonyOS
   brew trust sxgou/cc-hybrid
   brew install cc-hybrid
   ```

   仓库名不是 `homebrew-*`，所以 tap 命令必须带完整 URL；本地 tap 目录仍叫
   `homebrew-cc-hybrid`。

4. 每次改版本：先提交并打 tag（如 `cc-hybrid-2.1.338`），再从
   `https://github.com/sxgou/Claude-For-HarmonyOS/archive/refs/tags/<tag>.tar.gz`
   下载归档、算出 sha256，更新公式的 `url`/`sha256`/`version`，同步
   `tools/setup-cache.js` 的 `VERSION`/`URL`/`SHA256`，提交信息用
   `<formula> <version> (new formula)` 或 `<formula> <version>`。
5. 发布本身是对外行为：请确认法律风险与账号信息后再执行；不要把 Anthropic 的 tarball
   或解包产物上传到仓库或 release。

## 验证清单

```sh
brew install cc-hybrid
cc-hybrid --version     # 首次：下载 → 校验 → 解包；输出 2.1.337 (Claude Code)
cc-hybrid --help
brew reinstall cc-hybrid   # tap 文件应保持完整（见坑 1）
```
