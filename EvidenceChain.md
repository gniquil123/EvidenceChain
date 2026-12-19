EvidenceChain
**测试运行时记录器 + 证据链验证器 + 可审计报告查看器**

> **AI 的文本声明不是证据；工具自动采集的原始工件才是证据。报告必须能把每条“成功声明”追溯到具体截图、网络请求、断言和动作时间点。**

---

## 1. 工具定位与形态

它不替代 Playwright/Puppeteer/Selenium，而是包在测试运行时外面，提供四种形态：

| 形态 | 作用 |
|---|---|
| **Playwright/Puppeteer 插件/Fixture** | 自动记录动作、截图、网络、console、断言，AI 只需正常写测试 |
| **CLI** | `evidence run` / `evidence verify` / `evidence report`，用于本地和 CI |
| **MCP Server** | 暴露 `start_session`、`record_step`、`capture`、`assert`、`claim`、`finish`、`verify` 给 AI agent |
| **静态 HTML Viewer** | 审查者按时间轴回放测试过程，点击断言跳到对应截图/请求 |

最小使用方式：

```bash
evidence run -- playwright test checkout.spec.ts
evidence verify .evidence/run-123 --strict
evidence report .evidence/run-123 --open
```

AI 侧通过 MCP 或 fixture 调用，不需要自己拼 JSON。

---

## 2. 证据链最小充分集

每次测试运行生成一个 bundle，必须包含以下七类内容。前六类是证据，第七类是裁决。

| 类型 | 必须字段 | 回答的问题 |
|---|---|---|
| **Run Manifest** | runId、testId、commit、env、baseURL、viewport、agent/model id、起止时间 | 这是哪次测试、在什么环境 |
| **Action Timeline** | stepId、动作类型、locator、参数、起止时间、结果 | AI 实际做了什么 |
| **Screenshots** | stepId、before/after、fullPage、时间戳、sha256 | 页面实际呈现什么 |
| **Network HAR** | method、URL、status、耗时、requestId、脱敏后的请求/响应体 | 实际发了什么请求、返回什么 |
| **Console/Page Errors** | level、message、stack、时间戳、stepId | 有没有静默失败 |
| **Assertions** | 断言表达式、expected/actual、结果、关联的 requestId/snapshotId | 预期与实际是否一致 |
| **Claims + Verdicts** | AI 声明文本、映射到的断言/证据 ID、PASS/FAIL/NEEDS_REVIEW | AI 说成功，证据是否支持 |

可选增强：视频、DOM snapshot、accessibility tree、Playwright trace。**最小充分集不要求视频，但必须有截图、HAR、console、断言和动作时间线。**

关键约束：**每条 assertion 必须挂 evidenceRefs**；每条 claim 必须映射到 assertion 或证据；没有证据引用的“成功”不能判 PASS。

---

## 3. 数据模型与 bundle 格式

目录建议：

```text
.evidence/<runId>/
  manifest.json
  run.json
  steps.jsonl
  actions.jsonl
  network.har
  console.jsonl
  assertions.jsonl
  claims.jsonl
  verdicts.json
  redaction.json
  artifacts/
    shot-001-before.png
    shot-002-after.png
    dom-003.html
  report.html
```

`manifest.json` 记录每个工件的 `id`、`sha256`、`capturedAt`、`stepId`、`redactionProfile`，并形成哈希链：

```json
{
  "runId": "run-123",
  "commit": "abc123",
  "testId": "checkout.submit_order",
  "artifacts": [
    {"id":"shot#1","path":"artifacts/shot-001-before.png","sha256":"...","stepId":"s1"},
    {"id":"net#12","path":"network.har","sha256":"...","stepId":"s1"}
  ],
  "prevHash": "...",
  "bundleHash": "..."
}
```

这样审查者可以验证 bundle 没有被事后修改。

---

## 4. AI 做测试时的调用流程

AI 不需要自己截图或写报告，工具自动做。典型流程：

```ts
const ev = await evidence.start({
  testId: "checkout.submit_order",
  agent: "claude-code",
  baseURL: "https://staging.example.com"
});

const step = await ev.step("填写并提交订单");
await step.action("fill", "#name", "张三");
await step.capture("before_submit");
await step.action("click", "button[type=submit]");

const req = await step.expectRequest({
  method: "POST",
  url: "/api/orders",
  status: 200
});

await step.assert({
  name: "订单创建成功提示可见",
  predicate: "page.text.includes('订单已创建')",
  expected: true,
  evidenceRefs: [req.id]
});

await step.capture("after_submit");
await ev.finish();
```

然后 AI 调用 `evidence.verify` 获取裁决。若返回 `NEEDS_REVIEW`，AI 应补证据或交给人工，而不是继续声称成功。

MCP 工具集建议最小化：

- `evidence_start_session`
- `evidence_step`
- `evidence_action`
- `evidence_capture`
- `evidence_record_assertion`
- `evidence_record_claim`
- `evidence_finish`
- `evidence_verify`
- `evidence_get_report`

---

## 5. 断言如何和证据绑定

这是工具可信度的关键。每条断言记录应包含：

