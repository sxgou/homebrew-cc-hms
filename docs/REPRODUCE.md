# 复现与升级手册：让新版 Claude Code 在 HarmonyOS 上跑起来

这份文档记录 2.1.337 混合运行的完整推导过程，目标是**下一个版本发布后，按同样步骤在半天内
复现**。命令都在本仓库根目录执行；涉及本机路径的用变量代替。

> 一句话原理：官方新版的**原生二进制**在 HarmonyOS 上要三处补丁才能启动，但它的 **JS 模块图**（打包在
> 二进制的 bunfs 里）本身是跨平台的。把模块图解出来，用 HarmonyBrew 提供的 **bun**
> （本机验证 1.4.5）执行，再补一个 `Bun.ant.CellSegmenter` 的 JS 实现，就能得到完整的
> 新版 CLI/TUI。

---

## 0. 升级速查表

| 步骤 | 命令 / 检查点 | 通过标准 |
| --- | --- | --- |
| 1. 解包 | `tar xzf <新版>.tgz -C /tmp/ccNEW package/claude` | 得到 ELF 二进制 |
| 2. 定位偏移 | `bun tools/bunfs-offsets.js /tmp/ccNEW/package/claude` | 输出 `records`、`name0` 正常 |
| 3. 提取 | `bun tools/extract337.js <bin> <out> --auto` | 文件数 = `records`，无 dup |
| 4. 改写路径 | `bun tools/rewrite-hyb.js <install>` | 打印 `files changed` 与入口 |
| 5. 拷 polyfill/入口/启动器 | `cp hybrid/ant-polyfill.js hybrid/hyb-entry.js hybrid/cc-hms.sh <install>/` | — |
| 6. 冒烟 | `<install>/cc-hms.sh --version` | 打印新版本号 |
| 7. 非交互 | `... -p "reply OK" --model haiku` | 模型正常返回 |
| 8. TUI | `python3 tools/pty_drive.py --cmd <install>/cc-hms.sh ...` | 能看到界面文字 |

任何一步失败，先看第 9 节排错表。

---

## 1. 根因：为什么默认选混合、原生补丁又是什么

### 1.1 原生二进制的失败方式

官方从 2.1.113 起只发原生包（`linux-arm64-musl`）。在 HarmonyOS 上：

- 未签名或没有 `.codesign` 的 ELF 会被执行策略拒绝（`EACCES`）；
- 用 `~/.harmonybrew/bin/binary-sign-tool` + DevEco 材料签名后可以启动，但 **2.1.337 自带的
  Bun 1.4.6 会在约 119ms 后 `panic: abort()`，exit 134**；
- 崩溃点在 Bun 运行时初始化，应用代码之前。早期结论是“Bun ≥ 1.4.1 与 HarmonyOS 不兼容”，
  但 2026-12-11 已定位为三处独立缺口，并在一份 2.1.337 上逐项验证（见 1.3）。

### 1.3 原生路线的三补丁（已验证，未作为默认方案）

按顺序做三步，缺一步都跑不起来：

1. **保留 ELF 映射空洞后再签名**。`binary-sign-tool` 按节重建 ELF，PT_LOAD 中不被任何
   section 覆盖的字节会被丢掉，其中含 Bun 的嵌入图定位指针。签名前为每个空洞补一个
   `.ohos.loadgap.N`（SHT_PROGBITS）节；签名后校验入口、PT_LOAD、PT_TLS 和映射字节不变。
   反证：只签名不补节，二进制把自己当普通 bun，`--version` 输出 `1.4.6`。
2. **用 `LD_PRELOAD` 补 COPY 重定位**。OHOS 的 musl ldso 不应用可执行的
   `R_AARCH64_COPY`，`stdout`/`stderr`/`environ`/`__stack_chk_guard` 保持为零；Bun 1.4.1+
   在 stdio 初始化时 `setvbuf(stdout)` 触发 abort。constructor 里用 `dl_iterate_phdr`
   找到 exe（`dlpi_addr==0`）和 ldso（名字含 `ld-musl`），按符号名 memcpy 即可。
3. **interpose libc `syscall` 模拟 `close_range`**。终端 seccomp 会 SIGSYS 杀掉
   `close_range(4, UINT_MAX, CLOSE_RANGE_CLOEXEC)`；用 asm 蹦床接管 `syscall`，`close_range`
   改成遍历 `/proc/self/fd` 实现，其余系统调用走原始 `svc #0` 转发并恢复 libc 的
   `-1/errno` 约定。反证：补丁 1 后不加 shim，仍是 120ms `panic: abort()`。

