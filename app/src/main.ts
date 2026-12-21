import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { Buffer } from "buffer";
(window as any).Buffer = Buffer;
import { AnchorProvider, Idl, Program } from "@coral-xyz/anchor";
import idl from "./idl/candle_blitz.json";

// Endpoints (all devnet — paper credits only, no real money anywhere)
const BASE_RPC = "https://rpc.magicblock.app/devnet";
const BASE_RPC_FALLBACK = "https://api.devnet.solana.com";
const ER_DEFAULT = "https://devnet-us.magicblock.app";
const ROUTER_RPC = "https://devnet-router.magicblock.app/";
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const DEVNET_US_VALIDATOR = new PublicKey("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd");
const NOOP_PROGRAM = new PublicKey("noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV");
const ROUND_SECONDS = 60;
const NOTIONAL = 5000;
const PROGRAM_ID = new PublicKey((idl as Idl).address);

const $ = (id: string) => document.getElementById(id)!;
const el = {
  walletLine: $("wallet-line"), walletAddr: $("wallet-addr"), walletBalance: $("wallet-balance"),
  price: $("price"), balance: $("balance"), position: $("position"), timeLeft: $("time-left"),
  upnl: $("upnl"), trades: $("trades"), tick: $("tick"), best: $("best"),
  timeBar: $("time-bar"), roundStatus: $("round-status"),
  kvProgram: $("kv-program"), kvPda: $("kv-pda"), kvDelegated: $("kv-delegated"), kvEr: $("kv-er"),
  txLog: $("tx-log"), chart: $("chart") as HTMLCanvasElement,
  btnDemo: $("btn-demo-wallet") as HTMLButtonElement,
  btnPhantom: $("btn-phantom") as HTMLButtonElement,
  btnInit: $("btn-init") as HTMLButtonElement,
  btnDelegate: $("btn-delegate") as HTMLButtonElement,
  btnStart: $("btn-start") as HTMLButtonElement,
  btnFinish: $("btn-finish") as HTMLButtonElement,
  btnLong: $("btn-long") as HTMLButtonElement,
  btnShort: $("btn-short") as HTMLButtonElement,
  btnClose: $("btn-close") as HTMLButtonElement,
};

function logTx(label: string, sig: string, layer: "base" | "er", erEndpoint?: string) {
  const url = layer === "base"
    ? `https://explorer.solana.com/tx/${sig}?cluster=devnet`
    : `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=${encodeURIComponent(erEndpoint ?? ER_DEFAULT)}`;
  const li = document.createElement("li");
  li.innerHTML = `<b>${label}</b> <span class="dim">[${layer === "base" ? "Solana devnet" : "Ephemeral Rollup"}]</span><br/><a class="mono" href="${url}" target="_blank" rel="noopener">${sig.slice(0, 24)}…${sig.slice(-8)}</a> ↗`;
  const placeholder = el.txLog.querySelector(".dim");
  if (placeholder && el.txLog.children.length === 1) el.txLog.innerHTML = "";
  el.txLog.prepend(li);
  return url;
}
const setStatus = (m: string) => { el.roundStatus.textContent = m; };
const fmt = (n: number) => n.toLocaleString("en-US");
const fmtSigned = (n: number) => (n > 0 ? "+" : "") + fmt(Math.round(n));

const baseConn = new Connection(BASE_RPC, "confirmed");
const baseConnFallback = new Connection(BASE_RPC_FALLBACK, "confirmed");
let erConn = new Connection(ER_DEFAULT, "confirmed");
let erEndpoint = ER_DEFAULT;

let signer: Keypair | null = null;
let phantom: any = null;
let playerPubkey: PublicKey | null = null;
let program: Program | null = null;
let gamePda: PublicKey | null = null;
let delegated = false;
let roundActive = false;
let roundEndsAt = 0;
let priceHistory: number[] = [15000];
let lastTickSeen = -1;
let tickTimer: number | undefined;
let pollTimer: number | undefined;
let countdownTimer: number | undefined;
let tradeBusy = false;