```json
{
  "assertionId": "assert#7",
  "stepId": "s1",
  "name": "订单创建成功提示可见",
  "predicate": "page.text.includes('订单已创建')",
  "expected": true,
  "actual": true,
  "result": "PASS",
  "evidenceRefs": ["net#12", "shot#2", "dom#3"],
  "boundRequest": {
    "requestId": "net#12",
    "method": "POST",
    "url": "/api/orders",
    "status": 200
  }
}
```

工具应自动做三类关联：

1. **时间窗关联**：断言所在 step 内最近的相关网络请求。
2. **requestId 关联**：浏览器 network 事件与 assertion 显式绑定。
3. **DOM/文本关联**：断言检查的页面文本或 locator 对应到截图/DOM snapshot。

没有绑定请求的断言可以存在，但审查 UI 要标记“未关联网络证据”。

---

## 6. 判定逻辑：确定性检查优先

工具不应让 LLM 裁决“测试是否通过”。判定分三层：

| 情况 | 裁决 |
|---|---|
| 断言失败、必需请求缺失且网络已录制、console 有未处理错误 | **FAIL** |
| 断言通过且关键请求/页面证据齐全 | **PASS** |
| 声称成功但没有断言、没有录制网络、证据缺失、断言未绑定 | **NEEDS_REVIEW** |

核心规则：

- **AI 文本只作为 claim，不作为 verdict 依据。**
- 网络已录制且必需请求不存在 → FAIL。
- 网络未录制 → 不能判 PASS，只能 NEEDS_REVIEW。
- 视觉/LLM 复核只作为可选兜底，不进入主裁决。

输出：

```json
{
  "runId": "run-123",
  "verdict": "NEEDS_REVIEW",
  "summary": {"pass": 4, "fail": 0, "needsReview": 1},
  "claims": [
    {
      "claim": "订单创建成功",
      "verdict": "NEEDS_REVIEW",
      "reason": "assertion passed but network request POST /api/orders was not recorded",
      "evidenceRefs": ["assert#7", "shot#2"]
    }
  ]
}
```

---

## 7. 审查 UI：让审查者看“过程”而不是看 AI 总结

静态报告页面建议四栏：

1. **顶部裁决摘要**：PASS/FAIL/NEEDS_REVIEW 数量、失败步骤、缺失证据。
2. **左侧时间轴**：每个 step 的动作、locator、耗时、结果。
3. **中间证据区**：before/after 截图、视频、DOM snapshot，按时间点切换。
4. **右侧关联证据**：该 step 的网络请求、console 错误、断言、claim。

关键交互：

- 点击一条断言，高亮对应网络请求和截图。
- 点击一条 claim，展开它引用的所有 evidence ID。
- 每个 verdict 旁边显示 `evidenceRefs`，可复制、可追溯。
- 失败/NEEDS_REVIEW 步骤默认展开。
- 审查者可标记“过程正确/证据不足/误报”，写回 `review.json`。

审查清单可以固化为页面提示：

> 每个 step 是否都有动作、before/after 截图、相关网络请求、console 状态和断言？缺失则标 NEEDS_REVIEW。

---

## 8. 隐私、完整性与 CI 集成

**脱敏默认开启**：

- 默认移除 `Authorization`、`Cookie`、`Set-Cookie`、密码、token 字段。
- 请求/响应体按字段 allowlist 或正则脱敏。
- `redaction.json` 只记录规则和字段名，不记录密钥。
- 支持按域名配置策略。

**完整性**：

- 所有工件写 sha256。
- `manifest.json` 形成哈希链。
- `evidence bundle verify` 校验文件未被修改。

**CI 门禁**：

```bash
evidence verify .evidence/run-123 --strict
```

退出码建议：

- `0`：全部 PASS
- `1`：存在 FAIL
- `2`：存在 NEEDS_REVIEW
- `3`：bundle 完整性校验失败

PR comment 输出摘要和报告链接。`NEEDS_REVIEW` 不应被静默当成通过。

---

## 9. 最小 MVP 路线

第一阶段只做 Playwright 插件 + CLI + 静态 HTML：

1. 自动记录 action timeline。
2. 每 step 自动 before/after 截图。
3. 录制 HAR 和 console。
4. `expect` 断言自动记录并绑定最近请求。
5. 生成 `manifest.json`、`verdicts.json`、`report.html`。
6. `verify --strict` 支持 PASS/FAIL/NEEDS_REVIEW。

第二阶段加 MCP Server，让 AI 在测试会话中主动 `record_claim` 和 `verify`。

第三阶段加视频、DOM snapshot、视觉 diff、审查标记回写、成本看板事件输出。

---

## 10. 工具边界

它**不**做这些事：

- 不替代测试框架和断言库。
- 不信任 AI 的自由文本总结。
- 不默认上传敏感请求体。
- 不把“没查出问题”当成“没问题”。

它**做**这些事：

- 自动采集最小充分证据集。
- 把断言、网络、截图、动作串到同一时间轴。
- 用确定性规则给出 PASS/FAIL/NEEDS_REVIEW。
- 生成可追溯、可校验、可审查的测试过程报告。

这样，AI 做测试时只需要正常执行和断言，工具负责记录和展示；审查者打开报告就能判断“测试过程是否正确”，而不是只看 AI 说“通过了”。