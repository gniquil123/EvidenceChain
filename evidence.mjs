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
//   node evidence.mjs serve [--port 7777] [--no-open]                    控制台（本地服务）：批量查看、表单建用例、默认选项设置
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
  throw new Error(msg);
}

const USAGE_TEXT = `用法：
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
  node evidence.mjs serve [--port 7777] [--no-open]                     控制台（本地服务）：批量查看、表单建用例、默认选项设置
通用参数：--root <根目录>（默认 ./，或环境变量 EVIDENCE_ROOT）；除 start 外可用 --run <用例目录> 指定用例。
验收点：start 用 -c 登记清单（自动编号 C1、C2…）；之后每一帧都用 -c 挂靠（多个用逗号分隔），不挂靠的帧会被拒绝。
证据类型：--need 声明这条链要求哪几类，默认 image（界面/实物截图）；text = 命令/数据输出。finish 时校验。
说明文字：「→」前是动作（画在箭头上），后是结果（写在图下）；以「!」开头 = 异常帧。菜单路径用「›」分隔。
标注：--mark x,y,w,h[=说明]，坐标为截图像素（左上角原点），可重复写多个。
每个命令的详细参数和示例：node evidence.mjs <命令> -h（如 node evidence.mjs add -h）`;

function usage(msg) {
  if (msg) console.error(msg + "\n");
  console.error(USAGE_TEXT);
  process.exit(1);
}

/* ---------- 参数 ---------- */

