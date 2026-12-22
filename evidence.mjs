#!/usr/bin/env node
// evidence —— 把一个测试用例的关键步骤截图，按先后顺序串成一张可缩放的流程画布（单个 HTML 文件）。
// 给 AI 用：每做完一个关键步骤，截一张图、写一句「动作 → 结果」交给它；审查者打开 evidence.html 一屏看完整个过程。
//
//   node evidence.mjs start <用例名> -c "<验收点>" [-c …] [--need image,text] [--id <目录名>] [--cols <列数>]
//                                                                    开始一个用例：必须先登记验收点清单；--need 声明必需证据类型（默认 image）
//   node evidence.mjs add <图片路径|-> -c <编号> -m "<动作 → 结果>" [--at <时间>]   追加一帧；必须挂靠验收点
//   node evidence.mjs shot -c <编号> -m "<动作 → 结果>" [--cdp <端口>] [--target <关键字>] [--full]
//                                                                    现场截屏并追加：截调试端口里浏览器的当前页
//   node evidence.mjs edit <序号> [-m "<…>"] [--mark …] [--clear-marks]  改说明 / 标注（封板后不能改异常标记和标注）
//   node evidence.mjs rm <序号> --reason "<原因>"                        删一帧（异常帧禁止删；删帧要给原因）
//   node evidence.mjs run -c <编号> [-m "<动作 → 结果>"] -- <命令>        执行命令，输出记成一帧（退出码非 0 自动标红）
//   node evidence.mjs finish                                             完整性校验 + 封板：验收点全覆盖、证据类型齐备才能通过
//   node evidence.mjs build | open | list                                重新生成 / 打开 / 列出用例
//   node evidence.mjs hub [--open]                                       生成全部用例的总览页 index.html（批量查看）
//
// 说明文字：「→」前是动作（画在箭头上），后是结果（写在图下）；以「!」开头 = 异常帧（标红）。
//   菜单路径里的分隔用「›」，不要用「→」。例：-m "点击【保存】 → 提示保存成功，编号 SO-001"
// 标注：--mark x,y,w,h[=说明]，坐标是截图像素（左上角为原点），可以写多个。
// 目录：<根>/.evidence/<runId>/{meta.json, evidence.jsonl, 001.png…, 001.txt…, evidence.html}
//   根目录：--root > 环境变量 EVIDENCE_ROOT > 当前目录。
// 零依赖。Node >= 18；shot 需要 Node >= 22（用到内置 WebSocket）。
import fs from "node:fs";
import path from "node:path";
import { execSync, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const TEMPLATE = fileURLToPath(new URL("./viewer.html", import.meta.url));
const DATE_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const MARK_RE = /^(-?\d+)\s*,\s*(-?\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:=([\s\S]*))?$/;
// 文本帧（命令输出）的版面：和查看器里的画法一一对应，改这里要同步改 viewer.html
const TEXT = { width: 1000, lineH: 20, head: 10, tail: 18, maxLine: 220 };
const p2 = (n) => String(n).padStart(2, "0");
const fmt = (d) => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
const stamp = (d) => `${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

function usage(msg) {
  if (msg) console.error(msg + "\n");
  console.error(`用法：
  node evidence.mjs start <用例名> -c "<验收点>" [-c …] [--need image,text]   开始一个用例，必须先登记验收点清单
  node evidence.mjs add <图片路径|-> -c <编号> -m "<动作 → 结果>" [--at <时间>]   追加一帧，必须挂靠验收点
  node evidence.mjs shot -c <编号> -m "<动作 → 结果>" [--cdp <端口>] [--target <关键字>] [--full]
                                                                   现场截屏并追加（截调试端口里浏览器的当前页）
  node evidence.mjs edit <序号> [-m "<…>"] [--mark …] [--clear-marks]   改说明 / 标注
  node evidence.mjs rm <序号> --reason "<原因>"                          删一帧（异常帧禁止删）
  node evidence.mjs run -c <编号> [-m "<动作 → 结果>"] -- <命令>          执行命令，输出记成一帧（退出码非 0 自动标红）
  node evidence.mjs finish                                              完整性校验 + 封板
  node evidence.mjs build | open | list                                 重新生成 / 打开 / 列出用例
  node evidence.mjs hub [--open]                                        全部用例的总览页（批量查看）
通用参数：--root <根目录>（默认 ./，或环境变量 EVIDENCE_ROOT）；除 start 外可用 --run <用例目录> 指定用例。
验收点：start 用 -c 登记清单（自动编号 C1、C2…）；之后每一帧都用 -c 挂靠（多个用逗号分隔），不挂靠的帧会被拒绝。
证据类型：--need 声明这条链要求哪几类，默认 image（界面/实物截图）；text = 命令/数据输出。finish 时校验。
说明文字：「→」前是动作（画在箭头上），后是结果（写在图下）；以「!」开头 = 异常帧。菜单路径用「›」分隔。
标注：--mark x,y,w,h[=说明]，坐标为截图像素（左上角原点），可重复写多个。`);
  process.exit(1);
}

/* ---------- 参数 ---------- */

function parseArgs(argv) {
  const pos = [], flags = {};
  const keyed = new Set(["-m", "--note", "--run", "--root", "--at", "--id", "--cols", "--cdp", "--target", "--wait", "--need", "--reason"]);
  const put = (k, v) => {
    if (k === "mark") (flags.mark ||= []).push(v);
    else if (k === "c" || k === "claim") (flags.claim ||= []).push(v);
    else flags[k] = v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (keyed.has(a) || a === "-c" || a === "--claim") {
      if (i + 1 >= argv.length) usage(`参数 ${a} 缺少取值`);
      put(a.replace(/^--?/, ""), argv[++i]);
    } else if (a === "--mark") {
      if (i + 1 >= argv.length) usage("参数 --mark 缺少取值");
      put("mark", argv[++i]);
    } else if (a.startsWith("-") && a.includes("=")) {
      const [k, ...v] = a.replace(/^--?/, "").split("=");
      put(k, v.join("="));
    } else if (a === "--full" || a === "--clear-marks" || a === "--open") flags[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
    else pos.push(a);
  }
  if (flags.note) flags.m = flags.note;
  return { pos, flags };
}

// 「动作 → 结果」；以 ! 开头 = 异常。只在第一个箭头处切分。
function parseNote(raw) {
  let s = String(raw).trim(), abnormal = false;
  if (s.startsWith("!")) {
    abnormal = true;
    s = s.slice(1).trim();
  }
  const parts = s.split(/\s*(?:→|->|—>)\s*/);
  if (parts.length < 2) return { action: "", result: s, abnormal };
  return { action: parts[0].trim(), result: parts.slice(1).join(" → ").trim(), abnormal };
}

function parseMarks(list) {
  return (list || []).map((s) => {
    const m = MARK_RE.exec(s);
    if (!m) fail(`--mark 格式应为 x,y,w,h[=说明]：${s}`);
    return { x: +m[1], y: +m[2], w: +m[3], h: +m[4], ...(m[5] != null ? { note: m[5] } : {}) };
  });
}

// 说明文字必须带「结果」：这是每帧唯一的文字约束
function noteFrom(flags, cmd) {
  const how = { add: 'add <图片路径|-> -m "动作 → 结果"', shot: 'shot -m "动作 → 结果" [--cdp 端口]', edit: 'edit <序号> -m "动作 → 结果"' }[cmd];
  if (!flags.m || !String(flags.m).trim()) usage(`${how}：缺少 -m "${cmd === "edit" ? "动作 → 结果" : "动作 → 结果"}"`);
  const note = parseNote(flags.m);
  if (!note.result) fail(`说明文字缺少「结果」部分：写成「动作 → 结果」（收到：${flags.m}）`);
  return note;
}

function checkAt(flags) {
  if (flags.at && !DATE_RE.test(flags.at)) fail(`--at 格式应为 YYYY-MM-DD HH:mm:ss（收到：${flags.at}）`);
}

/* ---------- meta / 验收点 / 封板 ---------- */

function readMeta(dir) {
  return JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
}

function saveMeta(dir, meta) {
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify(meta, null, 2));
}

const NEED_TYPES = ["image", "text"];

// 每帧必须挂靠验收点：把 -c 解析成编号并校验存在
function claimFrom(flags, meta) {
  const ids = [...new Set((flags.claim || []).flatMap((s) => String(s).split(",")).map((s) => s.trim()).filter(Boolean))];
  if (!ids.length) fail("每帧必须挂靠验收点：加 -c <编号>（如 -c C1，多个用逗号分隔 C1,C2）");
  const known = new Set((meta.claims || []).map((c) => c.id));
  const bad = ids.filter((id) => !known.has(id));
  if (bad.length) fail(`验收点 ${bad.join("、")} 不存在。这条链登记的是：${(meta.claims || []).map((c) => `${c.id} ${c.text}`).join("；")}`);
  return ids;
}

// 封板之后不允许再改动链本身（规范 2.1：追加式；补验证请开新链）
function ensureOpen(dir) {
  const meta = readMeta(dir);
  if (meta.finishedAt) fail(`这条链已在 ${meta.finishedAt} 封板，不能再追加或删除帧。需要补验证就开一条新链`);
  return meta;
}

/* ---------- 存储 ---------- */

const rootDir = (flags) => path.resolve(flags.root || process.env.EVIDENCE_ROOT || process.cwd());
const evidenceDir = (root) => path.join(root, ".evidence");
const frameFile = (dir) => path.join(dir, "evidence.jsonl");

function readFrames(dir) {
  const file = frameFile(dir);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

// 写回帧列表，并让图片文件名和序号保持一致（先全改临时名再改最终名，避免互相覆盖）
function saveFrames(dir, frames) {
  const old = readFrames(dir), keep = new Set(frames.map((f) => f.file));
  for (const f of old) if (!keep.has(f.file)) fs.rmSync(path.join(dir, f.file), { force: true });   // 被删帧的图片
  const exts = frames.map((f) => path.extname(f.file).toLowerCase());
  frames.forEach((f, i) => {
    if (fs.existsSync(path.join(dir, f.file))) fs.renameSync(path.join(dir, f.file), path.join(dir, `.tmp-${i}`));
  });
  frames.forEach((f, i) => {
    f.seq = i + 1;
    f.file = `${String(f.seq).padStart(3, "0")}${exts[i]}`;
    fs.renameSync(path.join(dir, `.tmp-${i}`), path.join(dir, f.file));
  });
  fs.writeFileSync(frameFile(dir), frames.map((f) => JSON.stringify(f)).join("\n") + "\n");
}

// 当前用例：优先 .current 指针，其次最新的一个
function currentRun(root) {
  const base = evidenceDir(root);
  const pointer = path.join(base, ".current");
  if (fs.existsSync(pointer)) {
    const dir = path.join(base, fs.readFileSync(pointer, "utf8").trim());
    if (fs.existsSync(path.join(dir, "meta.json"))) return dir;
  }
  const all = listRuns(root);
  if (!all.length) fail("还没有用例。先执行：node evidence.mjs start <用例名>");
  return all[all.length - 1].dir;
}

function listRuns(root) {
  const base = evidenceDir(root);
  if (!fs.existsSync(base)) return [];
  return fs
    .readdirSync(base)
    .filter((d) => fs.existsSync(path.join(base, d, "meta.json")))
    .map((d) => ({ dir: path.join(base, d), meta: JSON.parse(fs.readFileSync(path.join(base, d, "meta.json"), "utf8")) }))
    .sort((a, b) => a.dir.localeCompare(b.dir));
}

function sniff(b) {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { ext: "png", mime: "image/png" };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { ext: "jpg", mime: "image/jpeg" };
  if (b.toString("ascii", 0, 3) === "GIF") return { ext: "gif", mime: "image/gif" };
  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return { ext: "webp", mime: "image/webp" };
  if (/^(\s*<\?xml|\s*<svg)/.test(b.toString("utf8", 0, 200))) return { ext: "svg", mime: "image/svg+xml" };
  return fail("不认识的图片格式（支持 png / jpg / gif / webp / svg）");
}

const pngSize = (b) => (b.length > 24 && b[0] === 0x89 && b[1] === 0x50 ? [b.readUInt32BE(16), b.readUInt32BE(20)] : null);

/* ---------- 生成 evidence.html ---------- */

function build(dir) {
  const meta = JSON.parse(fs.readFileSync(path.join(dir, "meta.json"), "utf8"));
  const frames = readFrames(dir).map((f) => {
    if (f.type === "text") return f;                  // 文本帧不带图，内容在记录里
    const buf = fs.readFileSync(path.join(dir, f.file));
    return { ...f, href: `data:${sniff(buf).mime};base64,${buf.toString("base64")}` };
  });
  const json = JSON.stringify({ meta, frames }).replace(/</g, "\\u003c");
  fs.writeFileSync(path.join(dir, "evidence.html"), fs.readFileSync(TEMPLATE, "utf8").replace("__DATA__", json));
  return frames.length;
}

/* ---------- 帧的增改 ---------- */

function addFrame(dir, buf, note, extra) {
  const frames = readFrames(dir);
  const seq = frames.length + 1;
  const file = `${String(seq).padStart(3, "0")}.${sniff(buf).ext}`;
  fs.writeFileSync(path.join(dir, file), buf);
  frames.push({ seq, file, at: fmt(new Date()), claims: extra.claims, ...note,
    ...(extra.marks?.length ? { marks: extra.marks } : {}), ...(extra.at ? { at: extra.at } : {}) });
  fs.writeFileSync(frameFile(dir), frames.map((f) => JSON.stringify(f)).join("\n") + "\n");
  build(dir);
  const size = pngSize(buf);
  console.log(`[${seq}] ${file}${size ? `  ${size[0]}×${size[1]}` : ""}  [${extra.claims.join(",")}]  ${note.abnormal ? "!" : ""}${note.action ? note.action + " → " : ""}${note.result}`);
}

/* ---------- 文本帧：命令输出 ---------- */

// 先按 UTF-8 严格解，解不了按 GBK（中文 Windows 上很多命令行的输出是 GBK）
function decode(buf) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    try {
      return new TextDecoder("gbk").decode(buf);
    } catch {
      return buf.toString("utf8");
    }
  }
}

// 执行一条命令（经系统 shell），stdout / stderr 按到达顺序合在一起
function runCommand(cmdline, timeoutMs) {
  return new Promise((resolve) => {
    const t0 = Date.now(), chunks = [];
    const child = spawn(cmdline, { shell: true, windowsHide: true });
    const done = (code) => resolve({ text: decode(Buffer.concat(chunks)), code, ms: Date.now() - t0 });
    child.stdout.on("data", (d) => chunks.push(Buffer.from(d)));
    child.stderr.on("data", (d) => chunks.push(Buffer.from(d)));
    child.on("error", (e) => { chunks.push(Buffer.from(String(e.message))); done(-1); });
    child.on("close", (code) => done(code == null ? -1 : code));
    if (timeoutMs) setTimeout(() => child.kill(), timeoutMs).unref();
  });
}

function addTextFrame(dir, { cmd, text, code, ms }, note, claims) {
  const frames = readFrames(dir);
  const seq = frames.length + 1;
  const file = `${String(seq).padStart(3, "0")}.txt`;
  const clean = text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\t/g, "    ").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "").replace(/\r/g, "").replace(/\n+$/, "");
  fs.writeFileSync(path.join(dir, file), clean + "\n");
  const all = clean ? clean.split("\n") : ["（命令没有任何输出）"];
  const skipped = all.length - TEXT.head - TEXT.tail;
  const lines = (skipped > 0 ? [...all.slice(0, TEXT.head), `…（中间省略 ${skipped} 行，完整输出见 ${file}）`, ...all.slice(-TEXT.tail)] : all)
    .map((l) => (l.length > TEXT.maxLine ? l.slice(0, TEXT.maxLine) + "…" : l));
  frames.push({ seq, file, at: fmt(new Date()), claims, ...note, type: "text", cmd, exitCode: code, ms, w: TEXT.width, h: 64 + lines.length * TEXT.lineH, lines });
  fs.writeFileSync(frameFile(dir), frames.map((f) => JSON.stringify(f)).join("\n") + "\n");
  build(dir);
  console.log(`[${seq}] ${file}  ${lines.length} 行  退出码 ${code}  [${claims.join(",")}]  ${note.abnormal ? "!" : ""}${note.action ? note.action + " → " : ""}${note.result}`);
}

/* ---------- 浏览器 ---------- */

// 找一个 Chromium 内核的浏览器（Chrome 优先，其次 Edge）；环境变量 EVIDENCE_BROWSER 可指定
function findBrowser() {
  return (
    [
      process.env.EVIDENCE_BROWSER, process.env.CHROME,
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
      `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
      "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser",
    ]
      .filter(Boolean)
      .find((p) => { try { return fs.existsSync(p); } catch { return false; } }) || null
  );
}