结果：官方 2.1.337 + 补丁可在本机直接 `--version` 输出 `2.1.337 (Claude Code)`、`--help`
正常。代价是产物 384 MB（混合方案约 100 MB），且每次升级都要重新签名/验证；所以默认
仍走 1.2 的混合路线。参考实现：<https://github.com/jerry-271828/claude-code>。

### 1.2 为什么混合可行

Bun 的 standalone 可执行文件 = 原生 Bun 运行时 + 打包进去的 JS 模块图（bunfs）。两者边界清晰：
模块图是普通 JS/资源文件，只依赖 `Bun.*` API 的一个子集。因此：

- 用 **HarmonyBrew 的 `bun`**（本机验证 1.4.5，`brew install bun`）当运行时 —— 它在
  HarmonyOS 上能正常启动；
- 用 **新版模块图** 当应用 —— 拿到新功能；
- 差集只有新版用到的、该 Bun 版本没有的 API。2.1.337 的差集就是 `Bun.ant.CellSegmenter`
  （新终端渲染器）以及几个可降级的小接口。

若未来版本又引入新的原生 API，`--version`/`-p` 往往仍能跑，TUI 才暴露问题；届时按第 7 节
同样的方法找差集、补 polyfill。

---

## 2. 准备

```sh
NEW=2.1.340                     # 换成实际版本
mkdir -p /tmp/ccNEW
tar xzf anthropic-ai-claude-code-linux-arm64-musl-$NEW.tgz -C /tmp/ccNEW package/claude
ls -l /tmp/ccNEW/package/claude
```

确认运行时（HarmonyBrew 的 bun；没装就 `brew install bun`）：

```sh
command -v bun
bun --version        # 本机验证为 1.4.5
```

---

## 3. 定位 bunfs 偏移（升级时唯一需要重新推导的部分）

### 3.1 自动推导（首选）

```sh
bun tools/bunfs-offsets.js /tmp/ccNEW/package/claude
```

输出示例（2.1.337）：

```json
{
 "SEC": 143130624, "BC": 255327443, "MOFF": 255057384,
 "MLEN": 233272, "REC": 52, "records": 4486,
 "name0": "/$bunfs/root/chunk-2r7vf0wt.js"
}
```

工具会打印一条带 `--sec=... --bc=...` 的提取命令。`extract337.js --auto` 内部调用同一逻辑，
所以通常直接用 `--auto` 即可。

### 3.2 原理与手工推导

Bun 把文件图放在 ELF 的 `.bun` 段里，布局是：

```
[ payload (BC 字节) ][ Offsets (56 字节) ][ trailer "\n---- Bun! ----\n" ]
\_________________________________________________/
                 .bun 段 (PLEN = BC + 56)
```

推导步骤：

1. **找 `.bun` 段**
   ```sh
   readelf -S -W /tmp/ccNEW/package/claude | grep '\.bun '
   ```
   2.1.337 输出：`Off 0x8880000 Size 0xf37fd0b`。即 `SEC = 0x8880000 = 143130624`，
   `PLEN = 0xf37fd0b = 255327499`。

2. **确认 trailer**：段末尾 16 字节必须是 `\n---- Bun! ----\n`。

3. **读 Offsets**：trailer 前 56 字节。按 **小端 u32** 读，实测字段为：

   | 相对偏移 | 含义 | 2.1.337 值 |
   | --- | --- | --- |
   | +24 | payload 字节数 `BC` | 255327443 |
   | +28 | 填充 0 | 0 |
   | +32 | 模块表偏移 `MOFF`（相对 payload） | 255057384 |
   | +36 | 模块表长度 `MLEN` | 233272 |
   | +40 | 入口模块 id | 8 |

   前 24 字节是哈希/校验类数据，可忽略。注意 **`MLEN` 在 +36 不是 +40**（+40 是 entry id），
   按 8 字节步长读会错位。