function gamePdaFor(player: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("candle-blitz"), player.toBuffer()], PROGRAM_ID)[0];
}

function makeProvider(conn: Connection): AnchorProvider {
  const wallet = {
    publicKey: playerPubkey!,
    signTransaction: async (tx: Transaction) => {
      if (signer) { tx.partialSign(signer); return tx; }
      return phantom.signTransaction(tx);
    },
    signAllTransactions: async (txs: Transaction[]) => {
      const out: Transaction[] = [];
      for (const tx of txs) out.push(await wallet.signTransaction(tx));
      return out;
    },
  };
  return new AnchorProvider(conn, wallet as any, { commitment: "confirmed" });
}
function refreshProgram() { program = new Program(idl as Idl, makeProvider(baseConn)); }

async function refreshBalance() {
  if (!playerPubkey) return;
  try {
    const lamports = await baseConn.getBalance(playerPubkey);
    el.walletBalance.textContent = `Balance: ${(lamports / LAMPORTS_PER_SOL).toFixed(4)} SOL (devnet)`;
  } catch { el.walletBalance.textContent = "Balance: ? (RPC hiccup — retry in a moment)"; }
}

function loadOrCreateDemoKeypair(): Keypair {
  const stored = localStorage.getItem("candleblitz-demo-secret");
  if (stored) {
    try { return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(stored))); } catch { /* fresh */ }
  }
  const kp = Keypair.generate();
  localStorage.setItem("candleblitz-demo-secret", JSON.stringify(Array.from(kp.secretKey)));
  return kp;
}

async function usePlayer(pubkey: PublicKey) {
  playerPubkey = pubkey;
  gamePda = gamePdaFor(pubkey);
  refreshProgram();
  el.walletAddr.textContent = `Player: ${pubkey.toBase58()}`;
  el.kvProgram.textContent = PROGRAM_ID.toBase58();
  el.kvPda.textContent = gamePda.toBase58();
  el.btnInit.disabled = false;
  await refreshBalance();
  await refreshGameState();
}

el.btnDemo.addEventListener("click", async () => {
  el.btnDemo.disabled = true;
  try {
    signer = loadOrCreateDemoKeypair(); phantom = null;
    await usePlayer(signer.publicKey);
    el.walletLine.textContent = "Demo wallet ready (throwaway keypair stored only in this browser). Funding from the devnet faucet…";
    let funded = false;
    for (const conn of [baseConn, baseConnFallback]) {
      try {
        const sig = await conn.requestAirdrop(signer.publicKey, LAMPORTS_PER_SOL);
        await conn.confirmTransaction(sig, "confirmed");
        funded = true; break;
      } catch (e) { console.warn("airdrop failed on", conn.rpcEndpoint, e); }
    }
    if (funded) {
      el.walletLine.textContent = "Demo wallet funded with 1 devnet SOL (free faucet).";
      await refreshBalance();
    } else {
      el.walletLine.textContent = "Demo wallet created, but the faucet is rate-limiting right now — wait a minute and press the button again (the same keypair is reused).";
    }
  } catch (e: any) {
    el.walletLine.textContent = `Demo wallet failed: ${e?.message ?? e}`;
  } finally { el.btnDemo.disabled = false; }
});

el.btnPhantom.addEventListener("click", async () => {
  const sol = (window as any).solana;
  if (!sol || !sol.isPhantom) {
    el.walletLine.textContent = "No Phantom/Solflare wallet found in this browser. Use the demo wallet instead (one click, no install).";
    return;
  }
  try {
    const resp = await sol.connect();
    phantom = sol; signer = null;
    await usePlayer(new PublicKey(resp.publicKey.toString()));
    el.walletLine.textContent = "Wallet connected. Devnet SOL is needed for the base-layer steps. Note: market ticks need a signature every ~0.6s — the demo wallet is the smooth path.";
  } catch (e: any) { el.walletLine.textContent = `Wallet connect failed: ${e?.message ?? e}`; }
});