// 连上 Chromium 的调试端口（浏览器需以 --remote-debugging-port=<端口> 启动），返回 { page, send, close }
async function cdpConnect({ cdp, target }) {
  if (typeof WebSocket === "undefined") fail(`这条命令需要 Node 22 及以上（用到内置 WebSocket），当前 ${process.version}`);
  const base = /^\d+$/.test(cdp) ? `http://127.0.0.1:${cdp}` : /^https?:/.test(cdp) ? cdp.replace(/\/+$/, "") : `http://${cdp}`;
  let pages;
  try {
    pages = await (await fetch(base + "/json/list")).json();
  } catch (e) {
    return fail(`连不上调试端口 ${base}（${e.message}）。浏览器要用 --remote-debugging-port=<端口> 启动`);
  }
  pages = (Array.isArray(pages) ? pages : []).filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  // 指定了 --target 就必须命中：宁可报错，也不能悄悄截成别的页面
  const page = target
    ? pages.find((t) => (t.url || "").includes(target) || (t.title || "").includes(target))
    : pages.find((t) => !/^devtools:/.test(t.url || "")) || pages[0];
  if (!page) return fail(target ? `没有 URL 或标题包含「${target}」的页面` : "浏览器里没有打开的页面");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, no) => {
    ws.onopen = ok;
    ws.onerror = () => no(new Error("WebSocket 连接失败"));
  });
  let seq = 0;
  const waiting = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data), p = waiting.get(m.id);
    if (!p) return;
    waiting.delete(m.id);
    m.error ? p.reject(new Error(m.error.message)) : p.resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      waiting.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { page, send, close: () => ws.close() };
}