4. **验证表基址**：记录从 `MOFF + 8` 开始，不是 `MOFF`。`MOFF` 处 8 字节不是记录（实测解出来
   是乱码）。用第 0 条记录验证：读 `ptr=u32(MOFF+8)`、`len=u32(MOFF+12)`，名字数据在
   **`ptr + 8`** 处；应得到 `/$bunfs/root/<name>`。这一步能立刻发现“差 8 字节”的错误。

### 3.3 记录格式（52 字节）

```
+0   StringPointer name            { u32 offset, u32 length }   // 数据在 offset+8
+8   StringPointer contents
+16  StringPointer sourcemap
+24  StringPointer bytecode
+32  StringPointer ?               // 本版本为 0
+40  StringPointer ?               // 本版本与 name 相同
+48  u8 encoding                   0/1 = 原始字节，2 = UTF-16LE（需转 UTF-8）
+49  u8 loader                     1=js, 5/10/13=资源类
+50  .. 52 填充
```

2.1.337 统计：4486 条记录，`enc` 分布 `{0:145, 1:4330, 2:11}`，11 条 UTF-16LE 必须转换；
扩展名 `{js:4234, zst:139, md:79, txt:27, ...}`。所有名字都以 `/$bunfs/root/` 或
`B:/~BUN/root/` 开头；若出现空名字/目录条目要跳过。

---

## 4. 提取模块图

```sh
bun tools/extract337.js /tmp/ccNEW/package/claude /tmp/ccNEW/bundle --auto
```

先跑 `--inspect` 只看统计、不落盘，确认：

- `files == records`（没有重名覆盖）；
- `dupCount == 0`；
- `prefixes == {}`（说明所有名字都匹配到了虚拟前缀）。

若某版本表结构变化导致 `--auto` 报 `could not identify the 52-byte record layout`，用
`--sec= --bc= --moff= --mlen= --rec=` 手工传入第 3 节推导的值。

---

## 5. 改写虚拟路径并布置安装

提取出的文件内部互相引用 `/$bunfs/root/...`（Bun 运行时内的虚拟路径），必须改成安装目录的
绝对路径：

```sh
H=~/.local/share/cc-hms
mkdir -p "$H"
cp -r /tmp/ccNEW/bundle "$H/bundle"
bun tools/rewrite-hyb.js "$H"          # 同时把入口模块 cli 复制为 bundle/cli.js
cp hybrid/ant-polyfill.js hybrid/hyb-entry.js hybrid/cc-hms.sh "$H/"
chmod +x "$H/cc-hms.sh"
```

`rewrite-hyb.js` 同时处理两种前缀：`/$bunfs/root/` 与 Windows 形式的 `B:/~BUN/root/`。
只改写 `.js/.mjs/.cjs` 和入口文件 `cli`，避免碰二进制资源。

2.1.337 实测：`files changed: 3834, refs rewritten: 596603`，入口 `bundle/cli.js` 36350 字节。

---

## 6. 启动方式与环境

`cc-hms.sh` 关键行为（升级时通常不用改）：

1. **清理继承的环境**：unset `ANTHROPIC_*`、`CLAUDE_*`。否则会继承外层 Claude 的模型/端点/
   配置，导致登录态或行为异常。
2. **指向 HarmonyBrew 的 bun**：
   ```sh
   BUN=${CC_HMS_BUN:-$(command -v bun)}
   "$BUN" "$H/hyb-entry.js" --messaging-socket-path ... "$@"
   ```
   不需要 `LD_PRELOAD` / `LD_LIBRARY_PATH`；HarmonyBrew 的 bun 在鸿蒙上可直接运行。
   **不要用 `--preload` 加载 polyfill**：Bun 的 CLI-preload 路径会在启动时扫描 cwd
   的祖先目录，在 HarmonyOS 上撞到不可列目录的 `/storage/Users`（root 属主 711），启动时
   先打一行 `error: Cannot read directory "/storage/Users/": EPERM`（无害但难看）。
   `hyb-entry.js` 是普通入口模块，按同样顺序先 `import` polyfill、再 `import`
   `bundle/cli.js`，不触发那次扫描；它还会把 `process.argv[1]` 改回 cli.js 路径，保持
   `Bun.main`/argv 语义不变。实测空文件 preload 也会触发，说明与 polyfill 内容无关。
3. `DISABLE_AUTOUPDATER=1`，避免混合安装被覆盖。
4. 私有运行目录（700）+ `--messaging-socket-path <dir>/claude-msg-$$.sock`：2.1.337 的跨会话
   消息要求 socket 目录属主为当前用户/root 且非组可写；直接用 `/tmp` 会报“不安全”。