// Transactions -------------------------------------------------------------
async function confirmPoll(conn: Connection, sig: string, label: string): Promise<void> {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const st = await conn.getSignatureStatus(sig);
    const v = st.value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      if (v.err) throw new Error(`${label} failed on chain: ${JSON.stringify(v.err)}`);
      return;
    }
    if (v && v.err) throw new Error(`${label} failed on chain: ${JSON.stringify(v.err)}`);
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`${label} not confirmed within 90s (sig ${sig})`);
}

async function sendBase(tx: Transaction, label: string): Promise<string> {
  const { value: { blockhash } } = await baseConn.getLatestBlockhashAndContext();
  tx.recentBlockhash = blockhash; tx.feePayer = playerPubkey!;
  const signed = await makeProvider(baseConn).wallet.signTransaction(tx);
  const sig = await baseConn.sendRawTransaction(signed.serialize(), { skipPreflight: false });
  await confirmPoll(baseConn, sig, label);
  logTx(label, sig, "base");
  return sig;
}

async function sendEr(tx: Transaction, label: string, log = true): Promise<string> {
  const { value: { blockhash } } = await erConn.getLatestBlockhashAndContext();
  tx.recentBlockhash = blockhash; tx.feePayer = playerPubkey!;
  const signed = await makeProvider(erConn).wallet.signTransaction(tx);
  const sig = await erConn.sendRawTransaction(signed.serialize(), { skipPreflight: true });
  await confirmPoll(erConn, sig, label);
  if (log) logTx(label, sig, "er", erEndpoint);
  return sig;
}

/** Fire-and-forget ER tick: no confirmation wait, state poll shows the move. */
async function sendTick() {
  if (!roundActive || !program || !gamePda || !playerPubkey) return;
  try {
    const tx = (await program.methods.tick()
      .accounts({ game: gamePda, player: playerPubkey }).transaction()) as Transaction;
    tx.add(uniqueNoop());
    const { value: { blockhash } } = await erConn.getLatestBlockhashAndContext();
    tx.recentBlockhash = blockhash; tx.feePayer = playerPubkey;
    const signed = await makeProvider(erConn).wallet.signTransaction(tx);
    await erConn.sendRawTransaction(signed.serialize(), { skipPreflight: true });
  } catch (e) { console.warn("tick failed", e); }
}

function uniqueNoop(): TransactionInstruction {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  return new TransactionInstruction({ programId: NOOP_PROGRAM, keys: [], data: Buffer.from(bytes) });
}