/* ---------- 命令 ---------- */

function cmdStart({ pos, flags }) {
  const title = pos[0];
  if (!title) usage("start 需要用例名");
  const texts = (flags.claim || []).flatMap((s) => String(s).split(",")).map((s) => s.trim()).filter(Boolean);
  if (!texts.length) fail("start 必须先登记验收点清单（审查者靠它对照证据）：-c \"验收点描述\"，可重复写多条");
  const need = String(flags.need || "image").split(",").map((s) => s.trim()).filter(Boolean);
  const bad = need.filter((n) => !NEED_TYPES.includes(n));
  if (bad.length) fail(`--need 只支持 ${NEED_TYPES.join(" / ")}（image = 界面/实物截图，text = 命令/数据输出）：${bad.join("、")}`);
  const base = evidenceDir(rootDir(flags));
  const id = flags.id || stamp(new Date());
  const dir = path.join(base, id);
  if (fs.existsSync(dir)) fail(`用例目录已存在：${dir}`);
  const cols = Number(flags.cols || 0);
  if (cols && !(Number.isInteger(cols) && cols > 0)) fail("--cols 必须是正整数");
  fs.mkdirSync(dir, { recursive: true });
  const claims = texts.map((text, i) => ({ id: `C${i + 1}`, text }));
  fs.writeFileSync(path.join(dir, "meta.json"), JSON.stringify({ id, title, startedAt: fmt(new Date()), cols, need, claims }, null, 2));
  fs.writeFileSync(frameFile(dir), "");
  fs.writeFileSync(path.join(base, ".current"), id);
  build(dir);
  console.log(`已开始用例「${title}」：${dir}`);
  console.log(`验收点：${claims.map((c) => `${c.id} ${c.text}`).join("；")}  必需证据：${need.join(" + ")}`);
}

