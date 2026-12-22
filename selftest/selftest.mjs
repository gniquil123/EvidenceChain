// EvidenceChain 的自测：起一个真实的无头 Chrome，发真实的鼠标 / 键盘事件操作 evidence.html，
// 每一步的断言结果和截图都用工具自己（evidence shot）记进 selftest/.evidence/selftest/evidence.html。
//
//   node selftest/selftest.mjs        退出码 0 = 全部通过
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { cdpConnect, findBrowser } from "../evidence.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const TOOL = path.join(ROOT, "evidence.mjs");
const RUN = path.join(here, ".evidence", "selftest");
const DEMO_FILE = path.join(ROOT, "demo", ".evidence", "demo-sales-order", "evidence.html");
const DEMO = pathToFileURL(DEMO_FILE).href;
const LOG = path.join(here, "log.html");
const SHOTS = path.join(ROOT, "demo", "shots");
const W = 1600, H = 900;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

// 自测记录会公开发布：写进记录的细节里，本机路径一律换成占位符
const clean = (t) => {
  let s = String(t);
  for (const p of [os.tmpdir(), ROOT]) for (const v of [p, p.split(path.sep).join("/")]) s = s.split(v).join("<路径>");
  return s;
};

function check(id, name, pass, detail) {
  results.push({ id, name, pass: !!pass, detail: detail ? clean(detail) : "" });
  console.log(`${pass ? "PASS" : "FAIL"}  ${id}  ${name}${detail ? "  — " + detail : ""}`);
  return !!pass;
}

// 跑命令行；默认落在自测目录
function runTool(args, { root = here, input } = {}) {
  const r = spawnSync(process.execPath, [TOOL, ...args, "--root", root], { encoding: "utf8", input, cwd: ROOT });
  return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

function freePort() {
  return new Promise((ok, no) => {
    const s = net.createServer();
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => ok(p));
    });
    s.on("error", no);
  });
}

