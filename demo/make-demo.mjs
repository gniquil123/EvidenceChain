// 生成 demo：用无头 Chrome 把 mock.html 的 8 个状态各截一张图，再用 evidence.mjs 串成一个用例。
// 用法：node demo/make-demo.mjs        （浏览器路径可用环境变量 CHROME 覆盖）
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const TOOL = path.join(here, "..", "evidence.mjs");
const SHOTS = path.join(here, "shots");
const RUN = path.join(here, ".evidence", "demo-sales-order");
const MOCK = pathToFileURL(path.join(here, "mock.html")).href;

const CASE = {
  id: "demo-sales-order",
  title: "销售订单：新增 → 审核 → 生成销售出库单（模拟数据）",
  claims: ["新增订单并保存成功", "审核后状态变「已审核」", "生成销售出库单"],
  // [时间, 说明, 挂靠的验收点编号, 标注框（截图像素坐标）]
  steps: [
    ["2026-12-19 14:30:52", "打开销售订单列表 → 显示 2 张订单，SO-20261219-001 为「未审核」", "C1"],
    ["2026-12-19 14:31:10", "点击【新增】 → 打开空白销售订单，编号自动带出 SO-20261219-002", "C1"],
    ["2026-12-19 14:32:05", "选客户「北京华信科技」，录入 10 台 × 1,200 → 合计 12,000.00", "C1"],
    ["2026-12-19 14:32:31", "点击【保存】 → 提示「保存成功」，状态为「未审核」", "C1", ["664,58,112,52=提示保存成功"]],
    ["2026-12-19 14:32:58", "点击【审核】 → 状态变「已审核」，提示「审核成功」", "C2", ["664,58,112,52=提示审核成功"]],
    ["2026-12-19 14:33:27", "点击【生单 › 销售出库单】 → 弹出生单窗口，「仓库」为空", "C3"],
    ["2026-12-19 14:33:45", "!直接点【确定】 → 报错「仓库名称不能为空」，未生成出库单", "C3", ["590,353,350,50=仓库为空导致报错"]],
    ["2026-12-19 14:34:40", "仓库选「主仓库」后点【确定】 → 生成 SC-20261219-001 并跳转，来源为本订单", "C3"],
  ],
};

function findChrome() {
  const cands = [process.env.CHROME,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].filter(Boolean);
  const hit = cands.find((p) => fs.existsSync(p));
  if (!hit) throw new Error("找不到 Chrome/Edge，请用环境变量 CHROME 指定浏览器路径");
  return hit;
}

function shot(chrome, url, out) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ev-demo-"));   // 独立 profile，不碰正在运行的浏览器
  try {
    execFileSync(chrome, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
      "--window-size=1440,900", "--virtual-time-budget=3000", "--no-first-run", "--no-default-browser-check",
      `--user-data-dir=${profile}`, `--screenshot=${out}`, url], { stdio: ["ignore", "ignore", "pipe"], timeout: 60000 });
  } catch (e) {
    throw new Error("截图失败：" + String(e.stderr || e.message).slice(0, 400));
  } finally {
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

const ev = (...args) => execFileSync(process.execPath, [TOOL, ...args], { cwd: here, encoding: "utf8" }).trim();

fs.mkdirSync(SHOTS, { recursive: true });
const chrome = findChrome();
CASE.steps.forEach((_, i) => {
  const out = path.join(SHOTS, `${String(i + 1).padStart(2, "0")}.png`);
  shot(chrome, `${MOCK}?step=${i + 1}`, out);
  const png = fs.readFileSync(out);
  console.log(`截图 ${path.relative(here, out)}  ${png.readUInt32BE(16)}×${png.readUInt32BE(20)}`);
});

fs.rmSync(RUN, { recursive: true, force: true });                           // demo 产物，可重复生成
console.log(ev("start", CASE.title, "--id", CASE.id, ...CASE.claims.flatMap((c) => ["-c", c])));
CASE.steps.forEach(([at, note, claim, marks = []], i) => {
  console.log(ev("add", path.join(SHOTS, `${String(i + 1).padStart(2, "0")}.png`), "--at", at, "-c", claim, "-m", note, ...marks.flatMap((m) => ["--mark", m])));
});
console.log(ev("finish"));
console.log("\n完成：" + path.join(RUN, "evidence.html") + `（${(fs.statSync(path.join(RUN, "evidence.html")).size / 1024).toFixed(0)} KB）`);