function cmdAdd({ pos, flags }) {
  const src = pos[0];
  if (!src) usage('add 用法：node evidence.mjs add <图片路径|-> -c <编号> -m "<动作 → 结果>" [--at "YYYY-MM-DD HH:mm:ss"]');
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  const meta = ensureOpen(dir);
  const note = noteFrom(flags, "add");
  const claims = claimFrom(flags, meta);
  checkAt(flags);
  const buf = src === "-" ? fs.readFileSync(0) : fs.readFileSync(src);
  addFrame(dir, buf, note, { at: flags.at, marks: parseMarks(flags.mark), claims });
}

async function cmdShot({ flags }) {
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  const meta = ensureOpen(dir);
  const note = noteFrom(flags, "shot");
  const claims = claimFrom(flags, meta);
  if (flags.wait) await sleep(Number(flags.wait) || 0);
  const c = await cdpConnect({ cdp: flags.cdp || process.env.EVIDENCE_CDP || "9222", target: flags.target });
  let buf;
  try {
    const params = { format: "png" };
    if (flags.full) {
      const m = await c.send("Page.getLayoutMetrics");
      const cs = m.cssContentSize || m.contentSize;
      params.clip = { x: 0, y: 0, width: Math.ceil(cs.width), height: Math.ceil(cs.height), scale: 1 };
      params.captureBeyondViewport = true;
    }
    buf = Buffer.from((await c.send("Page.captureScreenshot", params)).data, "base64");
  } finally {
    c.close();
  }
  addFrame(dir, buf, note, { marks: parseMarks(flags.mark), claims });
}