// State + chart ------------------------------------------------------------
function drawChart() {
  const ctx = el.chart.getContext("2d")!;
  const w = el.chart.width, h = el.chart.height;
  ctx.clearRect(0, 0, w, h);
  const data = priceHistory.slice(-120);
  if (data.length < 2) return;
  const min = Math.min(...data), max = Math.max(...data);
  const span = Math.max(1, max - min);
  const up = data[data.length - 1] >= data[0];
  ctx.strokeStyle = up ? "#3ddc84" : "#ff5c8a";
  ctx.lineWidth = 2.5; ctx.beginPath();
  data.forEach((p, i) => {
    const x = (i / (data.length - 1)) * (w - 16) + 8;
    const y = h - 12 - ((p - min) / span) * (h - 24);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = "#9a9ab0"; ctx.font = "12px monospace";
  ctx.fillText(`$${(max / 100).toFixed(2)}`, 8, 14);
  ctx.fillText(`$${(min / 100).toFixed(2)}`, 8, h - 4);
}

function decodeGame(data: Buffer): any {
  if (data.length < 107) return null;
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const i64 = (o: number) => Number(dv.getBigInt64(o, true));
  const u64 = (o: number) => Number(dv.getBigUint64(o, true));
  return {
    balance: i64(40), bestPnl: i64(48), trades: u64(56), wins: u64(64),
    position: dv.getInt8(72), entryPrice: u64(73), price: u64(81),
    tick: u64(89), roundStart: i64(97), roundActive: data[105] !== 0,
  };
}

async function refreshGameState() {
  if (!program || !gamePda || !playerPubkey) return;
  const conn = delegated ? erConn : baseConn;
  try {
    const info = await conn.getAccountInfo(gamePda);
    if (!info) {
      el.best.textContent = "—";
      el.kvDelegated.textContent = "No (trader not initialized yet)";
      return;
    }
    // Decode the account manually (layout mirrors the Anchor Game struct) —
    // Anchor's fetch is bound to the provider connection, which is the base
    // layer even while the account lives on the ER.
    const g = decodeGame(info.data);
    if (!g) return;
    const price = Number(g.price), tick = Number(g.tick);
    el.price.textContent = `$${(price / 100).toFixed(2)}`;
    el.balance.textContent = fmt(Number(g.balance));
    el.best.textContent = fmtSigned(Number(g.bestPnl));
    el.trades.textContent = `${g.trades} / ${g.wins}`;
    el.tick.textContent = String(tick);
    const pos = Number(g.position), entry = Number(g.entryPrice);
    el.position.textContent = pos > 0 ? `LONG @ $${(entry / 100).toFixed(2)}`
      : pos < 0 ? `SHORT @ $${(entry / 100).toFixed(2)}` : "FLAT";
    el.position.className = "big " + (pos > 0 ? "green" : pos < 0 ? "red" : "");
    const upnl = pos !== 0 && entry > 0 ? (pos * NOTIONAL * (price - entry)) / entry : 0;
    el.upnl.textContent = fmtSigned(upnl);
    el.upnl.className = "big small-big " + (upnl > 0 ? "green" : upnl < 0 ? "red" : "");
    if (tick !== lastTickSeen) {
      lastTickSeen = tick;
      priceHistory.push(price);
      drawChart();
    }
    // Delegation is a base-layer fact: on the ER the cloned account is owned
    // by our program, so only trust the base-layer owner for this flag.
    if (!roundActive) {
      const baseInfo = delegated ? await baseConn.getAccountInfo(gamePda).catch(() => null) : info;
      delegated = !!baseInfo?.owner.equals(DELEGATION_PROGRAM);
    }
    el.kvDelegated.textContent = delegated ? "YES — trading on the Ephemeral Rollup ⚡" : "No (on Solana base layer)";
    if (roundActive) {
      el.btnLong.disabled = tradeBusy || pos !== 0;
      el.btnShort.disabled = tradeBusy || pos !== 0;
      el.btnClose.disabled = tradeBusy || pos === 0;
    }
  } catch (e) { console.warn("refreshGameState", e); }
}

async function pollDelegationStatus(timeoutMs = 30000): Promise<string | null> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(ROUTER_RPC, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getDelegationStatus", params: [gamePda!.toBase58()] }),
      });
      const json: any = await res.json();
      const result = json?.result ?? {};
      const m = JSON.stringify(result).match(/https:\/\/[a-z0-9.-]*magicblock\.app/g);
      if (result.isDelegated === true || result.delegated === true) return m ? m[0] : ER_DEFAULT;
      const info = await baseConn.getAccountInfo(gamePda!);
      if (info?.owner.equals(DELEGATION_PROGRAM)) return m ? m[0] : ER_DEFAULT;
    } catch (e) { console.warn("delegation status poll", e); }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return null;
}