运行：

```sh
~/.local/share/cc-hms/cc-hms.sh
```

---

## 7. `Bun.ant.CellSegmenter` 契约（polyfill 的核心）

2.1.337 的新渲染器把排版下沉到原生，调用私有 API：

```
drawFrame → layout.paint(Em/CellSegmenter) → diffWithLogUpdate → log.render
          → Sm(optimize) → B6i(emit) → JJt → stdout.write
```

HarmonyBrew 的 Bun 1.4.x 没有 `CellSegmenter`，第一次 `new` 就是 `undefined`，整个 TUI
渲染链路不产出任何字节。`hybrid/ant-polyfill.js` 用 JS 重实现它：

### 7.1 方法

```js
segment(text, cells, runs, reordered) -> count | -needed
paint(cells, width, startCol, row, lineCells, count, _, charIds, words)
    -> x1<<20 | x2<<36 | end       // row < 0 时只测量、不写 cells
setCell(cells, width, x, y, charId, packed) -> 同上
```

- `cells` 是 `[charPoolId, packed]` 的扁平数组；`packed = (styleId<<17)|(linkId<<2)|widthCat`。
- `runs` 是 `[styleId, linkId]` 对；`styleId/linkId` 是持久数组的下标。
- `widthCat`：0 窄、1 宽字符头、2 宽字符尾（`SPACER_CHAR=1`）、3 宽字符……按 2.1.337 实测
  编码实现。
- `segment` 返回实际写入的 cell 数；空间不足返回负数表示还需要多少。
- `row < 0` 的 `paint` 是纯测量调用，必须不写屏幕。

### 7.2 持久数组契约（最容易踩的坑）

实例上四个数组由 JS 侧持有，**原生侧只按下标读，且要求原地增长、不能整体替换**：

```
graphemes     grapheme 字符串池，下标 0 保留
sgrKeys       SGR open 序列池，下标 0 = ""（无样式）
sgrCloseKeys  与 sgrKeys 平行的 close 序列
uris          超链接 URI 池，下标 0 = ""（无链接）
```

替换数组引用会导致渲染器里的 `this.sgrKeys.length` 读到旧数组 → `TypeError`。所有 `push`
必须发生在这四个数组本身上。

### 7.3 其它细节

- 宽字符用 `Bun.stringWidth(g, { ambiguousIsNarrow: true })` 计算；宽字符占两格，尾格写
  `SPACER_CHAR`。
- Tab 展开到 8 列制表位（`TAB=8`），`packed & 256` 标记 tab。
- 解析文本时处理 SGR（`ESC[...m`）与 OSC 8 超链接（`ESC]8;...`），忽略零宽/控制字符。
- 入口末尾做 `Bun.ant.CellSegmenter = CellSegmenter`；`getPeerPid/ttyName/memoryPressureLevel`
  等探测接口给无害 fallback。

### 7.4 新版若又改了渲染器

1. `grep -l CellSegmenter bundle/*.js` 找定义/调用点；
2. 看构造参数（如 `ambiguousIsNarrow`）、方法签名、实例数组名；
3. 在 polyfill 里加日志（`CLAUDE_ANT_POLY_LOG=/tmp/poly.log`），确认 `segment/paint` 是否被
   调用、返回是否合理；
4. 先保证 `--version` 与 `-p` 非交互模式通过，再攻 TUI。

---

## 8. 验证

### 8.1 三层验证

```sh
# 1) 版本号：只加载模块图，验证提取/改写/运行时
~/.local/share/cc-hms/cc-hms.sh --version
# => 2.1.337 (Claude Code)

# 2) 非交互：验证 auth、网络、JS 逻辑
.../cc-hms.sh -p "reply with exactly: OK337" --model haiku

# 3) 交互 TUI：验证渲染层
python3 tools/pty_drive.py --cmd ~/.local/share/cc-hms/cc-hms.sh \
  --type '/help\r' --type-after 8 --hold 25 --marker 'Claude Code v2.1.337'
```

若 1、2 通过而 3 白屏，问题几乎一定在 `CellSegmenter` 或渲染链，不是提取错误。

### 8.2 pty 测试台

`tools/pty_drive.py` 在伪终端里启动 TUI，并代替真实终端回答能力查询，否则新版会一直等终端
回复而看似卡死：