function cmdEdit({ pos, flags }) {
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  const meta = readMeta(dir);
  const frames = readFrames(dir);
  const f = frames.find((x) => x.seq === Number(pos[0]));
  if (!f) fail(`没有第 ${pos[0] || "?"} 帧（共 ${frames.length} 帧）`);
  const note = flags.m ? noteFrom(flags, "edit") : null;
  if (meta.finishedAt) {
    if (note && note.abnormal !== f.abnormal) fail("已封板的链不允许改异常标记（规范 2.3：例外必须保留）");
    if (flags.mark || flags.clearMarks) fail("已封板的链不允许改标注；需要补标注就开一条新链");
  }
  if (note) Object.assign(f, note);
  checkAt(flags);
  if (flags.at) f.at = flags.at;
  if (flags.mark) f.marks = parseMarks(flags.mark);
  if (flags.clearMarks) delete f.marks;
  saveFrames(dir, frames);
  build(dir);
  console.log(`已改第 ${f.seq} 帧：${f.abnormal ? "!" : ""}${f.action ? f.action + " → " : ""}${f.result}`);
}

function cmdRm({ pos, flags }) {
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  const meta = ensureOpen(dir);
  const frames = readFrames(dir);
  const f = frames.find((x) => x.seq === Number(pos[0]));
  if (!f) fail(`没有第 ${pos[0] || "?"} 帧（共 ${frames.length} 帧）`);
  if (f.abnormal) fail(`第 ${f.seq} 帧是异常帧，不能删（规范 2.3：例外必须保留）。它记录的失败和正常步骤一样是证据`);
  if (!flags.reason) fail('删帧必须说明原因：--reason "误采集"');
  meta.deletions = [...(meta.deletions || []), { seq: f.seq, action: f.action, result: f.result, reason: flags.reason, at: fmt(new Date()) }];
  saveMeta(dir, meta);
  frames.splice(frames.indexOf(f), 1);
  saveFrames(dir, frames);
  build(dir);
  console.log(`已删第 ${f.seq} 帧（${f.file}，原因：${flags.reason}），剩 ${frames.length} 帧`);
}