function parseArgs(argv) {
  const pos = [], flags = {};
  const keyed = new Set(["-m", "--note", "--run", "--root", "--at", "--id", "--cols", "--cdp", "--target", "--wait", "--need", "--reason", "--port"]);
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
    } else if (a === "--full" || a === "--clear-marks" || a === "--open" || a === "--no-open")
      flags[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = true;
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

// 默认选项（控制台里设置，CLI 的 start 也会用它）：存 <根>/.evidence/config.json
function readConfig(root) {
  const f = path.join(evidenceDir(root), "config.json");
  const fallback = { need: ["image"], cols: 0 };
  if (!fs.existsSync(f)) return fallback;
  try {
    const cfg = JSON.parse(fs.readFileSync(f, "utf8"));
    return { need: Array.isArray(cfg.need) && cfg.need.length ? cfg.need : fallback.need, cols: Number(cfg.cols) || 0 };
  } catch {
    return fallback;
  }
}

function saveConfig(root, cfg) {
  fs.mkdirSync(evidenceDir(root), { recursive: true });
  const clean = {
    need: (Array.isArray(cfg.need) ? cfg.need : String(cfg.need || "image").split(",")).map((s) => String(s).trim()).filter((n) => NEED_TYPES.includes(n)),
    cols: Number(cfg.cols) || 0,
  };
  if (!clean.need.length) clean.need = ["image"];
  fs.writeFileSync(path.join(evidenceDir(root), "config.json"), JSON.stringify(clean, null, 2));
  return clean;
}

// 每帧必须挂靠验收点：把 -c 解析成编号并校验存在；报错时列出这条链有哪些验收点
function claimFrom(flags, meta) {
  const ids = [...new Set((flags.claim || []).flatMap((s) => String(s).split(",")).map((s) => s.trim()).filter(Boolean))];
  const claims = meta.claims || [];
  const list = claims.map((c) => `${c.id} ${c.text}`).join("；");
  if (!ids.length) fail(`每帧必须挂靠验收点：加 -c <编号>（如 -c C1，多个用逗号分隔 -c C1,C2）。这条链登记了：${list || "（无）"}`);
  const bad = ids.filter((id) => !claims.some((c) => c.id === id));
  if (bad.length) fail(`验收点 ${bad.join("、")} 不存在。这条链登记的是：${list}。怎么改：-c 用上面列出的编号`);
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
    return fail(`连不上调试端口 ${base}（${e.message}）。\n怎么改：先把浏览器带上调试端口启动，例如 chrome --remote-debugging-port=9222，然后 shot 默认连 9222（可用 --cdp 换端口）`);
  }
  pages = (Array.isArray(pages) ? pages : []).filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
  // 指定了 --target 就必须命中：宁可报错，也不能悄悄截成别的页面
  const page = target
    ? pages.find((t) => (t.url || "").includes(target) || (t.title || "").includes(target))
    : pages.find((t) => !/^devtools:/.test(t.url || "")) || pages[0];
  if (!page) {
    const shown = (Array.isArray(pages) ? pages : []).filter((t) => t.type === "page").slice(0, 6)
      .map((t) => `  - ${(t.title || "无标题").slice(0, 40)}  ${String(t.url).slice(0, 70)}`).join("\n");
    return fail(target
      ? `没有 URL 或标题包含「${target}」的页面。\n当前打开的页面：\n${shown || "  （无）"}\n怎么改：换 --target 的关键字，或省略 --target 截当前活动页`
      : "浏览器里没有打开的页面");
  }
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
  const root = rootDir(flags);
  const cfg = readConfig(root);
  const texts = (flags.claim || []).flatMap((s) => String(s).split(",")).map((s) => s.trim()).filter(Boolean);
  if (!texts.length) fail("start 必须先登记验收点清单（审查者靠它对照证据）：-c \"验收点描述\"，可重复写多条");
  const need = String(flags.need || (cfg.need || ["image"]).join(",")).split(",").map((s) => s.trim()).filter(Boolean);
  const bad = need.filter((n) => !NEED_TYPES.includes(n));
  if (bad.length) fail(`--need 只支持 ${NEED_TYPES.join(" / ")}（image = 界面/实物截图，text = 命令/数据输出）：${bad.join("、")}`);
  const base = evidenceDir(root);
  const id = flags.id || stamp(new Date());
  const dir = path.join(base, id);
  if (fs.existsSync(dir)) fail(`用例目录已存在：${dir}\n怎么改：换一个 --id；要给已有用例继续加帧，直接 add / shot（不加 --run 会自动落到最新的链）`);
  const cols = Number(flags.cols || cfg.cols || 0);
  if (cols && !(Number.isInteger(cols) && cols > 0)) fail(`--cols 必须是正整数（如 --cols 4，收到：${flags.cols}）`);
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
  let buf;
  if (src === "-") buf = fs.readFileSync(0);
  else {
    if (!fs.existsSync(src)) fail(`找不到图片文件：${src}\n怎么改：确认路径（相对路径按当前目录解析）；也可以用 - 从 stdin 读图片字节`);
    buf = fs.readFileSync(src);
  }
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
  if (!f) fail(`没有第 ${pos[0] || "?"} 帧。有效序号是 1 到 ${frames.length}（node evidence.mjs list 或打开画布可对照）`);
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
  if (!f) fail(`没有第 ${pos[0] || "?"} 帧。有效序号是 1 到 ${frames.length}（node evidence.mjs list 或打开画布可对照）`);
  if (f.abnormal) fail(`第 ${f.seq} 帧是异常帧，不能删（规范 2.3：例外必须保留）。它记录的失败和正常步骤一样是证据`);
  if (!flags.reason) fail('删帧必须说明原因：--reason "误采集"');
  meta.deletions = [...(meta.deletions || []), { seq: f.seq, action: f.action, result: f.result, reason: flags.reason, at: fmt(new Date()) }];
  saveMeta(dir, meta);
  frames.splice(frames.indexOf(f), 1);
  saveFrames(dir, frames);
  build(dir);
  console.log(`已删第 ${f.seq} 帧（${f.file}，原因：${flags.reason}），剩 ${frames.length} 帧`);
}

// 完整性校验 + 封板（CLI 与控制台共用）：验收点全覆盖、声明的证据类型齐备
function finishChain(dir) {
  const meta = readMeta(dir);
  if (meta.finishedAt) return { ok: false, error: `这条链已在 ${meta.finishedAt} 封板，不用重复 finish` };
  const frames = readFrames(dir);
  const claims = meta.claims || [];
  const typeHas = {
    image: frames.some((f) => f.type !== "text"),
    text: frames.some((f) => f.type === "text"),
  };
  const rows = claims.map((c) => {
    const hit = frames.filter((f) => (f.claims || []).includes(c.id)).map((f) => "#" + f.seq);
    return { ...c, hit, ok: hit.length > 0 };
  });
  const missingNeed = (meta.need || []).filter((n) => !typeHas[n]);
  const badClaims = rows.filter((r) => !r.ok);
  const ok = !badClaims.length && !missingNeed.length;
  if (ok) {
    meta.finishedAt = fmt(new Date());
    saveMeta(dir, meta);
    build(dir);
  }
  return { ok, rows, missingNeed, badClaims, frames, meta, dir };
}

