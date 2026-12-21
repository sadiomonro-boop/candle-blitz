// End-to-end proof run for Candle Blitz (devnet only, throwaway keypairs).
// Usage: cd app && node ../scripts/e2e.mjs
// Plays a scripted round: LONG, ride some ticks, CLOSE, SHORT, ride, then
// FINISH with the position still open (auto-close on commit). Prints every
// signature + explorer link and writes ../proofs/run-<ts>.json
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import {
  Connection, Keypair, LAMPORTS_PER_SOL, PublicKey,
  SystemProgram, Transaction, TransactionInstruction,
} from "@solana/web3.js";
import { AnchorProvider, Program, Wallet } from "@coral-xyz/anchor";
import idl from "../app/src/idl/candle_blitz.json" with { type: "json" };

const BASE_RPC = "https://rpc.magicblock.app/devnet";
const ER_DEFAULT = "https://devnet-us.magicblock.app";
const ROUTER_RPC = "https://devnet-router.magicblock.app/";
const DELEGATION_PROGRAM = new PublicKey("DELeGGvXpWV2fqJUhqcF5ZSYMS4JTLjteaAMARRSaeSh");
const DEVNET_US_VALIDATOR = new PublicKey("MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd");
const NOOP_PROGRAM = new PublicKey("noopb9bkMVfRPU8AsbpTUg8AQkHtKwMYZiFUjNRtMmV");
const PROGRAM_ID = new PublicKey(idl.address);

const baseConn = new Connection(BASE_RPC, "confirmed");
let erConn = new Connection(ER_DEFAULT, "confirmed");
let erEndpoint = ER_DEFAULT;
const proof = { programId: PROGRAM_ID.toBase58(), steps: {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function log(step, sig, layer, extra = {}) {
  const url = layer === "base"
    ? `https://explorer.solana.com/tx/${sig}?cluster=devnet`
    : `https://explorer.solana.com/tx/${sig}?cluster=custom&customUrl=${encodeURIComponent(erEndpoint)}`;
  console.log(`[${layer}] ${step}: ${sig}\n      ${url}`);
  proof.steps[step] = { signature: sig, layer, url, ...extra };
}

async function confirmPoll(conn, sig, label) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    const v = (await conn.getSignatureStatus(sig)).value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      if (v.err) throw new Error(`${label} failed on chain: ${JSON.stringify(v.err)}`);
      return;
    }
    if (v && v.err) throw new Error(`${label} failed on chain: ${JSON.stringify(v.err)}`);
    await sleep(400);
  }
  throw new Error(`${label} not confirmed within 90s (sig ${sig})`);
}

async function send(conn, tx, signer, label, layer) {
  const { value: { blockhash } } = await conn.getLatestBlockhashAndContext();
  tx.recentBlockhash = blockhash;
  tx.feePayer = signer.publicKey;
  tx.partialSign(signer);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: layer === "er" });
  await confirmPoll(conn, sig, label);
  log(label, sig, layer);
  return sig;
}

async function getDelegationStatus(pda) {
  const res = await fetch(ROUTER_RPC, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getDelegationStatus", params: [pda.toBase58()] }),
  });
  return (await res.json())?.result ?? {};
}

const state = (g) => ({
  balance: Number(g.balance), bestPnl: Number(g.bestPnl),
  trades: Number(g.trades), wins: Number(g.wins),
  position: Number(g.position), entryPrice: Number(g.entryPrice),
  price: Number(g.price), tick: Number(g.tick), roundActive: g.roundActive,
});