// Buttons ------------------------------------------------------------------
el.btnInit.addEventListener("click", async () => {
  if (!program || !gamePda || !playerPubkey) return;
  el.btnInit.disabled = true;
  setStatus("Initializing trader on Solana devnet…");
  try {
    const tx = (await program.methods.initialize()
      .accounts({ game: gamePda, player: playerPubkey }).transaction()) as Transaction;
    await sendBase(tx, "Initialize trader");
    setStatus("Trader initialized on Solana devnet. Now delegate it to the Ephemeral Rollup.");
    el.btnDelegate.disabled = false;
    await refreshGameState();
  } catch (e: any) {
    setStatus(`Initialize failed: ${e?.message ?? e}`);
    el.btnInit.disabled = false;
  }
});

el.btnDelegate.addEventListener("click", async () => {
  if (!program || !gamePda || !playerPubkey) return;
  el.btnDelegate.disabled = true;
  setStatus("Delegating to the Ephemeral Rollup (devnet-us)…");
  try {
    const tx = (await program.methods.delegate()
      .accounts({ payer: playerPubkey, pda: gamePda })
      .remainingAccounts([{ pubkey: DEVNET_US_VALIDATOR, isSigner: false, isWritable: false }])
      .transaction()) as Transaction;
    await sendBase(tx, "Delegate to ER");
    setStatus("Delegation sent — waiting for the ER to pick up the account…");
    const fqdn = await pollDelegationStatus();
    if (fqdn) {
      erEndpoint = fqdn; erConn = new Connection(erEndpoint, "confirmed");
      el.kvEr.textContent = erEndpoint; delegated = true;
      setStatus("Delegated ⚡ — your trader now lives on the Ephemeral Rollup. Press “Start round”.");
      el.btnStart.disabled = false;
      try { await erConn.requestAirdrop(gamePda, 1); } catch { /* best-effort */ }
      await refreshGameState();
    } else {
      setStatus("Delegation sent but the ER has not picked it up yet — wait 30s and press Delegate again to re-check.");
      el.btnDelegate.disabled = false;
    }
  } catch (e: any) {
    setStatus(`Delegate failed: ${e?.message ?? e}`);
    el.btnDelegate.disabled = false;
  }
});

el.btnStart.addEventListener("click", async () => {
  if (!program || !gamePda || !playerPubkey) return;
  el.btnStart.disabled = true;
  setStatus("Starting round on the Ephemeral Rollup…");
  try {
    const tx = (await program.methods.startRound()
      .accounts({ game: gamePda, player: playerPubkey }).transaction()) as Transaction;
    await sendEr(tx, "Start round");
    roundActive = true;
    priceHistory = [15000]; lastTickSeen = -1;
    roundEndsAt = Date.now() + ROUND_SECONDS * 1000;
    el.btnFinish.disabled = false;
    el.btnLong.disabled = false; el.btnShort.disabled = false; el.btnClose.disabled = true;
    setStatus("MARKET LIVE — the price ticks on the ER every ~0.6s. Go LONG or SHORT, close before the clock runs out!");
    startCountdown();
    tickTimer = window.setInterval(sendTick, 600);
    pollTimer = window.setInterval(refreshGameState, 450);
    await refreshGameState();
  } catch (e: any) {
    setStatus(`Start round failed: ${e?.message ?? e}`);
    el.btnStart.disabled = false;
  }
});

async function trade(label: string, build: () => Promise<Transaction>) {
  if (!roundActive || tradeBusy || Date.now() >= roundEndsAt) return;
  tradeBusy = true;
  try {
    const tx = await build();
    tx.add(uniqueNoop());
    await sendEr(tx, label);
    await refreshGameState();
  } catch (e: any) {
    setStatus(`${label} failed: ${e?.message ?? e}`);
  } finally { tradeBusy = false; await refreshGameState(); }
}
el.btnLong.addEventListener("click", () => trade("Open LONG", async () =>
  (await program!.methods.openPosition(1).accounts({ game: gamePda!, player: playerPubkey! }).transaction()) as Transaction));
el.btnShort.addEventListener("click", () => trade("Open SHORT", async () =>
  (await program!.methods.openPosition(-1).accounts({ game: gamePda!, player: playerPubkey! }).transaction()) as Transaction));