async function main() {
  if (!fs.existsSync(DEMO_FILE)) {
    console.log("demo 还没生成，先跑 demo/make-demo.mjs …");
    spawnSync(process.execPath, [path.join(ROOT, "demo", "make-demo.mjs")], { stdio: "ignore" });
  }
  runTool(["build", "--run", path.dirname(DEMO_FILE)]);      // 被测页面按当前模板重新生成：测的才是现在的查看器
  const browser = findBrowser();
  if (!browser) return console.error("找不到 Chrome / Edge，可用环境变量 EVIDENCE_BROWSER 指定");

  // ---- 起浏览器（独立 profile，不碰正在运行的浏览器）
  const PORT = await freePort();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "ev-selftest-"));
  const dl = fs.mkdtempSync(path.join(os.tmpdir(), "ev-selftest-dl-"));
  const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    `--window-size=${W},${H}`, `--remote-debugging-port=${PORT}`, `--user-data-dir=${profile}`, "--no-first-run",
    "--no-default-browser-check", DEMO], { stdio: "ignore" });
  const cleanup = () => {
    try { chrome.kill(); } catch { /* ignore */ }
    for (const d of [profile, dl, path.join(here, ".tmp-cli")]) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* 浏览器还没放手；下次运行会先删 */ }
    }
  };
  process.on("exit", cleanup);

  for (let i = 0; ; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORT}/json/version`)).ok) break; } catch { /* 还没起来 */ }
    if (i > 100) return console.error("浏览器调试端口 10 秒内没起来");
    await sleep(100);
  }
  const c = await cdpConnect({ cdp: String(PORT), target: "evidence.html" });

  // ---- 页面读取与输入
  const ev = (expression) => c.send("Runtime.evaluate", { expression, returnByValue: true }).then((r) => r.result.value);
  const state = () => ev(`JSON.stringify({
    pct: document.getElementById("pct").textContent, cur: document.getElementById("cur").textContent, hash: location.hash,
    vb: document.getElementById("board").getAttribute("viewBox").split(" ").map(Number),
    present: document.body.classList.contains("present"), help: getComputedStyle(document.getElementById("help")).display,
    diff: document.querySelector(".diff") ? document.querySelector(".diff").getAttribute("display") : "none",
    frames: document.querySelectorAll(".frame").length, canvas: window.__evidence.canvas(), iw: innerWidth, ih: innerHeight })`).then(JSON.parse);
  const rectOf = (sel) => ev(`(function () {
    var e = document.querySelector(${JSON.stringify(sel)});
    if (!e) return "";
    var b = e.getBoundingClientRect();
    return JSON.stringify({ x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height) });
  })()`).then((v) => (v ? JSON.parse(v) : null));
  const pct = (s) => parseFloat(s.pct);
  async function until(pred, ms = 4000) {
    const t0 = Date.now();
    let s;
    do {
      s = await state();
      if (pred(s)) return s;
      await sleep(80);
    } while (Date.now() - t0 < ms);
    return s;
  }
  async function settle(minMs = 700) {           // 加载后视口还会再变一次，等它重新适配完
    const t0 = Date.now();
    while (Date.now() - t0 < 15000) {
      if (await ev(`document.readyState === "complete" && !!document.querySelector(".frame") && /%$/.test(document.getElementById("pct").textContent)`)) break;
      await sleep(100);
    }
    await sleep(minMs);
  }
  async function wheel(x, y, dy, times = 1) {
    for (let i = 0; i < times; i++) await c.send("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: dy });
  }
  async function drag(x1, y1, x2, y2, steps = 10) {
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1, y: y1 });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x: x1, y: y1, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= steps; i++) {
      await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: x1 + ((x2 - x1) * i) / steps, y: y1 + ((y2 - y1) * i) / steps, button: "left", buttons: 1 });
      await sleep(15);
    }
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: x2, y: y2, button: "left", buttons: 0, clickCount: 1 });
  }
  async function click(x, y) {
    await c.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await c.send("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", buttons: 1, clickCount: 1 });
    await c.send("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", buttons: 0, clickCount: 1 });
  }
  async function clickSel(sel) {
    const r = await rectOf(sel);
    if (!r) throw new Error("页面上找不到 " + sel);
    await click(r.x + r.w / 2, r.y + r.h / 2);
  }
  const KEYS = { ArrowRight: ["ArrowRight", 39], ArrowLeft: ["ArrowLeft", 37], Escape: ["Escape", 27], p: ["KeyP", 80], d: ["KeyD", 68], "!": ["Digit1", 49], "?": ["Slash", 191] };
  async function key(k) {
    const [code, vk] = KEYS[k];
    await c.send("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
    await c.send("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
  }
  const mark = async (sel, note) => {
    const r = await rectOf(sel);
    return r ? [`${r.x - 2},${r.y - 2},${r.w + 4},${r.h + 4}=${note}`] : [];
  };

  // ---- 开始记录：这一步之后，每个检查点的截图都由 ev shot 自己收
  fs.rmSync(RUN, { recursive: true, force: true });
  console.log(runTool(["start", "EvidenceChain 自测：真实浏览器里操作 evidence.html", "--id", "selftest"]).out);
  async function evidence(pass, note, marks = []) {
    const r = runTool(["shot", "-m", (pass ? "" : "!") + note, "--cdp", String(PORT), "--target", "evidence.html", ...marks.filter(Boolean).flatMap((m) => ["--mark", m])]);
    if (r.code !== 0) console.error("  截图失败：" + r.err);
    return r;
  }

  await settle();
  let s = await state();

  // ===== 浏览器交互 =====
  let ok = check("T01", "打开即全览", s.cur === "全览" && s.hash === "" && s.frames === 8 && /%$/.test(s.pct), `cur=${s.cur} hash="${s.hash}" 帧=${s.frames} 比例=${s.pct}`);
  await evidence(ok, `无头 Chrome 打开 demo 的 evidence.html → ${s.pct} 全览，8 帧排成 ${s.canvas.cols} 列，箭头连出 1→8，第 7 步红色`, [await mark("#pct", "自动适应屏幕的比例"), await mark("#cur", "全览")]);

  const b = s;
  await wheel(800, 450, -120, 4);
  s = await until((x) => pct(x) > pct(b));
  const cx1 = b.vb[0] + (800 * b.vb[2]) / b.iw, cx2 = s.vb[0] + (800 * s.vb[2]) / s.iw;
  ok = check("T02", "滚轮以鼠标位置为中心放大", pct(s) > pct(b) && Math.abs(cx2 - cx1) < b.vb[2] * 0.01, `${b.pct} → ${s.pct}，鼠标下的画布点偏移 ${Math.abs(cx2 - cx1).toFixed(1)}（画布宽 ${b.vb[2].toFixed(0)}）`);
  await evidence(ok, `在 (800,450) 向上滚 4 格 → 以鼠标为中心放大，比例 ${b.pct} → ${s.pct}`, [await mark("#pct", "放大后的比例")]);

  const b3 = s;
  await drag(900, 500, 400, 300);
  s = await until((x) => x.vb[0] !== b3.vb[0]);
  // 画面跟着手走：鼠标往左上移 (−500,−200)，视口就往右下移同样的距离
  const ex = (500 * b3.vb[2]) / b3.iw, ey = (200 * b3.vb[3]) / b3.ih, dx = s.vb[0] - b3.vb[0], dy = s.vb[1] - b3.vb[1];
  ok = check("T03", "按住左键拖拽 = 平移", Math.abs(dx - ex) < Math.abs(ex) * 0.03 + 1 && Math.abs(dy - ey) < Math.abs(ey) * 0.03 + 1, `viewBox 位移 (${dx.toFixed(0)}, ${dy.toFixed(0)})，期望 (${ex.toFixed(0)}, ${ey.toFixed(0)})`);
  await evidence(ok, `按住左键从 (900,500) 拖到 (400,300) → 画面跟着手往左上移动，仍是全览，比例 ${s.pct}`);

  await key("Escape");
  s = await until((x) => x.cur === "全览" && x.hash === "");
  const fr = await rectOf('.frame[data-i="6"] image');
  await click(fr.x + fr.w / 2, fr.y + fr.h / 2);
  s = await until((x) => x.cur === "7 / 8");
  ok = check("T04", "点击一帧 → 放大到该帧", s.cur === "7 / 8" && s.hash === "#7", `cur=${s.cur} hash=${s.hash} 比例=${s.pct}`);
  await evidence(ok, `回全览后点击第 7 帧 → 放大到这一帧，右上角显示 7 / 8，地址栏变成 #7`, [await mark("#cur", "当前第几帧"), await mark("#hud", "这一步的动作 → 结果")]);

  await key("ArrowRight");
  s = await until((x) => x.cur === "8 / 8");
  ok = check("T05", "→ 键切到下一帧", s.cur === "8 / 8" && s.hash === "#8", `cur=${s.cur} hash=${s.hash}`);
  await evidence(ok, "按 → 键 → 切到第 8 帧，显示 8 / 8", [await mark("#cur", "变成 8 / 8")]);

  await key("ArrowLeft");
  s = await until((x) => x.cur === "7 / 8");
  await key("Escape");
  s = await until((x) => x.cur === "全览");
  ok = check("T06", "← 键回上一帧；Esc 回全览", s.cur === "全览" && s.hash === "", `cur=${s.cur} hash="${s.hash}"`);
  await evidence(ok, "按 ← 键回到第 7 帧，再按 Esc → 回到全览", [await mark("#cur", "回到全览")]);

  await key("!");
  s = await until((x) => x.cur === "7 / 8");
  ok = check("T07", "! 键跳到异常帧", s.cur === "7 / 8", `cur=${s.cur}`);
  await evidence(ok, "按 ! 键 → 直接跳到唯一的异常帧（第 7 步，红色）", [await mark("#abn", "异常帧个数，点它也能跳"), await mark("#hud", "红色 = 这一步异常")]);

  await key("Escape");
  await until((x) => x.cur === "全览");
  await clickSel("#abn");
  s = await until((x) => x.cur === "7 / 8");
  ok = check("T08", "点「异常 N」按钮跳到异常帧", s.cur === "7 / 8", `cur=${s.cur}`);
  await evidence(ok, "回全览后点工具栏的「异常 1」按钮 → 同样跳到第 7 帧");

  await key("p");
  s = await until((x) => x.present);
  ok = check("T09", "P 键进入演示模式", s.present && s.cur === "1 / 8", `present=${s.present} cur=${s.cur}`);
  await evidence(ok, "按 P 键 → 演示模式：工具栏隐藏，从第 1 帧开始，底部大字显示这一步的动作和结果", [await mark("#hud", "演示时的大字说明")]);

  await key("Escape");
  s = await until((x) => !x.present && x.cur === "全览");
  ok = check("T10", "Esc 退出演示模式", !s.present && s.cur === "全览", `present=${s.present} cur=${s.cur}`);

  await clickSel("#diff");
  s = await until((x) => x.diff === "none");
  ok = check("T11", "「变化区域」按钮能关掉黄色高亮", s.diff === "none", `display=${s.diff}`);
  await evidence(ok, "点工具栏「变化区域」→ 黄色高亮全部隐藏（对比上一张截图）", [await mark("#diff", "已关闭")]);
  await clickSel("#diff");
  s = await until((x) => x.diff !== "none");
  check("T12", "再点一次恢复高亮", s.diff !== "none", `display=${s.diff}`);

  await key("?");
  s = await until((x) => x.help === "block");
  ok = check("T13", "? 键打开图例与快捷键", s.help === "block", `display=${s.help}`);
  await evidence(ok, "按 ? 键 → 右上角弹出图例和快捷键说明", [await mark("#help", "图例：箭头、红色、橙框、黄色区域")]);
  await key("Escape");
  s = await until((x) => x.help === "none");
  check("T14", "Esc 关闭说明", s.help === "none", `display=${s.help}`);

  await c.send("Page.navigate", { url: "about:blank" });          // 只改 hash 不会重新加载，先离开再回来
  await sleep(200);
  await c.send("Page.navigate", { url: DEMO + "#5" });
  await settle();
  s = await state();
  ok = check("T15", "地址栏带 #5 直达第 5 帧", s.cur === "5 / 8" && s.hash === "#5", `cur=${s.cur} hash=${s.hash}`);
  await evidence(ok, "地址栏直接打开 evidence.html#5 → 不经全览，直接放大到第 5 帧", [await mark("#cur", "直达 5 / 8")]);

  await key("Escape");
  s = await until((x) => x.cur === "全览");
  const colsBefore = s.canvas.cols, pctBefore = pct(s);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1100, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(1200);
  s = await state();
  ok = check("T16", "窗口比例变了，全览自动重排列数", s.cur === "全览" && s.canvas.cols !== colsBefore && pct(s) !== pctBefore, `列数 ${colsBefore} → ${s.canvas.cols}，比例 ${pctBefore}% → ${s.pct}`);
  await evidence(ok, `全览下把窗口改成接近方形的 1100×800 → 版面自动从 ${colsBefore} 列重排成 ${s.canvas.cols} 列，仍然一屏放完`);

  await c.send("Emulation.setDeviceMetricsOverride", { width: 1400, height: 800, deviceScaleFactor: 1, mobile: false });
  await sleep(900);
  await c.send("Page.navigate", { url: "about:blank" });
  await sleep(200);
  await c.send("Page.navigate", { url: DEMO + "#5" });
  await settle();
  s = await until((x) => x.cur === "5 / 8");
  const pctF = pct(s);
  await c.send("Emulation.setDeviceMetricsOverride", { width: 1250, height: 760, deviceScaleFactor: 1, mobile: false });
  await sleep(1200);
  s = await until((x) => pct(x) !== pctF, 1500) || s;
  ok = check("T17", "放大某帧时改窗口，仍保持该帧占满", s.cur === "5 / 8" && pct(s) !== pctF, `比例 ${pctF}% → ${s.pct}，仍是 ${s.cur}`);
  await evidence(ok, `放大第 5 帧后把窗口改成 1250×760 → 仍停在第 5 帧，比例 ${pctF} → ${s.pct}`, [await mark("#cur", "仍是 5 / 8")]);
  await c.send("Emulation.clearDeviceMetricsOverride");
  await sleep(1200);

  try { await c.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: dl, eventsEnabled: true }); }
  catch { await c.send("Page.setDownloadBehavior", { behavior: "allow", downloadPath: dl }); }
  await clickSel("#save");
  let file = null;
  for (let i = 0; i < 150 && !file; i++) {
    const done = fs.existsSync(dl) ? fs.readdirSync(dl).filter((f) => f.endsWith(".png")) : [];
    if (done.length) file = path.join(dl, done[0]);
    else await sleep(100);
  }
  const size = file && pngSize(fs.readFileSync(file)), cv = (await state()).canvas;
  ok = check("T18", "「导出 PNG」得到整张画布", !!(file && size && size[0] === Math.round(cv.w) && size[1] === Math.round(cv.h)), file ? `${path.basename(file)}  ${size[0]}×${size[1]}（画布 ${cv.w.toFixed(0)}×${cv.h.toFixed(0)}）` : "15 秒内没有文件下载");
  if (file) console.log(runTool(["add", file, "-m", `点工具栏「导出 PNG」→ 得到整张画布的一张 PNG（${size[0]}×${size[1]}），可直接贴进文档或发群`]).out);

  // ===== 命令行 =====
  const T = path.join(here, ".tmp-cli");
  const cli = (args, input) => runTool(args, { root: T, input });
  const read = () => fs.readFileSync(path.join(T, ".evidence", "c", "evidence.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const files = () => fs.readdirSync(path.join(T, ".evidence", "c")).filter((f) => /\.(png|jpg)$/.test(f)).sort();

  let r = cli(["start", "命令行自测", "--id", "c"]);
  check("C01", "start 建用例目录", r.code === 0 && fs.existsSync(path.join(T, ".evidence", "c", "meta.json")) && fs.existsSync(path.join(T, ".evidence", "c", "evidence.html")), r.out);
  r = cli(["start", "重复的 id", "--id", "c"]);
  check("C02", "start 重复 id 被拒", r.code === 1, r.err);
  r = cli(["add", path.join(SHOTS, "01.png"), "-m", "点击【新增】 → 打开空白单据"]);
  check("C03", "add 图片文件", r.code === 0 && r.out.startsWith("[1] 001.png"), r.out);
  r = cli(["add", "-", "-m", "!直接点【确定】 → 报错「仓库名称不能为空」"], fs.readFileSync(path.join(SHOTS, "02.png")));
  check("C04", "add 从 stdin 读图片", r.code === 0 && r.out.startsWith("[2] 002.png") && r.out.includes("!"), r.out);
  r = cli(["add", path.join(SHOTS, "03.png")]);
  check("C05", "add 缺 -m 退出码 1", r.code === 1, r.err.split("\n")[0]);
  fs.writeFileSync(path.join(here, ".tmp-cli", "not-image.txt"), "hello");
  r = cli(["add", path.join(here, ".tmp-cli", "not-image.txt"), "-m", "a → b"]);
  check("C06", "add 非图片文件被拒", r.code === 1 && r.err.includes("不认识"), r.err);
  r = cli(["add", path.join(SHOTS, "04.png"), "-m", "点击【生单 › 销售出库单】 → 弹出生单窗口", "--mark", "10,20,30,40=标注一", "--mark=5,5,5,5"]);
  check("C07", "add 带两个标注", r.code === 0, r.out);
  let rows = read();
  check("C08", "说明文字按第一个箭头切成动作 / 结果", rows.length === 3 && rows[0].action === "点击【新增】" && rows[0].result === "打开空白单据" && !rows[0].abnormal && rows[1].abnormal && rows[2].action === "点击【生单 › 销售出库单】", rows.map((f) => `${f.abnormal ? "!" : ""}${f.action}→${f.result}`).join(" | "));
  check("C09", "标注存进记录", rows[2].marks?.length === 2 && rows[2].marks[0].note === "标注一" && rows[2].marks[1].w === 5, JSON.stringify(rows[2].marks));
  r = cli(["edit", "3", "-m", "改后的动作 → 改后的结果", "--mark", "1,1,1,1=新标注"]);
  rows = read();
  check("C10", "edit 改说明和标注", r.code === 0 && rows[2].action === "改后的动作" && rows[2].marks[0].note === "新标注", r.out);
  r = cli(["edit", "3", "--clear-marks"]);
  check("C11", "edit --clear-marks 清掉标注", r.code === 0 && read()[2].marks === undefined, r.out);
  r = cli(["edit", "99", "-m", "a → b"]);
  check("C12", "edit 不存在的序号被拒", r.code === 1, r.err);
  r = cli(["rm", "2"]);
  rows = read();
  check("C13", "rm 删帧并重排编号和文件名", r.code === 0 && rows.length === 2 && rows[0].seq === 1 && rows[1].seq === 2 && rows[1].file === "002.png" && rows[1].action === "改后的动作" && !fs.existsSync(path.join(T, ".evidence", "c", "003.png")) && files().join() === "001.png,002.png", `${r.out}；文件：${files().join()}`);
  r = cli(["list"]);
  check("C14", "list 列出用例", r.code === 0 && r.out.includes("2 帧") && r.out.includes("命令行自测"), r.out);
  r = cli(["build"]);
  check("C15", "build 重新生成 evidence.html", r.code === 0 && fs.readFileSync(path.join(T, ".evidence", "c", "evidence.html"), "utf8").includes("改后的结果"), r.out);
  r = cli(["shot", "-m", "a → b", "--cdp", "1"]);
  check("C16", "shot 连不上调试端口时退出码 1", r.code === 1 && r.err.includes("连不上"), r.err);
  r = runTool(["shot", "-m", "a → b", "--cdp", String(PORT), "--target", "__没有这个页面__"]);
  check("C17", "shot 找不到目标页面时退出码 1", r.code === 1 && r.err.includes("没有 URL"), r.err);
  r = runTool(["add", path.join(SHOTS, "01.png"), "-m", "a → b"], { root: path.join(here, ".tmp-cli", "empty") });
  check("C18", "还没有用例时 add 报错", r.code === 1 && r.err.includes("还没有用例"), r.err);

  // ===== 命令输出帧：ev run（直接记进自测记录本身）=====
  const own = () => fs.readFileSync(path.join(RUN, "evidence.jsonl"), "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
  const runCmd = (cmdline, m) => {
    const args = [TOOL, "run", "--root", here];
    if (m) args.push("-m", m);
    args.push("--", cmdline);
    const x = spawnSync(process.execPath, args, { encoding: "utf8", cwd: ROOT });
    return { code: x.status, out: (x.stdout || "").trim(), err: (x.stderr || "").trim() };
  };
  const n0 = own().length;
  r = runCmd("node evidence.mjs list --root selftest", `用 evidence run 列出当前用例 → 自测记录里已有 ${n0} 帧`);   // 用相对路径：记录里不出现本机目录
  let last = own().slice(-1)[0];
  check("C19", "run 把命令输出记成文本帧", r.code === 0 && own().length === n0 + 1 && last.type === "text" && last.exitCode === 0 && !last.abnormal && last.lines.some((l) => l.includes(`${n0} 帧`)) && fs.existsSync(path.join(RUN, last.file)), r.out);
  r = runCmd(`node -e "console.error('模拟：编译失败');process.exit(3)"`);
  last = own().slice(-1)[0];
  check("C20", "run 的命令失败：记为异常帧，ev 自己退出码 0", r.code === 0 && last.exitCode === 3 && last.abnormal && last.action.startsWith("执行 ") && last.result.startsWith("退出码 3"), r.out);
  r = runCmd(`node -e "for(let i=1;i<=100;i++)console.log('line '+i)"`, "输出 100 行的长日志 → 画布上只留头 10 行和尾 18 行");
  last = own().slice(-1)[0];
  check("C21", "run 长输出截断，完整内容留在 .txt", r.code === 0 && last.lines.length === 29 && last.lines.some((l) => l.includes("省略 72 行")) && fs.readFileSync(path.join(RUN, last.file), "utf8").trim().split("\n").length === 100, `画布上 ${last.lines.length} 行`);
  r = runTool(["run"]);
  check("C22", "run 不带命令退出码 1", r.code === 1, r.err.split("\n")[0]);

  // ===== 把全部结果画成一页，截成最后一帧 =====
  const passed = results.filter((x) => x.pass).length;
  const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  fs.writeFileSync(LOG, `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>EvidenceChain 自测结果</title>
<style>body{margin:0;padding:22px 28px;box-sizing:border-box;background:#1E2126;color:#D7DBE0;font:16px/1.7 Consolas,"Microsoft YaHei",monospace;column-count:3;column-gap:40px}
h1{font-size:19px;margin:0 0 12px;color:#fff;column-span:all}.p{color:#5BD67A;break-inside:avoid}.f{color:#FF7B72}.s{color:#8B939E}</style></head>
<body><h1>EvidenceChain 自测 ${new Date().toISOString().slice(0, 10)}　通过 ${passed} / ${results.length}</h1>
${results.map((x) => `<div class="${x.pass ? "p" : "f"}">${x.pass ? "PASS" : "FAIL"}  ${esc(x.id)}  ${esc(x.name)}${x.detail ? `<span class="s">  — ${esc(x.detail)}</span>` : ""}</div>`).join("\n")}
</body></html>`);
  await c.send("Page.navigate", { url: pathToFileURL(LOG).href });
  for (let i = 0; i < 50; i++) { if (await ev('document.readyState === "complete" && !!document.querySelector(".f, .p")')) break; await sleep(100); }
  await sleep(500);
  await c.send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  console.log(runTool(["shot", "-m", `跑完全部检查 → ${results.length} 项里 ${passed} 项通过${passed === results.length ? "" : `，${results.length - passed} 项失败`}`, "--cdp", String(PORT), "--target", "log.html", "--full"]).out);     // --full：整页截图，顺带测掉这个选项

  c.close();
  chrome.kill();
  await sleep(800);
  cleanup();
  console.log(`\n自测记录：${path.join(RUN, "evidence.html")}`);
  console.log(`结果：通过 ${passed} / ${results.length}`);
  process.exit(passed === results.length ? 0 : 1);
}

function pngSize(b) {
  return b.length > 24 && b[0] === 0x89 && b[1] === 0x50 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null;
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