// 完整性校验 + 封板：验收点全覆盖、声明的证据类型齐备，才允许交付
function cmdFinish({ flags }) {
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  const meta = readMeta(dir);
  if (meta.finishedAt) return fail(`这条链已在 ${meta.finishedAt} 封板，不用重复 finish`);
  const frames = readFrames(dir);
  const claims = meta.claims || [];
  const hasImage = frames.some((f) => f.type !== "text");
  const hasText = frames.some((f) => f.type === "text");
  const typeHas = { image: hasImage, text: hasText };
  const rows = claims.map((c) => {
    const hit = frames.filter((f) => (f.claims || []).includes(c.id)).map((f) => "#" + f.seq);
    return { ...c, hit, ok: hit.length > 0 };
  });
  const missingNeed = (meta.need || []).filter((n) => !typeHas[n]);
  const badClaims = rows.filter((r) => !r.ok);
  console.log(`验收点（${rows.filter((r) => r.ok).length}/${rows.length} 已覆盖）：`);
  for (const r of rows) console.log(`  ${r.ok ? "✓" : "✗"} ${r.id} ${r.text}${r.hit.length ? "  ← " + r.hit.join(" ") : "  ← 没有任何帧挂靠"}`);
  console.log(`证据类型（要求 ${(meta.need || []).join(" + ") || "—"}）：image ${hasImage ? "✓" : "✗"}、text ${hasText ? "✓" : "✗"}；共 ${frames.length} 帧，其中异常 ${frames.filter((f) => f.abnormal).length} 帧${(meta.deletions || []).length ? `；删除记录 ${(meta.deletions || []).length} 条` : ""}`);
  if (badClaims.length || missingNeed.length) {
    if (badClaims.length) console.error(`未通过：${badClaims.map((r) => r.id).join("、")} 没有关联帧`);
    if (missingNeed.length) console.error(`未通过：缺少要求的证据类型 ${missingNeed.join("、")}`);
    process.exit(1);
  }
  meta.finishedAt = fmt(new Date());
  saveMeta(dir, meta);
  build(dir);
  console.log(`校验通过，已封板（此后不能再追加/删帧）：${path.join(dir, "evidence.html")}`);
}