el.btnClose.addEventListener("click", () => trade("Close position", async () =>
  (await program!.methods.closePosition().accounts({ game: gamePda!, player: playerPubkey! }).transaction()) as Transaction));

el.btnFinish.addEventListener("click", async () => {
  if (!program || !gamePda || !playerPubkey) return;
  el.btnFinish.disabled = true;
  el.btnLong.disabled = el.btnShort.disabled = el.btnClose.disabled = true;
  roundActive = false; stopTimers();
  setStatus("Finishing round — auto-closing and committing your PnL back to Solana…");
  try {
    const tx = (await program.methods.finishRound()
      .accounts({ payer: playerPubkey, game: gamePda }).transaction()) as Transaction;
    await sendEr(tx, "Finish round (commit + undelegate)");
    delegated = false;
    for (let i = 0; i < 15; i++) {
      await new Promise((r) => setTimeout(r, 2000));
      const info = await baseConn.getAccountInfo(gamePda);
      if (info && !info.owner.equals(DELEGATION_PROGRAM)) break;
    }
    await refreshGameState();
    setStatus(`Round over! Final balance ${el.balance.textContent} credits — best PnL on Solana devnet: ${el.best.textContent}. The commit transaction above is the proof. Play again: press “Delegate to ER”.`);
    el.btnDelegate.disabled = false;
    el.btnStart.disabled = true;
    $("pack").innerHTML = packReveal(Number(el.balance.textContent!.replace(/[^0-9-]/g, "")) - 10000);
  } catch (e: any) {
    setStatus(`Finish failed: ${e?.message ?? e} — the round may still be delegated; press Finish again.`);
    el.btnFinish.disabled = false;
  }
});

function startCountdown() {
  stopTimers();
  countdownTimer = window.setInterval(() => {
    const left = Math.max(0, roundEndsAt - Date.now());
    el.timeLeft.textContent = `${(left / 1000).toFixed(1)}s`;
    el.timeBar.style.width = `${(left / (ROUND_SECONDS * 1000)) * 100}%`;
    if (left <= 0) {
      el.btnLong.disabled = el.btnShort.disabled = el.btnClose.disabled = true;
      if (tickTimer) { clearInterval(tickTimer); tickTimer = undefined; }
      setStatus("Time! Press “Finish & commit PnL to Solana” to settle your round on-chain.");
    }
  }, 100);
}
function stopTimers() {
  for (const t of [countdownTimer, pollTimer, tickTimer]) if (t) clearInterval(t);
  countdownTimer = pollTimer = tickTimer = undefined;
}

el.kvProgram.textContent = PROGRAM_ID.toBase58();
el.kvEr.textContent = ER_DEFAULT;
drawChart();
if ((window as any).solana?.isPhantom) el.btnPhantom.textContent = "Connect Phantom";

// ---------------------------------------------------------------------------
// Instant play (no wallet): same rules, simulated locally. Battle-royale
// cut line + simulated rivals + paper pot + pack reveal. The on-chain mode
// above is the provable version of exactly this loop.
// ---------------------------------------------------------------------------
const CUT = [ { atLeft: 45, line: 9800 }, { atLeft: 30, line: 9900 }, { atLeft: 15, line: 10000 } ];
const POT = 1000;
function packReveal(pnl: number): string {
  const [rarity, emoji] = pnl > 300 ? ["LEGENDARY", "🌟"] : pnl > 100 ? ["EPIC", "💜"]
    : pnl > 0 ? ["RARE", "💙"] : ["COMMON", "⚪"];
  return `<div class="pack"><div class="rarity">${emoji} ${rarity} Candle Pack</div>` +
    `<p class="small dim">Paper collectible ripped from your round PnL (${fmtSigned(pnl)} credits). ` +
    `On mainnet this is the slot where a VRF-rolled, ownable pack would mint — devnet demo keeps it paper.</p></div>`;
}