async function main() {
  const deployer = Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))));
  const player = Keypair.generate();
  console.log("player:", player.publicKey.toBase58());
  proof.player = player.publicKey.toBase58();
  await send(baseConn, new Transaction().add(SystemProgram.transfer({
    fromPubkey: deployer.publicKey, toPubkey: player.publicKey, lamports: 0.05 * LAMPORTS_PER_SOL,
  })), deployer, "fund-player", "base");

  const program = new Program(idl, new AnchorProvider(baseConn, new Wallet(player), { commitment: "confirmed" }));
  const [gamePda] = PublicKey.findProgramAddressSync(
    [Buffer.from("candle-blitz"), player.publicKey.toBuffer()], PROGRAM_ID);
  console.log("trader PDA:", gamePda.toBase58());
  proof.gamePda = gamePda.toBase58();

  let tx = await program.methods.initialize()
    .accounts({ game: gamePda, player: player.publicKey }).transaction();
  await send(baseConn, tx, player, "initialize", "base");

  tx = await program.methods.delegate()
    .accounts({ payer: player.publicKey, pda: gamePda })
    .remainingAccounts([{ pubkey: DEVNET_US_VALIDATOR, isSigner: false, isWritable: false }])
    .transaction();
  await send(baseConn, tx, player, "delegate", "base");

  let fqdn = null;
  for (let i = 0; i < 20; i++) {
    const status = await getDelegationStatus(gamePda);
    console.log("delegation status:", JSON.stringify(status));
    const m = JSON.stringify(status).match(/https:\/\/[a-z0-9.-]*magicblock\.app/g);
    if (status.isDelegated === true || status.delegated === true) { fqdn = m ? m[0] : ER_DEFAULT; break; }
    const info = await baseConn.getAccountInfo(gamePda);
    if (info?.owner.equals(DELEGATION_PROGRAM)) { fqdn = m ? m[0] : ER_DEFAULT; break; }
    await sleep(2000);
  }
  if (!fqdn) throw new Error("delegation never confirmed");
  erEndpoint = fqdn;
  erConn = new Connection(erEndpoint, "confirmed");
  proof.erEndpoint = erEndpoint;
  console.log("ER endpoint:", erEndpoint);
  try { await erConn.requestAirdrop(gamePda, 1); } catch { /* best effort */ }
  await sleep(2000);

  const erProgram = new Program(idl, new AnchorProvider(erConn, new Wallet(player), { commitment: "confirmed" }));
  const erTx = async (label, builder) => {
    const t = await builder.transaction();
    t.add(new TransactionInstruction({ programId: NOOP_PROGRAM, keys: [], data: randomBytes(5) }));
    return send(erConn, t, player, label, "er");
  };
  const erState = async (label) => {
    const s = state(await erProgram.account.game.fetch(gamePda));
    console.log(`${label}:`, JSON.stringify(s));
    return s;
  };

  await erTx("start-round", erProgram.methods.startRound().accounts({ game: gamePda, player: player.publicKey }));
  proof.afterStart = await erState("ER after start");

  // LONG, ride 8 ticks, CLOSE
  await erTx("open-long", erProgram.methods.openPosition(1).accounts({ game: gamePda, player: player.publicKey }));
  proof.afterLong = await erState("ER after LONG");
  const tickSigs = [];
  const t0 = Date.now();
  for (let i = 0; i < 8; i++) {
    tickSigs.push(await erTx(`tick-long-${i + 1}`, erProgram.methods.tick().accounts({ game: gamePda, player: player.publicKey })));
  }
  await erTx("close-long", erProgram.methods.closePosition().accounts({ game: gamePda, player: player.publicKey }));
  proof.afterCloseLong = await erState("ER after closing LONG");

  // SHORT, ride 8 ticks, leave open — finish_round must auto-close on commit
  await erTx("open-short", erProgram.methods.openPosition(-1).accounts({ game: gamePda, player: player.publicKey }));
  proof.afterShort = await erState("ER after SHORT");
  for (let i = 0; i < 8; i++) {
    tickSigs.push(await erTx(`tick-short-${i + 1}`, erProgram.methods.tick().accounts({ game: gamePda, player: player.publicKey })));
  }
  proof.tickSignatures = tickSigs;
  proof.erStateBeforeFinish = await erState("ER before finish (SHORT still open)");
  console.log(`16 ticks + 3 trades in ${Date.now() - t0}ms on the ER`);

  await erTx("finish-round-commit-undelegate",
    erProgram.methods.finishRound().accounts({ payer: player.publicKey, game: gamePda }));

  let baseGame = null;
  for (let i = 0; i < 15; i++) {
    await sleep(2000);
    const info = await baseConn.getAccountInfo(gamePda);
    if (info && !info.owner.equals(DELEGATION_PROGRAM)) {
      baseGame = state(await program.account.game.fetch(gamePda));
      break;
    }
  }
  if (!baseGame) throw new Error("trader account did not return to base layer");
  console.log("BASE state after commit:", JSON.stringify(baseGame));
  proof.baseStateAfterFinish = baseGame;
  const pnl = baseGame.balance - 10000;
  proof.success =
    baseGame.roundActive === false &&
    baseGame.position === 0 &&
    baseGame.trades === 2 &&
    baseGame.tick === proof.erStateBeforeFinish.tick &&
    baseGame.bestPnl === Math.max(0, pnl);
  console.log(proof.success
    ? `✅ E2E PASS: 2 trades settled, balance ${baseGame.balance} (PnL ${pnl}), best PnL ${baseGame.bestPnl} committed to devnet`
    : "❌ E2E FAIL: committed state mismatch");

  const out = `../proofs/run-${new Date().toISOString().replace(/[:.]/g, "-")}.json`;
  fs.mkdirSync("../proofs", { recursive: true });
  fs.writeFileSync(out, JSON.stringify(proof, null, 2));
  console.log("proof written:", out);
  if (!proof.success) process.exit(1);
}

main().catch((e) => {
  console.error("E2E ERROR:", e);
  fs.mkdirSync("../proofs", { recursive: true });
  fs.writeFileSync("../proofs/run-FAILED.json", JSON.stringify({ ...proof, error: String(e) }, null, 2));
  process.exit(1);
});