function cmdBuild({ flags }) {                        // 查看器模板改了之后，不必重新 add
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  console.log(`${dir}  ${build(dir)} 帧`);
}

async function cmdRun({ flags }, cmdline) {           // 命令输出记成一帧；命令自己失败不算工具自身失败
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  const meta = ensureOpen(dir);
  const claims = claimFrom(flags, meta);
  const res = await runCommand(cmdline, Number(flags.timeout) || 0);
  const dur = res.ms < 1000 ? `${res.ms} 毫秒` : `${(res.ms / 1000).toFixed(1)} 秒`;
  const note = flags.m ? parseNote(flags.m) : { action: `执行 ${cmdline.length > 30 ? cmdline.slice(0, 30) + "…" : cmdline}`, result: "", abnormal: false };   // 完整命令写在文本块里，箭头上只留开头
  if (!note.result) note.result = `退出码 ${res.code}，用时 ${dur}`;
  if (res.code !== 0) note.abnormal = true;           // 退出码非 0 = 异常帧
  addTextFrame(dir, { cmd: cmdline, ...res }, note, claims);
}

function cmdOpen({ flags }) {
  const html = path.join(flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags)), "evidence.html");
  openHtml(html);
  console.log(html);
}

function openHtml(html) {
  const browser = findBrowser();
  if (browser) spawn(browser, [html], { detached: true, stdio: "ignore" }).unref();   // 优先 Chromium：旧内核渲染不了
  else if (process.platform === "win32") execSync(`start "" "${html}"`);
  else if (process.platform === "darwin") execSync(`open "${html}"`);
  else execSync(`xdg-open "${html}"`);
}