const iEl = {
  price: $("i-price"), equity: $("i-equity"), position: $("i-position"), time: $("i-time"),
  status: $("i-status"), board: $("i-board"), pack: $("i-pack"),
  chart: $("i-chart") as HTMLCanvasElement,
  start: $("i-start") as HTMLButtonElement,
  long: $("i-long") as HTMLButtonElement,
  short: $("i-short") as HTMLButtonElement,
  close: $("i-close") as HTMLButtonElement,
};
type Rival = { name: string; equity: number; out: boolean };
const RIVAL_NAMES = ["degen.sol", "candlequeen", "perpmaxi", "satoshi_jr", "liquidated_larry", "moonbag", "rangerick", "paperhands"];
let iPrice = 15000, iBalance = 10000, iPos = 0, iEntry = 0, iTrades = 0;
let iHistory: number[] = [15000];
let iEndsAt = 0, iTimer: number | undefined, iAlive = false;
let rivals: Rival[] = [];
let cutsDone = new Set<number>();

const iEquity = () => iBalance + (iPos !== 0 ? (iPos * NOTIONAL * (iPrice - iEntry)) / iEntry : 0);
function iDraw() {
  const ctx = iEl.chart.getContext("2d")!;
  const w = iEl.chart.width, h = iEl.chart.height;
  ctx.clearRect(0, 0, w, h);
  const data = iHistory.slice(-120);
  if (data.length < 2) return;
  const min = Math.min(...data), max = Math.max(...data), span = Math.max(1, max - min);
  ctx.strokeStyle = data[data.length - 1] >= data[0] ? "#3ddc84" : "#ff5c8a";
  ctx.lineWidth = 2.5; ctx.beginPath();
  data.forEach((p, i) => {
    const x = (i / (data.length - 1)) * (w - 16) + 8;
    const y = h - 12 - ((p - min) / span) * (h - 24);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.stroke();
}
function iRender() {
  const left = Math.max(0, (iEndsAt - Date.now()) / 1000);
  const nextCut = CUT.find((c) => left > c.atLeft - 15 && !cutsDone.has(c.atLeft));
  iEl.price.textContent = `$${(iPrice / 100).toFixed(2)}`;
  iEl.equity.textContent = fmt(Math.round(iEquity()));
  iEl.position.textContent = iPos > 0 ? `LONG @ $${(iEntry / 100).toFixed(2)}`
    : iPos < 0 ? `SHORT @ $${(iEntry / 100).toFixed(2)}` : "FLAT";
  iEl.position.className = "big " + (iPos > 0 ? "green" : iPos < 0 ? "red" : "");
  iEl.time.textContent = iAlive ? `${left.toFixed(1)}s${nextCut ? ` / ${fmt(nextCut.line)}` : ""}` : "60.0s";
  const rows = [...rivals.map((r) => ({ ...r, me: false })),
    { name: "YOU", equity: iEquity(), out: !iAlive && iEndsAt > 0, me: true }]
    .sort((a, b) => b.equity - a.equity);
  iEl.board.innerHTML = rows.map((r) =>
    `<li class="${r.me ? "me" : ""} ${r.out ? "out" : ""}">${r.name} — ${fmt(Math.round(r.equity))} credits${r.out ? " (eliminated)" : ""}</li>`).join("");
  iDraw();
}
function iEnd(reason: string) {
  iAlive = false;
  if (iTimer) clearInterval(iTimer);
  iEl.long.disabled = iEl.short.disabled = iEl.close.disabled = true;
  iEl.start.disabled = false;
  iEl.start.textContent = "▶ Play again";
  const pnl = Math.round(iEquity() - 10000);
  const survivors = rivals.filter((r) => !r.out).length + (reason === "survived" ? 1 : 0);
  const share = reason === "survived" ? Math.floor(POT / Math.max(1, survivors)) : 0;
  iEl.status.textContent = reason === "survived"
    ? `🏆 You survived the cut! PnL ${fmtSigned(pnl)} credits in ${iTrades} trades — your share of the ${fmt(POT)}-credit paper pot: ${fmt(share)} credits (${survivors} survivors). Now play it on-chain below.`
    : `💀 Eliminated — ${reason}. Final PnL ${fmtSigned(pnl)} credits. The pot goes to the survivors. Run it back!`;
  iEl.pack.innerHTML = packReveal(pnl);
  iRender();
}
function iTick() {
  // Same walk as the program: uniform -0.80%..+0.80% per tick.
  const deltaBps = Math.floor(Math.random() * 161) - 80;
  iPrice = Math.max(100, iPrice + Math.round((iPrice * deltaBps) / 10000));
  iHistory.push(iPrice);
  for (const r of rivals) {
    if (!r.out) r.equity += (Math.random() - 0.495) * 90;
  }
  const left = (iEndsAt - Date.now()) / 1000;
  for (const c of CUT) {
    if (left <= c.atLeft && !cutsDone.has(c.atLeft)) {
      cutsDone.add(c.atLeft);
      for (const r of rivals) if (r.equity < c.line) r.out = true;
      if (iEquity() < c.line) { iRender(); return iEnd(`equity ${fmt(Math.round(iEquity()))} fell below the ${fmt(c.line)} cut line with ${c.atLeft}s left`); }
      iEl.status.textContent = `⚔️ Cut line survived (${fmt(c.line)} @ ${c.atLeft}s)! ${rivals.filter((r) => !r.out).length + 1} traders remain.`;
    }
  }
  if (left <= 0) {
    if (iPos !== 0) { iBalance = iEquity(); iPos = 0; iTrades++; }
    return iEnd(iBalance >= 10000 ? "survived" : `final balance ${fmt(Math.round(iBalance))} under the 10,000 survival line`);
  }
  iRender();
}
iEl.start.addEventListener("click", () => {
  iPrice = 15000; iBalance = 10000; iPos = 0; iEntry = 0; iTrades = 0;
  iHistory = [15000]; cutsDone = new Set();
  rivals = RIVAL_NAMES.map((name) => ({ name, equity: 10000, out: false }));
  iEndsAt = Date.now() + ROUND_SECONDS * 1000;
  iAlive = true;
  iEl.pack.innerHTML = "";
  iEl.start.disabled = true;
  iEl.long.disabled = iEl.short.disabled = false; iEl.close.disabled = true;
  iEl.status.textContent = "MARKET LIVE — survive the cut lines, split the pot. LONG or SHORT?";
  if (iTimer) clearInterval(iTimer);
  iTimer = window.setInterval(iTick, 600);
  iRender();
});
function iTrade(side: number) {
  if (!iAlive) return;
  iTickPriceOnly();
  if (side !== 0 && iPos === 0) { iPos = side; iEntry = iPrice; }
  else if (side === 0 && iPos !== 0) {
    const pnl = (iPos * NOTIONAL * (iPrice - iEntry)) / iEntry;
    iBalance += pnl; iTrades++;
    iEl.status.textContent = `Closed ${iPos > 0 ? "LONG" : "SHORT"} @ $${(iPrice / 100).toFixed(2)} — PnL ${fmtSigned(pnl)} credits.`;
    iPos = 0; iEntry = 0;
  }
  iEl.long.disabled = iEl.short.disabled = iPos !== 0;
  iEl.close.disabled = iPos === 0;
  iRender();
}
function iTickPriceOnly() {
  const deltaBps = Math.floor(Math.random() * 161) - 80;
  iPrice = Math.max(100, iPrice + Math.round((iPrice * deltaBps) / 10000));
  iHistory.push(iPrice);
}
iEl.long.addEventListener("click", () => iTrade(1));
iEl.short.addEventListener("click", () => iTrade(-1));
iEl.close.addEventListener("click", () => iTrade(0));
