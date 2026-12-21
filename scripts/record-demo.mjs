// Record a REAL demo video of the app running end-to-end (no slides):
// instant-play round, then the on-chain flow (demo wallet -> initialize ->
// delegate to ER -> LONG/CLOSE/SHORT on the ER -> finish & commit), with the
// transaction proof log visible on screen. Uses headless Chromium via CDP
// screencast + ffmpeg. Devnet only, throwaway funded demo keypair.
// Usage: node scripts/record-demo.mjs [demoUrl]
//   demoUrl defaults to a local static server over app/dist.
import fs from "node:fs";
import http from "node:http";
import { spawn } from "node:child_process";
import WebSocket from "ws";
import {
  Connection, Keypair, LAMPORTS_PER_SOL, SystemProgram, Transaction,
} from "@solana/web3.js";

const CHROME = `${process.env.HOME}/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome`;
const OUT_DIR = "proofs/demo-video";
fs.mkdirSync(OUT_DIR, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- static server for app/dist (unless a URL is passed) -------------------
let demoUrl = process.argv[2];
let server = null;
if (!demoUrl) {
  const root = "app/dist";
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  server = http.createServer((req, res) => {
    let path = req.url.split("?")[0];
    if (path === "/") path = "/index.html";
    const file = root + path;
    if (fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.writeHead(200, { "Content-Type": types[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream" });
      res.end(fs.readFileSync(file));
    } else { res.writeHead(404); res.end("not found"); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  demoUrl = `http://127.0.0.1:${server.address().port}/`;
}
console.log("demo URL:", demoUrl);


// Local RPC relay: headless Chromium cannot use this VM's authenticated
// egress proxy, so the page's MagicBlock RPC calls are rewritten to a
// localhost relay that forwards them. (Recording only — the deployed demo
// talks to the endpoints directly.)
const RELAY_TARGETS = {
  "/relay/devnet": "https://rpc.magicblock.app/devnet",
  "/relay/er": "https://devnet-us.magicblock.app",
  "/relay/router": "https://devnet-router.magicblock.app/",
  "/relay/fallback": "https://api.devnet.solana.com",
};
const relay = http.createServer((req, res) => { console.log("relay:", req.method, req.url);
  const target = RELAY_TARGETS[req.url.split("?")[0]];
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", req.headers["access-control-request-headers"] || "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
  if (!target) { res.writeHead(404); return res.end(); }
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", async () => {
    try {
      const upstream = await fetch(target, {
        method: "POST", headers: { "Content-Type": "application/json" }, body,
      });
      const text = await upstream.text();
      res.writeHead(upstream.status, { "Content-Type": "application/json" });
      res.end(text);
    } catch (e) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: String(e) }));
    }
  });
});
await new Promise((r) => relay.listen(0, "127.0.0.1", r));
const relayBase = `http://127.0.0.1:${relay.address().port}`;
console.log("RPC relay:", relayBase);

// --- funded throwaway demo keypair (seeded into localStorage) --------------
const conn = new Connection("https://rpc.magicblock.app/devnet", "confirmed");
const deployer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))));
const player = Keypair.generate();
{
  const tx = new Transaction().add(SystemProgram.transfer({
    fromPubkey: deployer.publicKey, toPubkey: player.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL,
  }));
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash; tx.feePayer = deployer.publicKey; tx.sign(deployer);
  const sig = await conn.sendRawTransaction(tx.serialize());
  console.log("funded demo player", player.publicKey.toBase58(), sig);
  for (let i = 0; i < 60; i++) {
    const v = (await conn.getSignatureStatus(sig)).value;
    if (v?.confirmationStatus === "confirmed" || v?.confirmationStatus === "finalized") break;
    await sleep(2000);
  }
}

// --- launch chromium + CDP --------------------------------------------------
const chrome = spawn(CHROME, [
  "--headless=new", "--no-sandbox", "--disable-gpu", "--hide-scrollbars", "--no-proxy-server",
  "--remote-debugging-port=0", "--window-size=1280,860",
  `--user-data-dir=/tmp/cb/chrome-profile-${Date.now()}`,
  "about:blank",
], { stdio: ["ignore", "pipe", "pipe"] });
let wsUrl = null;
await new Promise((resolve, reject) => {
  chrome.stderr.on("data", (d) => {
    const m = String(d).match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) { wsUrl = m[1]; resolve(); }
  });
  chrome.on("exit", () => reject(new Error("chrome exited")));
  setTimeout(() => reject(new Error("chrome start timeout")), 30000);
});
const ws = new WebSocket(wsUrl);
await new Promise((r) => ws.on("open", r));
let msgId = 0;
const pending = new Map();
const frames = []; // {t, data}
let recording = false;
let pageSessionId = null;
ws.on("message", (raw) => {
  const msg = JSON.parse(raw);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  if (msg.method === "Runtime.consoleAPICalled") {
    console.log("page console:", msg.params.type, msg.params.args?.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300));
  }
  if (msg.method === "Runtime.exceptionThrown") {
    console.log("page exception:", JSON.stringify(msg.params.exceptionDetails).slice(0, 300));
  }
  if (msg.method === "Page.screencastFrame") {
    if (recording) frames.push({ t: Date.now(), data: msg.params.data });
    send("Page.screencastFrameAck", { sessionId: msg.params.sessionId }, pageSessionId);
  }
});
function send(method, params = {}, sessionId) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
  return new Promise((r) => pending.set(id, r));
}
// Attach to the page target.
const targets = await send("Target.getTargets");
const pageTarget = targets.result.targetInfos.find((t) => t.type === "page");
const { result: { sessionId } } = await send("Target.attachToTarget", { targetId: pageTarget.targetId, flatten: true });
pageSessionId = sessionId;
const page = (method, params) => send(method, params, sessionId);
await page("Page.enable");
await page("Runtime.enable");
await page("Emulation.setDeviceMetricsOverride", { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });

async function evaluate(expression) {
  const res = await page("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (res.result?.exceptionDetails) throw new Error(JSON.stringify(res.result.exceptionDetails).slice(0, 400));
  return res.result?.result?.value;
}
const click = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
const scrollTo = (id) => evaluate(`document.getElementById(${JSON.stringify(id)}).scrollIntoView({behavior:'smooth',block:'start'})`);
async function waitFor(expr, label, timeoutMs = 180000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await evaluate(expr)) { console.log("✔", label); return; }
    await sleep(1000);
  }
  const dump = await evaluate(`document.getElementById('round-status')?.textContent + ' | ' + document.getElementById('wallet-line')?.textContent`).catch(() => "?");
  throw new Error(`timeout waiting for ${label} — page says: ${dump}`);
}
const enabled = (id) => `!document.getElementById(${JSON.stringify(id)}).disabled`;
const statusHas = (id, text) => `document.getElementById(${JSON.stringify(id)}).textContent.includes(${JSON.stringify(text)})`;

// Seed demo keypair before app code runs.
await page("Page.addScriptToEvaluateOnNewDocument", {
  source: `localStorage.setItem("candleblitz-demo-secret", ${JSON.stringify(JSON.stringify(Array.from(player.secretKey)))});
    const __origFetch = window.fetch.bind(window);
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      const map = {
        "https://rpc.magicblock.app/devnet": "${relayBase}/relay/devnet",
        "https://devnet-us.magicblock.app": "${relayBase}/relay/er",
        "https://devnet-router.magicblock.app/": "${relayBase}/relay/router",
        "https://api.devnet.solana.com": "${relayBase}/relay/fallback",
      };
      for (const [from, to] of Object.entries(map)) {
        if (url.startsWith(from)) {
          const target = to + url.slice(from.length);
          if (typeof input !== "string" && !init) return __origFetch(new Request(target, input));
          return __origFetch(target, init);
        }
      }
      return __origFetch(input, init);
    };`,
});
await page("Page.startScreencast", { format: "jpeg", quality: 72, maxWidth: 1280, maxHeight: 860, everyNthFrame: 1 });
recording = true;
const t0 = Date.now();
await page("Page.navigate", { url: demoUrl });
await waitFor(`!!document.getElementById('i-start')`, "app loaded", 60000);
await sleep(2500);

// 1) Instant play: start, LONG, ride, CLOSE, SHORT, ride.
await click("i-start");
await sleep(3000);
await click("i-long");
await sleep(6000);
await click("i-close");
await sleep(2000);
await click("i-short");
await sleep(6000);
await click("i-close");
await sleep(2500);

// 2) On-chain: demo wallet, initialize, delegate, start, trade, finish.
await scrollTo("wallet-card");
await sleep(1500);
await click("btn-demo-wallet");
await waitFor(enabled("btn-init"), "demo wallet ready");
await sleep(1000);
await click("btn-init");
await waitFor(enabled("btn-delegate"), "initialized on devnet");
await click("btn-delegate");
await waitFor(enabled("btn-start"), "delegated to ER");
await scrollTo("chart");
await click("btn-start");
await waitFor(enabled("btn-long"), "round live on ER");
await sleep(3000);
await click("btn-long");
await sleep(7000);
await click("btn-close");
await sleep(3000);
await click("btn-short");
await sleep(7000);
await click("btn-finish");
await waitFor(statusHas("round-status", "Round over"), "PnL committed to Solana");
await scrollTo("tx-log");
await sleep(4000);
const proofText = await evaluate(`document.getElementById('tx-log').innerText`);
console.log("--- proof log on screen ---\n", proofText);
recording = false;
await page("Page.stopScreencast");
const shot = await page("Page.captureScreenshot", { format: "png" });
fs.writeFileSync("proofs/screenshot.png", Buffer.from(shot.result.data, "base64"));
console.log("screenshot: proofs/screenshot.png");
ws.close();
chrome.kill();
if (server) server.close(); relay.close();

// --- frames -> mp4 (real timestamps, capped frame duration) ----------------
console.log(`frames: ${frames.length}, duration: ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const frameDir = `${OUT_DIR}/frames`;
fs.mkdirSync(frameDir, { recursive: true });
let list = "";
frames.forEach((f, i) => {
  const name = `f${String(i).padStart(5, "0")}.jpg`;
  fs.writeFileSync(`${frameDir}/${name}`, Buffer.from(f.data, "base64"));
  const next = frames[i + 1];
  const dur = next ? Math.min(2, Math.max(0.04, (next.t - f.t) / 1000)) : 1;
  list += `file 'frames/${name}'\nduration ${dur.toFixed(3)}\n`;
});
list += `file 'frames/f${String(frames.length - 1).padStart(5, "0")}.jpg'\n`;
fs.writeFileSync(`${OUT_DIR}/list.txt`, list);
await new Promise((resolve, reject) => {
  const ff = spawn("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", `${OUT_DIR}/list.txt`,
    "-vf", "scale=1280:-2,fps=30,format=yuv420p", "-c:v", "libx264", "-preset", "medium",
    "-crf", "23", "-movflags", "+faststart", `${OUT_DIR}/candle-blitz-demo.mp4`],
    { stdio: "inherit" });
  ff.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
});
console.log("video:", `${OUT_DIR}/candle-blitz-demo.mp4`);
