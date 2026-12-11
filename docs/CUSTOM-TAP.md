# 用 Homebrew 自定义 tap 分发（cc-hms）

本文件记录 `Formula/c/cc-hms.rb` 的设计约束、本地验证方法与发布步骤。

以下内容假定机器上已经装好 HarmonyBrew（鸿蒙版 Homebrew）。全新机器的安装步骤见
<https://atomgit.com/Harmonybrew/docs/blob/main/zh-CN/user/install.md>：打开开发者选项与
“运行来自非应用市场的扩展程序”，执行官方安装脚本，再把 `brew shellenv` 加进 shell。
公式依赖核心 tap 的 `bun`，普通 `brew install` 会一并装好。

## 为什么是自定义 tap

HarmonyBrew/homebrew-core 的准入要求是：开源、能从源码构建、不打包预编译二进制（只有
`ohos-sdk` 例外）。Claude Code 是专有软件，只发预编译二进制，因此**不可能进核心 tap**。

HarmonyBrew 官方对这类软件的途径就是**自定义 tap**：公式放在你自己的
`homebrew-<name>` 仓库里，用户 `brew tap <user>/<name>` 后安装（仓库不叫 `homebrew-*`
时才需要追加 `<url>`）。核心 tap 的贡献指南
（`docs/zh-CN/contributor/contributing.md`）也把预编译软件排除在核心 formula 之外。

## 设计：公式与 bottle 不含任何 Anthropic 内容

安装前缀里只有本仓库的代码，共 12 个文件、约 60 KB：

```
bin/cc-hms            启动器（sh）
libexec/hyb-entry.js     入口模块
libexec/ant-polyfill.js  Bun.ant.CellSegmenter 的 JS 实现
libexec/tools/           bunfs-offsets.js / extract337.js / rewrite-hyb.js / setup-cache.js
```

`tools/bump.js` 是维护者工具（改公式、打 tag），只在 tap 检出目录里用；公式安装时
会排除它，不会进 Cellar。

流程：

1. `brew install` 只复制上述文件，不下载、不执行任何 Anthropic 产物。公式的 `url`
   是本仓库的 tag 归档（`cc-hms-2.1.337.tar.gz`，约 30 KB），不是 Anthropic 的
   tarball；Homebrew 取源码时只拉这个小归档。
2. 首次运行 `cc-hms` 时，`tools/setup-cache.js` 从 **npm 官方 registry** 下载
   `@anthropic-ai/claude-code-linux-arm64-musl-2.1.337.tgz`（约 185 MB）。
3. 校验 `setup-cache.js` 里固定的 `sha256`（`6459d3fa…e392`）。
4. 用 `tar` 解出 `package/claude`，`extract337.js --auto` 解出内嵌 JS 模块图，
   `rewrite-hyb.js` 改写 bunfs 虚拟路径，产物写入
   `${XDG_CACHE_HOME:-$HOME/.cache}/cc-hms/<version>/bundle`。
5. 官方二进制**只被读取，从不执行**；之后每次启动直接跑缓存里的 JS bundle。

这样：没有再分发、没有托管镜像、没有改造官方二进制本身；升级就是改公式的
`url/sha256/version` 和 `tools/setup-cache.js` 里的常量。

缓存准备可以离线/测试：

```sh
CC_HMS_TARBALL=/path/to/claude-code-linux-arm64-musl-2.1.337.tgz cc-hms --version
CC_HMS_FORCE=1 cc-hms --version   # 强制重新解包
```

## 本地 tap 的目录要求

`brew tap` 的仓库根目录必须同时包含：

```
Formula/c/cc-hms.rb
tools/*.js
hybrid/hyb-entry.js
hybrid/ant-polyfill.js
```

公式在 `install` 里从 tap 根目录（`tap.path`）读取 `tools/` 和 `hybrid/`。用户安装的是
tap 仓库，因此发布时这几项要一起提交，不能只放 formula 文件。

本地创建过 tap（HarmonyBrew 自带 `brew tap-new`）：