// 全部用例的总览页：批量查看每条链的帧数、验收点覆盖、异常、封板状态
function cmdHub({ flags }) {
  const root = rootDir(flags);
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const all = listRuns(root).map(({ dir, meta }) => {
    const frames = readFrames(dir);
    const claims = meta.claims || [];
    const covered = claims.filter((c) => frames.some((f) => (f.claims || []).includes(c.id))).length;
    const types = new Set(frames.map((f) => f.type || "image"));
    const missingNeed = (meta.need || []).filter((n) => !types.has(n));
    return { id: meta.id, title: meta.title, startedAt: meta.startedAt, finishedAt: meta.finishedAt,
      frames: frames.length, abnormal: frames.filter((f) => f.abnormal).length,
      covered, claims: claims.length, types: [...types].join("+") || "—", missingNeed };
  });
  const status = (r) =>
    r.finishedAt ? `<span class="ok">已封板 ${esc(r.finishedAt.slice(5))}</span>`
    : r.missingNeed.length ? `<span class="bad">缺证据类型</span>`
    : r.covered < r.claims ? `<span class="bad">验收点缺 ${r.claims - r.covered} 条</span>`
    : '<span class="warn">未封板</span>';
  const rows = all.map((r) => `    <tr>
      <td><a href="${r.id}/evidence.html">${esc(r.title)}</a><span class="id">${esc(r.id)}</span></td>
      <td>${esc(r.startedAt.slice(0, 16))}</td><td class="n">${r.frames}</td>
      <td class="n">${r.abnormal ? `<span class="bad">! ${r.abnormal}</span>` : "0"}</td>
      <td class="n">${r.covered}/${r.claims}</td><td>${esc(r.types)}</td><td>${status(r)}</td>
    </tr>`).join("\n");
  const html = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>EvidenceChain 用例总览</title>
<style>
  body{margin:0;padding:34px 40px;background:#F1F3F6;color:#1F2329;font:14px/1.6 "Microsoft YaHei","Segoe UI",sans-serif}
  h1{font-size:20px;margin:0 0 4px} .sub{color:#868C96;margin:0 0 22px}
  table{border-collapse:collapse;width:100%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.08)}
  th,td{border:1px solid #E1E4E9;padding:10px 14px;text-align:left;vertical-align:top}
  th{background:#F3F5F8;color:#555;font-weight:700;white-space:nowrap}
  td a{color:#1F4FD8;font-weight:700;text-decoration:none}
  td a:hover{text-decoration:underline}
  .id{display:block;color:#98A0AB;font-size:12px;font-weight:400;margin-top:2px}
  .n{font-variant-numeric:tabular-nums;text-align:center}
  .ok{color:#1D7A35;font-weight:700}.warn{color:#9A5B00}.bad{color:#B42318;font-weight:700}
  .empty{color:#868C96;margin-top:20px}
</style></head><body>
<h1>EvidenceChain 用例总览</h1>
<p class="sub">${all.length} 条链 · 生成于 ${fmt(new Date())} · 重新生成：node evidence.mjs hub --open</p>
${all.length ? `<table>
<thead><tr><th>用例</th><th>开始时间</th><th>帧数</th><th>异常</th><th>验收点</th><th>证据类型</th><th>状态</th></tr></thead>
<tbody>
${rows}
</tbody></table>` : '<p class="empty">还没有用例。先执行：node evidence.mjs start "用例名" -c "验收点"</p>'}
</body></html>`;
  const out = path.join(evidenceDir(root), "index.html");
  fs.writeFileSync(out, html);
  console.log(out);
  if (flags.open) openHtml(out);
}

function cmdList({ flags }) {
  const all = listRuns(rootDir(flags));
  if (!all.length) return console.log("（没有用例）");
  for (const { dir, meta } of all) {
    const frames = readFrames(dir);
    const abn = frames.filter((f) => f.abnormal).length;
    const claims = meta.claims || [];
    const covered = claims.filter((c) => frames.some((f) => (f.claims || []).includes(c.id))).length;
    console.log(`${path.basename(dir)}  ${String(frames.length).padStart(3)} 帧  异常 ${abn}  验收点 ${covered}/${claims.length}${meta.finishedAt ? "  已封板" : "  未封板"}  ${meta.title}`);
  }
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const commands = { start: cmdStart, add: cmdAdd, shot: cmdShot, edit: cmdEdit, rm: cmdRm, finish: cmdFinish, build: cmdBuild, open: cmdOpen, hub: cmdHub, list: cmdList };
  if (cmd === "run") {                                // 「--」之后整段都是要执行的命令，不再当工具的参数解析
    const i = rest.indexOf("--");
    if (i < 0 || i === rest.length - 1) usage('run 用法：node evidence.mjs run [-m "<动作 → 结果>"] [--timeout 毫秒] -- <命令>');
    return cmdRun(parseArgs(rest.slice(0, i)), rest.slice(i + 1).join(" "));
  }
  if (!commands[cmd] || rest.includes("-h") || rest.includes("--help")) usage(cmd && commands[cmd] ? "" : cmd ? `未知命令：${cmd}` : "");
  return Promise.resolve(commands[cmd](parseArgs(rest))).catch((e) => fail(e.message));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main();

export { cdpConnect, findBrowser, parseNote, parseArgs };