function cmdFinish({ flags }) {
  const dir = flags.run ? path.resolve(flags.run) : currentRun(rootDir(flags));
  const r = finishChain(dir);
  console.log(`验收点（${r.rows.filter((x) => x.ok).length}/${r.rows.length} 已覆盖）：`);
  for (const x of r.rows) console.log(`  ${x.ok ? "✓" : "✗"} ${x.id} ${x.text}${x.hit.length ? "  ← " + x.hit.join(" ") : "  ← 没有任何帧挂靠"}`);
  const meta = r.meta;
  console.log(`证据类型（要求 ${(meta.need || []).join(" + ") || "—"}）：image ${r.frames.some((f) => f.type !== "text") ? "✓" : "✗"}、text ${r.frames.some((f) => f.type === "text") ? "✓" : "✗"}；共 ${r.frames.length} 帧，其中异常 ${r.frames.filter((f) => f.abnormal).length} 帧${(meta.deletions || []).length ? `；删除记录 ${(meta.deletions || []).length} 条` : ""}`);
  if (!r.ok) {
    if (r.error) console.error(r.error);
    if (r.badClaims.length) console.error(`未通过：${r.badClaims.map((x) => x.id).join("、")} 没有关联帧`);
    if (r.missingNeed.length) console.error(`未通过：缺少要求的证据类型 ${r.missingNeed.join("、")}`);
    process.exit(1);
  }
  console.log(`校验通过，已封板（此后不能再追加/删帧）：${path.join(dir, "evidence.html")}`);
}

