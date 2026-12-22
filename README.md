# EvidenceChain

[![License: MITNC-1.0](https://img.shields.io/badge/License-MITNC--1.0-blue.svg)](LICENSE)

**evidence** —— 把一个测试用例的关键步骤，按先后顺序串成一张**可缩放的流程画布**（单个 HTML 文件）：每一步一张截图（或一段命令输出），箭头标出做了什么动作，图下写着看到了什么结果。审查的人打开 `evidence.html`，一屏看完整个过程，不用读 AI 的文字总结。

- 给 AI 用：AI 每做完一个关键步骤，截一张图、写一句「动作 → 结果」交给它。
- 给人看：双击 `evidence.html`，像看设计稿画布一样滚轮缩放、拖拽平移、点一帧放大。
- 零依赖：只要 Node（>= 18；`shot` 需要 >= 22）和 Chrome / Edge。

![全览：8 个步骤一屏排开](docs/overview.png)

点任意一帧放大，看这一步的动作、结果和标注：

![放大到异常步骤](docs/focus.png)

> 本仓库 = **一套规范 + 一份参考实现**：[EvidenceChain.md](EvidenceChain.md) 是《验证证据链与结果规范》，产品无关——网页、桌面应用、命令行工具、后端服务都适用；`evidence` 工具是它的参考实现。

## 效果

- 帧 = 截图（或终端样式的命令输出），左上角是步骤编号和相对时间。
- 帧与帧之间是蓝色箭头，箭头上的蓝字是这一步的**动作**；图下的字是**结果**。
- 异常步骤整体标红，工具栏有「异常 N」按钮可直接跳过去。
- 黄色区域是**相比上一张图变化的地方**（自动算出来的，可一键关掉）。
- 橙色框是**人工标注**，框角带编号 ①，说明写在图下。
- 整张画布可导出成一张 PNG，贴文档、发群都用得上。

## 安装

- 下载：到 [Releases](https://github.com/gniquil123/EvidenceChain/releases) 取 `evidence-vX.Y.Z.zip`，解压到任意目录。Releases 里还有 `evidence-demo-*.html`（模拟数据的示例，双击就能看效果）和 `evidence-selftest-*.html`（工具自己给自己做的自测记录）。
- 或克隆：`git clone https://github.com/gniquil123/EvidenceChain.git`

真正需要的只有两个文件，放在同一目录：`evidence.mjs`（命令行）和 `viewer.html`（查看器模板）。下文命令里的 `evidence.mjs` 都指它。

## 命令

```bash
node evidence.mjs start  <用例名> -c "<验收点>" [-c …] [--need image,text]   # 开始用例：先登记验收点清单（自动编号 C1…）
node evidence.mjs shot   -c <编号> -m "<动作 → 结果>" [--cdp <端口>] [--target <关键字>] [--full] [--mark …]
                                                                      # 现场截屏并追加（截浏览器调试端口里的当前页）
node evidence.mjs add    <图片路径|-> -c <编号> -m "<动作 → 结果>" [--at <时间>] [--mark …]
                                                                      # 追加一张已有截图（- 表示从 stdin 读图片字节）
node evidence.mjs run    -c <编号> [-m "<动作 → 结果>"] -- <命令>        # 执行命令，输出记成一帧（退出码非 0 自动标红）
node evidence.mjs edit   <序号> [-m "<…>"] [--mark …] [--clear-marks]    # 改说明 / 标注（封板后不能改异常标记和标注）
node evidence.mjs rm     <序号> --reason "<原因>"                        # 删一帧（异常帧禁止删）
node evidence.mjs finish                                                  # 完整性校验 + 封板：不过则列出违规项并 exit 1
node evidence.mjs build | open | list                                      # 重新生成 / 打开 / 列出用例
node evidence.mjs hub [--open]                                             # 全部用例的总览页（静态，批量查看）
node evidence.mjs serve [--port 7777] [--no-open]                           # 控制台：批量查看产物、表单新建用例、默认选项
```

通用参数：`--root <根目录>` 指定用例放在哪（默认当前目录，也可用环境变量 `EVIDENCE_ROOT`）；除 `start` 外都能用 `--run <用例目录>` 指定用例。目录结构是 `<根>/.evidence/<runId>/{meta.json, evidence.jsonl, 001.png…, 001.txt…, evidence.html}`。

## 强制门槛（工具会拒绝的违规）

规范里的"必须"由命令行强制，不靠自觉：

- `start` 不登记验收点清单（`-c`）会被拒绝；`add` / `shot` / `run` 不带 `-c` 挂靠也会被拒绝——链里不存在没有归属的图，挂靠不存在的验收点编号同样被拒。
- 异常帧（`!` 开头）禁止删除；删正常帧必须写 `--reason`，删除记录留在链里可查。
- `finish` 校验两条：每条验收点至少有一帧挂靠；`--need` 声明的证据类型齐备（**默认只要求 image**，即有界面的产品必须有截图；text = 命令/数据输出，可选，无界面产品用 `--need text` 声明）。任一条不满足就列出缺口并 exit 1。
- 通过则**封板**：此后 `add` / `shot` / `rm` 全部拒绝，`edit` 不能改异常标记——防"验完再补图 / 事后粉饰"。
- 未封板的画布顶部有黄条"未通过完整性校验"；封板的画布显示绿条：验收点 → 帧号对照，点击帧号直接跳到那张图。
- 多条链的批量查看：`node evidence.mjs hub --open` 生成总览页（每条链的帧数、验收点覆盖、异常数、封板状态）。

## 控制台（工具自己的页面）

```bash
node evidence.mjs serve        # 默认 http://127.0.0.1:7777（--port 改端口，--no-open 不自动开浏览器）
```

一个只绑本机的本地网页，三个用途：

- **批量查看产物**：所有用例一张表——帧数、异常、验收点覆盖、封板状态，点「打开画布」直接看；
- **表单新建用例**：填用例名和验收点就能开链，强制门槛与命令行完全一致（不填验收点照样被拒）；页面上可以直接点「封板（finish）」；
- **设置默认选项**：必需证据类型（image / text）、列数，存进 `.evidence/config.json`——命令行 `start` 不带参数时也使用这套默认值。

## 说明文字约定（唯一的格式要求）

```
-m "动作 → 结果"
```

- 「→」前是**动作**（画在箭头上），后是**结果**（写在图下）。只写截图里看得见的东西。
- 结果里还要用箭头时照常写，只在第一个「→」处切分；菜单路径请用「›」：`点击【生单 › 销售出库单】 → 弹出生单窗口`。
- 以 `!` 开头 = 异常帧：`-m "!点【确定】 → 报错「仓库名称不能为空」"`。
- 每帧一句话，建议 50 字以内（超出会在画布上截断，完整内容在左下角悬停可见）。
- 没有说明文字的 `add` / `shot` 会被拒绝：这是为了让每一帧都有可对照的文字。

标注：`--mark x,y,w,h[=说明]`，坐标是**截图像素**（左上角为原点），可以写多个。坐标可以从浏览器工具的元素位置（bounding box）拿。

## 查看器操作

| 操作 | 效果 |
|---|---|
| 打开 | 自动适应屏幕，全部步骤一屏放完 |
| 滚轮 | 以鼠标位置为中心缩放 |
| 按住左键拖拽 | 平移 |
| 点任意一帧 | 放大到该帧；`Esc` 或双击空白回全览 |
| `←` `→` | 上一步 / 下一步 |
| `!` 或工具栏「异常 N」 | 跳到下一个异常步骤 |
| `0` / `1` | 适应屏幕 / 实际大小 |
| `D` 或「变化区域」 | 开关黄色变化高亮 |
| `P` 或「演示」 | 全屏演示模式，逐帧讲 |
| 「导出 PNG」 | 整张画布存成一张图 |
| `?` | 图例和快捷键 |
| 地址栏 `evidence.html#5` | 直接打开第 5 帧的放大视图 |

## 证据采集：参考实现的接入方式（规范本身不限定采集工具）

**1. ZCode 内置浏览器（browser-use）**——已实测。截图后 `nodeRepl.emitImage()`，工具结果第一行会给出自动落盘的路径（`Browser screenshot saved to: …png`），拿它去 `add`：

```js
// browser-use 的 JS cell 里（按 control-browser 技能的引导截图）
const png = await tab.screenshot();
await nodeRepl.emitImage(png);
```

```bash
node evidence.mjs add "<上面工具结果里的 png 路径>" -m "点击【保存】 → 提示保存成功"
```

**2. 任何开了调试端口的 Chrome / Edge**——一条命令完成截屏加记录：

```bash
# 启动浏览器时带上 --remote-debugging-port=9222
node evidence.mjs shot -m "点击【审核】 → 状态变已审核" --cdp 9222 --target "销售订单"
```

`--target` 用 URL 或标题的关键字指定截哪个页面；指定了就必须命中，否则报错退出，不会悄悄截成别的页面。`--full` 截整页。

**3. 已有截图文件，或别的工具产出的图片字节**：

```bash
node evidence.mjs add ./shots/03.png -m "…"
some-tool | node evidence.mjs add - -m "…"          # 从 stdin 读
```

**4. 没有界面的步骤（编译、部署、查库、调接口）**：

```bash
node evidence.mjs run -m "编译 → 成功，0 个警告" -- dotnet build -nologo -v:q
node evidence.mjs run -- sqlcmd -S . -d MyDb -Q "select count(*) from SO_SalesOrder"
```

输出头 10 行和尾 18 行画在画布上，完整的存成 `NNN.txt`。

## 可直接粘贴给 AI 的指令

把 `<工具目录>` 换成你放 `evidence.mjs` 的目录：

```
做验证时按 EvidenceChain 规范（仓库 EvidenceChain.md）用 evidence 记录过程，工具在 <工具目录>，零依赖：
1. 开始前先想清楚要验证哪几件事，一条一条登记（这会成为验收对照表）：
   node <工具目录>/evidence.mjs start "<用例名>" -c "验收点一" -c "验收点二"
2. 每做完一个关键步骤，截一张图并挂到对应验收点：
   node <工具目录>/evidence.mjs add <截图路径> -c C1 -m "<动作> → <截图里看得见的结果>"
   界面报错、结果不符预期的步骤，说明以「!」开头。
   编译 / 部署 / 查库这类命令用：node <工具目录>/evidence.mjs run -c C2 -- <命令>
3. 「结果」只写截图或输出里确实看得见的内容，不要写推测。
4. 全部做完执行 node <工具目录>/evidence.mjs finish——它会校验每条验收点是否都有证据，不通过会列出缺口；把 finish 的输出原样贴给我，并执行 open 把 evidence.html 路径贴给我。
5. 最终回复里禁止出现「验证通过」之类的文字结论，只允许引用 finish 输出的验收点对照表和帧号；表之外的任何声明都按未验证处理。
```

## 自测

```bash
node selftest/selftest.mjs
```

它会起一个真实的无头 Chrome，发真实的鼠标 / 键盘事件操作 `evidence.html`，每个检查点的截图都用 `evidence shot` 收进 `selftest/.evidence/selftest/evidence.html`——自测记录本身就是这个工具的一份成品。退出码 0 表示全部通过（40 项：18 项浏览器交互 + 22 项命令行）。

重新生成模拟数据示例：`node demo/make-demo.mjs`（用无头 Chrome 把 `demo/mock.html` 的 8 个状态截成图）。

## 已知限制

- 截图原样内嵌进 HTML，不压缩。30 张 1080p 的图约 10 MB；嫌大就让截图端出 JPEG。
- 「变化区域」是像素比对：整页都变了（比如跳转到新页面）时不画，避免满屏都是黄块；页面里有动画或闪烁光标时会有一些小噪块，按 `D` 可以关掉。
- 文本帧（`run`）在 Windows 上由 cmd.exe 执行命令；需要 bash 语法时写成 `-- bash -c "…"`。
- 用例目录（`.evidence/`）默认建在当前目录，记得别把它提交进代码库。
- `evidence.html` 依赖较新的浏览器（Chrome / Edge / Firefox 近几年的版本，只在 Chromium 内核上测过）；`open` 命令会优先找 Chrome。
- 自测是在无头浏览器里跑的：真实窗口里的操作手感、`shot` 对手动启动的 Chrome、`run` 对 GBK 编码输出的解码，都没有实测过。

## 协议

[MITNC-1.0（MIT + NO CLAUDE）](LICENSE)