```sh
brew tap-new claude-brew/cc-hms
TAP="$(brew --repository)/Library/Taps/claude-brew/homebrew-cc-hms"
cp -r Formula/c/cc-hms.rb "$TAP/Formula/c/"
cp -r tools hybrid "$TAP/"
cd "$TAP" && git add -A && git commit -m "cc-hms 2.1.337 (new formula)"
brew install cc-hms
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

1. 在 GitHub 新建公开仓库（本仓库为 `sxgou/homebrew-cc-hms`），提交 `Formula/`、
   `tools/`、`hybrid/`、`README.md`、`docs/`。
2. 公式的 `homepage` 指向该仓库。
3. 用户在设备上：

   ```sh
   brew tap sxgou/cc-hms
   brew trust sxgou/cc-hms
   brew install cc-hms
   ```

   仓库名符合 `homebrew-<name>` 约定，tap 命令不需要再带 URL；本地 tap 目录为
   `homebrew-cc-hms`。

4. 版本更新分两种情况，先弄清楚一点：**公式的 `url` 归档只是 Homebrew 的源码暂存步骤**。
   `install` 实际是从 tap 检出目录（`tap.path`）复制 `hybrid/` 和 `tools/`，归档内容不参与
   安装。归档里的公式副本又含它自己的 sha256，形成自指，所以 tag 要打在版本更新提交
   **之前**（本仓库的 `cc-hms-2.1.337` 就指向更早的提交）。

   - **只改本项目源码/文档**：不用打新 tag。把公式里的 `revision` 加一（没有就从 1 开始），
     推送 `main`，`brew upgrade cc-hms` 就会重装。`revision` 是 Homebrew 为“同一上游版本、
     打包变了”准备的字段。
   - **上游出新版本**：用 `bun tools/bump.js` 分两步（默认 dry-run，不会 commit/push）：

     ```sh
     bun tools/bump.js --write
     git push origin cc-hms-<版本>    # 只推 tag，main 不动
     bun tools/bump.js --finish
     ```

     注意：2.1.339 起官方改用 AOT 打包（`BUNAOT01` 镜像），没有可提取的 JS 模块图；
     `bump.js` 下载后会检测并拒绝这类版本，上游可用的最后一版是 **2.1.337**。

     `--write` 更新 `tools/setup-cache.js` 的 `VERSION`/`URL`/`SHA256`，并把
     `cc-hms-<版本>` 打在 HEAD 上；`--finish` 抓取该 tag 归档、算 sha256、改写公式的
     `version`/`url`/`sha256` 并移除 `revision`。提交信息用 `<formula> <version>`。
     手动做法同前：三处一起改（公式 `version`、`setup-cache.js` 三个常量、公式
     `url`/`sha256`），tag 按上面的顺序打。
   - `livecheck` 跟踪的是 npm 上 Claude Code 的 latest，不必等 tap 的 tag。本机
     rubygems 镜像鉴权有问题时 `brew livecheck` 会失败（`brew test` 同样），
     这时直接 `curl -fsSL https://registry.npmjs.org/@anthropic-ai/claude-code-linux-arm64-musl/latest`。
5. 发布本身是对外行为：请确认法律风险与账号信息后再执行；不要把 Anthropic 的 tarball
   或解包产物上传到仓库或 release。

## 验证清单

```sh
brew install cc-hms
cc-hms --version     # 首次：下载 → 校验 → 解包 → 冒烟；输出 2.1.337 (Claude Code)
cc-hms --help
ls "${XDG_CACHE_HOME:-$HOME/.cache}/cc-hms"   # 应只有按版本命名的目录，如 2.1.337
brew reinstall cc-hms   # tap 文件应保持完整（见坑 1）
```
（`brew livecheck cc-hms` 在 rubygems 镜像鉴权正常时才可用。）

排错：`--version` 冒烟失败时 `setup-cache.js` 会删掉未完成的 bundle 并以非零退出，
不会留下“看起来已完成”的缓存；下次启动会重新解包。手动重跑用
`CC_HMS_FORCE=1`，离线可用 `CC_HMS_TARBALL=` 指向本地 tgz（仍校验 sha256）。