// 控制台 / hub 共用的链列表数据
function chainList(root) {
  return listRuns(root).map(({ dir, meta }) => {
    const frames = readFrames(dir);
    const claims = meta.claims || [];
    const types = [...new Set(frames.map((f) => f.type || "image"))];
    return {
      id: meta.id, title: meta.title, startedAt: meta.startedAt, finishedAt: meta.finishedAt || null,
      frames: frames.length, abnormal: frames.filter((f) => f.abnormal).length,
      claims: claims.map((c) => ({ id: c.id, text: c.text, covered: frames.some((f) => (f.claims || []).includes(c.id)) })),
      covered: claims.filter((c) => frames.some((f) => (f.claims || []).includes(c.id))).length,
      types, need: meta.need || [],
      missingNeed: (meta.need || []).filter((n) => !types.includes(n)),
      deletions: (meta.deletions || []).length,
    };
  });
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

// EvidenceChain 控制台：本地服务（只绑 127.0.0.1），批量查看产物、表单新建用例、默认选项设置
const CONSOLE_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>EvidenceChain 控制台</title>
<style>
  body{margin:0;padding:30px 40px 60px;background:#F1F3F6;color:#1F2329;font:14px/1.6 "Microsoft YaHei","Segoe UI",sans-serif}
  h1{font-size:20px;margin:0 0 2px} h2{font-size:16px;margin:26px 0 10px}
  .sub{color:#868C96;margin:0 0 20px}
  table{border-collapse:collapse;width:100%;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.08)}
  th,td{border:1px solid #E1E4E9;padding:8px 12px;text-align:left;vertical-align:top;font-size:13px}
  th{background:#F3F5F8;color:#555;white-space:nowrap}
  td a{color:#1F4FD8;font-weight:700;text-decoration:none}
  td a:hover{text-decoration:underline}
  .id{display:block;color:#98A0AB;font-size:12px;margin-top:2px}
  .n{font-variant-numeric:tabular-nums;text-align:center}
  .ok{color:#1D7A35;font-weight:700}.warn{color:#9A5B00}.bad{color:#B42318;font-weight:700}
  form{background:#fff;border:1px solid #E1E4E9;padding:16px 18px;box-shadow:0 1px 4px rgba(0,0,0,.06);max-width:760px}
  label{display:block;margin:10px 0 4px;color:#555;font-size:13px}
  input[type=text],textarea,input[type=number]{width:100%;box-sizing:border-box;border:1px solid #C6CBD3;border-radius:4px;padding:6px 9px;font:13px/1.5 inherit-font,"Microsoft YaHei",sans-serif}
  textarea{min-height:72px;resize:vertical}
  .row{display:flex;gap:18px;align-items:center;margin-top:10px;flex-wrap:wrap}
  button{padding:7px 18px;border:1px solid #2F6BFF;border-radius:4px;background:#2F6BFF;color:#fff;font-size:13px;cursor:pointer}
  button:hover{background:#255CCF}
  button.minor{background:#fff;color:#333;border-color:#C6CBD3}
  .msg{margin:10px 0 0;font-size:13px;min-height:18px}
  .msg.ok{color:#1D7A35}.msg.bad{color:#B42318}
  .cb{display:inline-flex;align-items:center;gap:5px;margin-right:14px;font-size:13px}
  .cb input{width:auto}
  .claims td{font-size:12px;color:#5B616B}
</style></head><body>
<h1>EvidenceChain 控制台</h1>
<p class="sub">仅本机可访问 · 数据目录见服务启动时的 --root · 画布文件在 .evidence/&lt;用例&gt;/evidence.html</p>

<h2>用例列表 <button class="minor" id="refresh" style="vertical-align:2px">刷新</button></h2>
<div id="list"></div>

<h2>新建用例（强制门槛与命令行完全一致：不填验收点会被拒绝）</h2>
<form id="f">
  <label>用例名 *</label><input type="text" id="f-title" placeholder="如：销售订单审核">
  <label>验收点 *（一行一条，自动编号 C1、C2…）</label>
  <textarea id="f-claims" placeholder="订单创建成功&#10;库存扣减正确"></textarea>
  <label>必需证据类型</label>
  <span class="cb"><input type="checkbox" id="f-image" value="image" checked>image（界面/实物截图）</span>
  <span class="cb"><input type="checkbox" id="f-text" value="text">text（命令/数据输出）</span>
  <div class="row"><label style="margin:0">用例 ID（可选）</label><input type="text" id="f-id" style="width:180px">
  <label style="margin:0">列数（可选）</label><input type="number" id="f-cols" style="width:90px" min="1"></div>
  <div class="row"><button type="submit">创建用例</button><span class="msg" id="f-msg"></span></div>
</form>

<h2>默认选项（对之后新建的用例生效，命令行 start 也使用）</h2>
<form id="cfg">
  <label>默认必需证据类型</label>
  <span class="cb"><input type="checkbox" id="c-image" value="image">image（界面/实物截图）</span>
  <span class="cb"><input type="checkbox" id="c-text" value="text">text（命令/数据输出）</span>
  <label>默认列数（0 = 自动）</label><input type="number" id="c-cols" style="width:90px" min="0">
  <div class="row"><button type="submit">保存设置</button><span class="msg" id="c-msg"></span></div>
</form>

<script>
var $ = function (id) { return document.getElementById(id); };
var esc = function (s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;"); };
async function j(post, url, body) {
  const r = await fetch(url, post ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : undefined);
  const d = await r.json();
  if (!r.ok) throw new Error(d.error || d.message || ("HTTP " + r.status));
  return d;
}
function status(r) {
  if (r.finishedAt) return '<span class="ok">已封板 ' + esc(r.finishedAt.slice(5)) + "</span>";
  if (r.missingNeed.length) return '<span class="bad">缺证据类型 ' + esc(r.missingNeed.join("+")) + "</span>";
  if (r.covered < r.claims.length) return '<span class="bad">验收点缺 ' + (r.claims.length - r.covered) + " 条</span>";
  return '<span class="warn">未封板</span>';
}
async function load() {
  const chains = await j(false, "/api/chains");
  const rows = chains.map(function (r) {
    const claims = r.claims.map(function (c) {
      return "<div class='claims'>" + (c.covered ? "✓ " : "<span class='bad'>✗ </span>") + esc(c.id) + " " + esc(c.text) + "</div>";
    }).join("");
    const fin = r.finishedAt ? "" : '<button class="minor" data-finish="' + esc(r.id) + '">封板（finish）</button>';
    return "<tr><td><a href='/" + esc(r.id) + "/evidence.html'>" + esc(r.title) + "</a><span class='id'>" + esc(r.id) + "</span>" + claims + "</td>" +
      "<td>" + esc(r.startedAt.slice(0, 16)) + "</td><td class='n'>" + r.frames + "</td>" +
      "<td class='n'>" + (r.abnormal ? "<span class='bad'>! " + r.abnormal + "</span>" : "0") + "</td>" +
      "<td class='n'>" + r.covered + "/" + r.claims.length + "</td><td>" + esc(r.types.join("+") || "—") + "</td>" +
      "<td>" + status(r) + "</td><td><a href='/" + esc(r.id) + "/evidence.html'>打开画布</a> " + fin + "</td></tr>";
  }).join("");
  $("list").innerHTML = chains.length
    ? "<table><thead><tr><th>用例（含验收点）</th><th>开始时间</th><th>帧数</th><th>异常</th><th>验收点</th><th>证据类型</th><th>状态</th><th>操作</th></tr></thead><tbody>" + rows + "</tbody></table>"
    : "<p class='sub'>还没有用例——用下面的表单创建第一条。</p>";
  document.querySelectorAll("button[data-finish]").forEach(function (b) {
    b.onclick = async function () {
      b.disabled = true;
      try { await j(true, "/api/finish", { id: b.getAttribute("data-finish") }); await load(); }
      catch (e) { alert("封板失败：" + e.message); b.disabled = false; }
    };
  });
}
async function loadConfig() {
  const cfg = await j(false, "/api/config");
  $("c-image").checked = cfg.need.indexOf("image") >= 0;
  $("c-text").checked = cfg.need.indexOf("text") >= 0;
  $("c-cols").value = cfg.cols || 0;
  $("f-image").checked = cfg.need.indexOf("image") >= 0;
  $("f-text").checked = cfg.need.indexOf("text") >= 0;
}
$("f").onsubmit = async function (e) {
  e.preventDefault();
  const m = $("f-msg");
  m.className = "msg";
  const claims = $("f-claims").value.split("\\n").map(function (x) { return x.trim(); }).filter(Boolean);
  const need = ["f-image", "f-text"].filter(function (id) { return $(id).checked; }).map(function (id) { return $(id).value; });
  try {
    const r = await j(true, "/api/start", { title: $("f-title").value.trim(), claims: claims, need: need, id: $("f-id").value.trim(), cols: Number($("f-cols").value) || 0 });
    m.className = "msg ok";
    m.textContent = "已创建 " + r.id + "（验收点 " + r.claims.map(function (c) { return c.id; }).join("、") + "）";
    $("f-title").value = ""; $("f-claims").value = ""; $("f-id").value = ""; $("f-cols").value = "";
    await load();
  } catch (err) { m.className = "msg bad"; m.textContent = "创建被拒：" + err.message; }
};
$("cfg").onsubmit = async function (e) {
  e.preventDefault();
  const m = $("c-msg");
  const need = ["c-image", "c-text"].filter(function (id) { return $(id).checked; }).map(function (id) { return $(id).value; });
  try {
    const cfg = await j(true, "/api/config", { need: need, cols: Number($("c-cols").value) || 0 });
    m.className = "msg ok";
    m.textContent = "已保存：默认需要 " + cfg.need.join(" + ") + "，列数 " + (cfg.cols || "自动");
  } catch (err) { m.className = "msg bad"; m.textContent = err.message; }
};
$("refresh").onclick = load;
load();
loadConfig();
</script></body></html>`;

async function cmdServe({ flags }) {
  const root = rootDir(flags);
  const port = Number(flags.port || process.env.EVIDENCE_PORT || 7777);
  const http = await import("node:http");
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const json = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" }); res.end(JSON.stringify(obj)); };
    const readBody = () => new Promise((ok, no) => {
      let b = "";
      req.on("data", (d) => (b += d));
      req.on("end", () => { try { ok(b ? JSON.parse(b) : {}); } catch { no(new Error("请求体不是合法 JSON")); } });
    });
    try {
      if (req.method === "GET" && url.pathname === "/") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        return res.end(CONSOLE_HTML);
      }
      if (req.method === "GET" && url.pathname === "/api/chains") return json(200, chainList(root));
      if (req.method === "GET" && url.pathname === "/api/config") return json(200, readConfig(root));
      if (req.method === "POST" && url.pathname === "/api/config") {
        const b = await readBody();
        return json(200, saveConfig(root, b));
      }
      if (req.method === "POST" && url.pathname === "/api/start") {
        const b = await readBody();
        if (!b.title || !String(b.title).trim()) return json(400, { error: "缺少用例名" });
        cmdStart({ pos: [String(b.title).trim()], flags: { root, claim: Array.isArray(b.claims) ? b.claims : [], need: Array.isArray(b.need) ? b.need.join(",") : undefined, id: b.id || undefined, cols: b.cols || undefined } });
        const meta = readMeta(path.join(evidenceDir(root), b.id || stamp(new Date())));
        return json(200, { ok: true, id: meta.id, claims: meta.claims, need: meta.need });
      }
      if (req.method === "POST" && url.pathname === "/api/finish") {
        const b = await readBody();
        if (!b.id || !/^[\w-]+$/.test(b.id)) return json(400, { error: "缺少用例 id" });
        if (!fs.existsSync(path.join(evidenceDir(root), b.id, "meta.json"))) return json(404, { error: "没有这个用例" });
        const r = finishChain(path.join(evidenceDir(root), b.id));
        return json(r.ok ? 200 : 409, r.ok ? { ok: true, finishedAt: r.meta.finishedAt } : { ok: false, error: r.error, missingNeed: r.missingNeed, badClaims: r.badClaims.map((x) => x.id) });
      }
      const m = url.pathname.match(/^\/([\w-]+)\/([\/\w.-]+)$/);          // 静态产物：/:id/evidence.html 等
      if (req.method === "GET" && m) {
        const file = path.join(evidenceDir(root), m[1], m[2]);
        if (fs.existsSync(file) && fs.statSync(file).isFile()) {
          const ext = path.extname(file).toLowerCase();
          const mime = { ".html": "text/html", ".png": "image/png", ".jpg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".txt": "text/plain", ".json": "application/json" }[ext] || "application/octet-stream";
          res.writeHead(200, { "Content-Type": mime + "; charset=utf-8" });
          return res.end(fs.readFileSync(file));
        }
        return json(404, { error: "没有这个文件" });
      }
      json(404, { error: "没有这个接口" });
    } catch (e) {
      try { json(400, { error: String(e.message || e) }); } catch { /* 响应头已发出 */ }
    }
  });
  server.listen(port, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${port}/`;
    console.log(`EvidenceChain 控制台：${url}`);
    console.log(`数据目录：${root}（仅本机可访问；Ctrl+C 停止）`);
    if (!flags.noOpen) openHtml(url);
  });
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
  const status = (r) =>
    r.finishedAt ? `<span class="ok">已封板 ${esc(r.finishedAt.slice(5))}</span>`
    : r.missingNeed.length ? `<span class="bad">缺证据类型</span>`
    : r.covered < r.claims.length ? `<span class="bad">验收点缺 ${r.claims.length - r.covered} 条</span>`
    : '<span class="warn">未封板</span>';
  const all = chainList(root);
  const rows = all.map((r) => `    <tr>
      <td><a href="${r.id}/evidence.html">${esc(r.title)}</a><span class="id">${esc(r.id)}</span></td>
      <td>${esc(r.startedAt.slice(0, 16))}</td><td class="n">${r.frames}</td>
      <td class="n">${r.abnormal ? `<span class="bad">! ${r.abnormal}</span>` : "0"}</td>
      <td class="n">${r.covered}/${r.claims.length}</td><td>${esc(r.types.join("+")) || "—"}</td><td>${status(r)}</td>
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

/* ---------- 分命令帮助：<命令> -h / --help ---------- */

const HELP = {
  start: `start —— 开始一条证据链（用例）

用法：node evidence.mjs start <用例名> -c "<验收点>" [-c "<验收点2>" …] [--need image,text] [--id <目录名>] [--cols <列数>] [--root <根目录>]

参数：
  <用例名>          必填。这条链验证什么，显示在画布标题。
  -c "<验收点>"     必填，可重复。开始前把要验证的几件事一条条登记（自动编号 C1、C2…）。
                    之后每一帧都要用 -c 挂靠到其中一条；finish 时逐条校验有没有证据。
  --need image,text 这条链要求的证据类型，逗号分隔。默认 image（界面/实物截图必须有）；
                    text = 命令/数据输出，可选。无界面的产品用 --need text。
  --id <目录名>     用例目录名，默认按时间自动生成（如 20261222-150405）。
  --cols <列数>     画布列数，默认按窗口比例自动；也受控制台「默认选项」影响。
  --root <根目录>   数据放哪，默认当前目录（也可用环境变量 EVIDENCE_ROOT）。

示例：
  node evidence.mjs start "销售订单审核" -c "订单创建成功" -c "库存扣减正确"
  node evidence.mjs start "接口冒烟" -c "返回 200" --need text --id api-smoke

注意：验收点清单开始后不能改；漏登记的验收点不会出现在 finish 校验里，开始前想全。`,

  add: `add —— 追加一帧图像证据（截图 / 照片 / 图片文件）

用法：node evidence.mjs add <图片路径|-> -c <编号>[,编号…] -m "<动作 → 结果>" [--at "YYYY-MM-DD HH:mm:ss"] [--mark x,y,w,h[=说明]] … [--run <用例目录>]

参数：
  <图片路径>         必填。截图文件（png / jpg / gif / webp / svg）；写 - 表示从 stdin 读图片字节。
  -c <编号>          必填。挂靠到 start 登记的哪条验收点（如 -c C1；一帧可同时挂多条：-c C1,C3）。
  -m "动作 → 结果"   必填。「→」前是动作（画在箭头上），后是结果（只写这张图里看得见的）；
                     以「!」开头 = 异常帧（标红）。菜单路径用「›」分隔，不要用「→」。
  --at "时间"        采集时间（YYYY-MM-DD HH:mm:ss），默认取文件的修改时间。
  --mark x,y,w,h[=说明]  图上画标注框（橙色，坐标为截图像素、左上角原点），可重复写多个。
  --run <用例目录>   指定用例；默认落到最新的链。

示例：
  node evidence.mjs add D:/shots/03.png -c C1 -m "点击【保存】 → 提示保存成功"
  node evidence.mjs add - -c C2 -m "!断言失败 → 提示「库存不足」" < shot.png`,

  shot: `shot —— 现场截屏并追加一帧（截浏览器调试端口里的当前页）

用法：node evidence.mjs shot -c <编号> -m "<动作 → 结果>" [--cdp <端口>] [--target <关键字>] [--full] [--mark …] [--wait 毫秒] [--run <用例目录>]

参数：
  -c <编号>          必填。挂靠哪条验收点。
  -m "动作 → 结果"   必填。同 add。
  --cdp <端口>       浏览器调试端口，默认 9222（也可环境变量 EVIDENCE_CDP）。
                     浏览器要先带 --remote-debugging-port=<端口> 启动。
  --target <关键字>  按 URL 或标题选截哪个页面；指定了就必须命中，否则报错（不会悄悄截错页）。
  --full             截整页（不只是当前视口）。
  --mark …           同 add。
  --wait 毫秒        截屏前先等待（等动画 / 弹窗出现）。

示例：
  node evidence.mjs shot -c C1 -m "点击【审核】 → 状态变已审核" --target "销售订单"`,

  run: `run —— 执行一条命令，把输出记成一帧（编译 / 部署 / 查库 / 调接口这类没有界面的步骤）

用法：node evidence.mjs run -c <编号> [-m "<动作 → 结果>"] [--timeout 毫秒] -- <命令>

参数：
  -c <编号>          必填。挂靠哪条验收点。
  -m "动作 → 结果"   可选。缺省时动作取「执行 <命令>」、结果取「退出码 N，用时 X」。
  --timeout 毫秒     命令超时强制结束。
  -- 之后             整段都是要执行的命令（经系统 shell），不再按 evidence 的参数解析。

行为：
  - 退出码非 0 自动标为异常帧；输出头 10 行 + 尾 18 行画在画布上，完整内容存 NNN.txt；
  - Windows 下经 cmd.exe 执行，要 bash 语法就写 -- bash -c "…"。

示例：
  node evidence.mjs run -c C2 -- sqlcmd -S . -d MyDb -Q "select status from so_main"
  node evidence.mjs run -c C1 -m "编译 → 0 警告" -- dotnet build -nologo -v:q`,

  edit: `edit —— 修改某帧的说明 / 时间 / 标注

用法：node evidence.mjs edit <序号> [-m "<动作 → 结果>"] [--at "时间"] [--mark x,y,w,h[=说明]] [--clear-marks] [--run <用例目录>]

参数：
  <序号>       必填。要改第几帧（1 开始；node evidence.mjs list 可对照）。
  -m "…"       新的说明（规则同 add）。
  --mark …     覆盖原有标注；--clear-marks 清掉全部标注。
  注意：封板（finish）之后不能改异常标记、不能改标注——改说明笔误仍允许。`,

  rm: `rm —— 删除一帧（限制很严）

用法：node evidence.mjs rm <序号> --reason "<原因>" [--run <用例目录>]

参数与限制：
  <序号>            必填。
  --reason "<原因>" 必填。为什么删（如"误采集"），删除记录会留在链里可查。
  异常帧（! 开头）禁止删除——规范要求失败和异常必须保留。
  删完后后面的帧自动前移重排，图片文件名同步改名。`,

  finish: `finish —— 完整性校验 + 封板（交付前的最后一道门槛）

用法：node evidence.mjs finish [--run <用例目录>]

校验两条，任一不满足就列出缺口并退出码 1（不生成最终交付物）：
  1. 每条验收点至少有一帧挂靠（缺哪条会点名）；
  2. --need 声明的证据类型齐备（缺 image / 缺 text 会点名）。

通过则封板：此后 add / shot / rm 全部拒绝，edit 不能改异常标记和标注——防"验完再补图"。
封板后的画布顶部显示绿条：验收点 → 帧号对照（可点击跳转）。`,

  hub: `hub —— 生成全部用例的总览页（静态单文件，批量查看）

用法：node evidence.mjs hub [--open] [--root <根目录>]

生成 <根>/.evidence/index.html：每条链一行（帧数、异常、验收点覆盖、证据类型、封板状态），
点标题打开该链的画布。--open 生成后直接用浏览器打开。要带操作按钮的实时版本用 serve。`,

  serve: `serve —— 控制台（本地网页：批量查看产物、表单新建用例、设置默认选项）

用法：node evidence.mjs serve [--port 7777] [--no-open] [--root <根目录>]

参数：
  --port <端口>  默认 7777（也可环境变量 EVIDENCE_PORT）。
  --no-open      不自动打开浏览器。
  只绑 127.0.0.1，仅本机可访问；Ctrl+C 停止。

页面功能：
  - 用例列表：帧数、异常、验收点覆盖、封板状态，点「打开画布」直接看，未封板可点「封板」；
  - 新建用例表单：填用例名 + 验收点（一行一条）——与命令行同一套代码路径，强制门槛原样生效；
  - 默认选项：必需证据类型、列数，存进 .evidence/config.json，命令行 start 也使用。`,

  build: `build —— 按当前查看器模板重新生成某条链的 evidence.html

用法：node evidence.mjs build [--run <用例目录>]

什么时候用：改过 viewer.html（模板）之后，给已有链重新生成，不必重新 add。`,

  open: `open —— 用浏览器打开某条链的 evidence.html

用法：node evidence.mjs open [--run <用例目录>]

优先找 Chrome / Edge 打开（旧内核渲染不了画布）；找不到时用系统默认方式打开。`,

  list: `list —— 列出全部用例

用法：node evidence.mjs list [--root <根目录>]

每条一行：目录名、帧数、异常数、验收点覆盖（已覆盖/总数）、是否封板、用例名。`,
};

function main() {
  if (process.argv[2] === "-h" || process.argv[2] === "--help") return console.log(USAGE_TEXT);   // 裸 -h：总用法
  const [cmd, ...rest] = process.argv.slice(2);
  const commands = { start: cmdStart, add: cmdAdd, shot: cmdShot, edit: cmdEdit, rm: cmdRm, finish: cmdFinish, build: cmdBuild, open: cmdOpen, hub: cmdHub, serve: cmdServe, list: cmdList };
  if (rest.includes("-h") || rest.includes("--help")) {   // 分命令帮助：<命令> -h 只讲这一个命令（run 不在 commands 表里，单独看 HELP）
    if (HELP[cmd]) return console.log(HELP[cmd]);
    if (!cmd) return console.log(USAGE_TEXT);
  }
  if (cmd === "run") {                                // 「--」之后整段都是要执行的命令，不再当工具的参数解析
    const i = rest.indexOf("--");
    if (i < 0 || i === rest.length - 1) usage('run 用法：node evidence.mjs run [-m "<动作 → 结果>"] [--timeout 毫秒] -- <命令>');
    return cmdRun(parseArgs(rest.slice(0, i)), rest.slice(i + 1).join(" ")).catch((e) => { console.error(String(e.message || e)); process.exit(1); });
  }
  if (!commands[cmd] || rest.includes("-h") || rest.includes("--help")) usage(cmd && commands[cmd] ? "" : cmd ? `未知命令：${cmd}` : "");
  try {
    const r = commands[cmd](parseArgs(rest));
    if (r && typeof r.catch === "function") r.catch((e) => { console.error(String(e.message || e)); process.exit(1); });
    return r;
  } catch (e) {
    console.error(String(e.message || e));
    process.exit(1);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) main();

export { cdpConnect, findBrowser, parseNote, parseArgs };