| 查询 | 应答 |
| --- | --- |
| XTVERSION | `\x1b[>0q` |
| DA1 | `\x1b[c` |
| kitty keyboard | `\x1b[?u` |
| 前景/背景色 OSC 10/11 | 返回颜色 |
| 单元格像素 `\x1b[16t` | 返回尺寸 |
| DECRQM | `CSI ? m $ p`，模式 2026/2004/1016 |
| kitty graphics | `\x1b_G` → ENOTSUP |

窗口默认 40×120。用 `--raw` 保存原始输出，再按转义序列还原屏幕检查。

---

## 9. 排错表

| 现象 | 根因 | 处理 |
| --- | --- | --- |
| 启动 ~119ms 后 exit 134、`panic` | 跑了原生二进制或它自带的 Bun ≥1.4.1，且没打齐三补丁 | 用 HarmonyBrew 的 `bun` 跑混合入口；或按 1.3 打齐三补丁 |
| 直接 `EACCES` | ELF 未签名 | 用 `binary-sign-tool` 签名，或别跑原生二进制 |
| 启动先打 `error: Cannot read directory "/storage/Users/": EPERM` | Bun CLI `--preload` 启动时扫描 cwd 祖先，`/storage/Users` 不可列 | 改用入口模块 `hyb-entry.js`（先 import polyfill 再 import cli.js），别用 `--preload`。消息来自 Bun 原生，JS 侧只在日志脱敏正则里出现过该字符串 |
| `--version` 正常、`-p` 正常、TUI 全白 | `Bun.ant.CellSegmenter` 缺失或没被调用 | 检查入口 `hyb-entry.js` 是否先加载了 polyfill、polyfill 是否赋值；加日志看 `segment` 调用次数 |
| `this.sgrKeys.length` TypeError | polyfill 替换了持久数组 | 原地 `push`，不要重新赋值 |
| 看起来“画完就卡死” | 自己加的调试语句在错误对象上取属性，异常被吞 | 先确认 `patches=0` 只是内容未变的正常帧；逐步删调试语句 |
| 跨会话消息“不安全”警告 | socket 目录组可写 | 700 私有目录 + `--messaging-socket-path` |
| 提取后文件互相 `/$bunfs/...` 找不到 | 没做路径改写 | 跑 `rewrite-hyb.js` |
| 名字乱码/错位 | 表基址多/少 8 字节，或把 `MLEN` 读到 +40 | 记录从 `MOFF+8` 开始；`MLEN` 在 `+36` |
| 少量文件内容乱码 | UTF-16LE 记录未转码 | `enc==2` 时按 UTF-16LE 解码再写 UTF-8 |
| `/exit` 在 pty 里不返回 | 测试台现象 | 以真实终端为准 |

---

## 10. 升级 checklist

- [ ] 新版 tgz 解包，二进制存在且是 ELF64
- [ ] `bunfs-offsets.js` 能自动识别（否则按 3.2 手工推导）
- [ ] `--inspect` 文件数 = 记录数、无 dup、无未匹配前缀
- [ ] 提取后 spot check 一个 `.js` 文件开头不是二进制/乱码
- [ ] `rewrite-hyb.js` 改写成功、`bundle/cli.js` 生成
- [ ] `--version` 返回新版本号
- [ ] `-p` 非交互模式模型正常返回
- [ ] pty 下 TUI 能看到界面并能输入
- [ ] 检查 `Bun.ant.*` 差集是否有新增（`grep -oh "Bun\.ant\.[A-Za-z_$]*" bundle/*.js | sort -u`）
- [ ] 记录新偏移与新版本号到本文件/知识库
- [ ] `brew reinstall cc-hms` 后 tap 文件仍完整（见 CUSTOM-TAP.md 的“两个实现坑”）

---

## 11. 安全与边界

- 不提交/不外传 `~/.claude.json`、`~/.claude/settings.json` 或任何含 `ANTHROPIC_AUTH_TOKEN`
  的文件；令牌只留在本机用户配置。
- 签名口令只在内存解密使用，不落盘、不进 shell 历史/脚本。
- 实验产物放 `/tmp`；不修改系统里已有的软件安装；不自动 push 任何仓库。
- 本方案依赖官方分发的二进制内容，仅用于在本机运行已授权的客户端。
