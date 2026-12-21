// Resume a devnet deploy from an existing BPFLoaderUpgradeable buffer.
// The Solana CLI writes buffer chunks serially, which times out behind slow
// RPC proxies; this script writes only the chunks that differ, in parallel
// batches (buffer writes are idempotent, so retries are safe), then sends
// the final deploy instruction. Devnet only.
// Usage: node scripts/deploy-resume.mjs <buffer-address|new>   (new = create a fresh buffer)
import fs from "node:fs";
import {
  Connection, Keypair, PublicKey, SystemProgram, Transaction,
  TransactionInstruction, SYSVAR_RENT_PUBKEY, SYSVAR_CLOCK_PUBKEY,
} from "@solana/web3.js";

const RPC = "https://rpc.magicblock.app/devnet";
const LOADER = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
let BUFFER = process.argv[2] === "new" ? null : new PublicKey(process.argv[2]);
const CHUNK = 900;
const BATCH = 50;

const conn = new Connection(RPC, "confirmed");
const payer = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync(`${process.env.HOME}/.config/solana/id.json`, "utf8"))));
const programKp = Keypair.fromSecretKey(
  Uint8Array.from(JSON.parse(fs.readFileSync("target/deploy/candle_blitz-keypair.json", "utf8"))));
const so = fs.readFileSync("target/deploy/candle_blitz.so");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function writeIx(offset, bytes) {
  const data = Buffer.alloc(4 + 4 + 8 + bytes.length);
  data.writeUInt32LE(1, 0); // Write
  data.writeUInt32LE(offset, 4);
  data.writeBigUInt64LE(BigInt(bytes.length), 8);
  bytes.copy(data, 16);
  return new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: BUFFER, isSigner: false, isWritable: true },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ],
    data,
  });
}

async function sendBatch(offsets) {
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  const sigs = new Map();
  await Promise.all(offsets.map(async (offset) => {
    const tx = new Transaction({ recentBlockhash: blockhash, feePayer: payer.publicKey })
      .add(writeIx(offset, so.subarray(offset, Math.min(offset + CHUNK, so.length))));
    tx.sign(payer);
    try {
      const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: true, maxRetries: 5 });
      sigs.set(offset, sig);
    } catch (e) {
      console.log(`offset ${offset} send error: ${e.message?.slice(0, 120)}`);
    }
  }));
  // Confirm in bulk.
  const pending = new Map(sigs);
  const deadline = Date.now() + 40000;
  while (pending.size && Date.now() < deadline) {
    const entries = [...pending.entries()];
    const { value } = await conn.getSignatureStatuses(entries.map(([, s]) => s));
    entries.forEach(([offset, sig], i) => {
      const v = value[i];
      if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
        if (v.err) console.log(`offset ${offset} failed: ${JSON.stringify(v.err)}`);
        pending.delete(offset);
      }
    });
    if (pending.size) await sleep(2000);
  }
  return [...pending.keys()]; // unconfirmed -> retry
}

async function missingChunks() {
  const info = await conn.getAccountInfo(BUFFER);
  if (!info) throw new Error("buffer account not found (already deployed?)");
  const data = info.data.subarray(37);
  const missing = [];
  for (let o = 0; o < so.length; o += CHUNK) {
    let diff = false;
    for (let i = o; i < Math.min(o + CHUNK, so.length); i++) {
      if (data[i] !== so[i]) { diff = true; break; }
    }
    if (diff) missing.push(o);
  }
  return missing;
}

async function main() {
  if (!BUFFER) {
    const bufferKp = Keypair.generate();
    BUFFER = bufferKp.publicKey;
    const space = 37 + so.length;
    const rent = await conn.getMinimumBalanceForRentExemption(space);
    const initData = Buffer.alloc(4); initData.writeUInt32LE(0, 0); // InitializeBuffer
    const tx = new Transaction()
      .add(SystemProgram.createAccount({
        fromPubkey: payer.publicKey, newAccountPubkey: BUFFER,
        lamports: rent, space, programId: LOADER,
      }))
      .add(new TransactionInstruction({
        programId: LOADER, data: initData,
        keys: [
          { pubkey: BUFFER, isSigner: false, isWritable: true },
          { pubkey: payer.publicKey, isSigner: false, isWritable: false },
        ],
      }));
    const { blockhash } = await conn.getLatestBlockhash("confirmed");
    tx.recentBlockhash = blockhash; tx.feePayer = payer.publicKey;
    tx.sign(payer, bufferKp);
    const sig = await conn.sendRawTransaction(tx.serialize());
    console.log("buffer created:", BUFFER.toBase58(), "tx", sig);
    for (let i = 0; i < 60; i++) {
      const v = (await conn.getSignatureStatus(sig)).value;
      if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) break;
      await sleep(2000);
    }
  }
  console.log("program:", programKp.publicKey.toBase58(), "buffer:", BUFFER.toBase58(), "so bytes:", so.length);
  for (let round = 1; round <= 8; round++) {
    const missing = await missingChunks();
    console.log(`round ${round}: ${missing.length} chunks to write`);
    if (!missing.length) break;
    for (let i = 0; i < missing.length; i += BATCH) {
      const batch = missing.slice(i, i + BATCH);
      const unconfirmed = await sendBatch(batch);
      console.log(`  batch ${i / BATCH + 1}: sent ${batch.length}, unconfirmed ${unconfirmed.length}`);
    }
  }
  const still = await missingChunks();
  if (still.length) throw new Error(`buffer incomplete: ${still.length} chunks still differ`);
  console.log("buffer complete ✅");

  // Create the program account if needed, then DeployWithMaxDataLen.
  const [programData] = PublicKey.findProgramAddressSync([programKp.publicKey.toBuffer()], LOADER);
  const existing = await conn.getAccountInfo(programKp.publicKey);
  const tx = new Transaction();
  if (!existing) {
    const rent = await conn.getMinimumBalanceForRentExemption(36);
    tx.add(SystemProgram.createAccount({
      fromPubkey: payer.publicKey,
      newAccountPubkey: programKp.publicKey,
      lamports: rent,
      space: 36,
      programId: LOADER,
    }));
  }
  const deployData = Buffer.alloc(4 + 8);
  deployData.writeUInt32LE(2, 0); // DeployWithMaxDataLen
  deployData.writeBigUInt64LE(BigInt(so.length), 4);
  tx.add(new TransactionInstruction({
    programId: LOADER,
    keys: [
      { pubkey: payer.publicKey, isSigner: true, isWritable: true },
      { pubkey: programData, isSigner: false, isWritable: true },
      { pubkey: programKp.publicKey, isSigner: false, isWritable: true },
      { pubkey: BUFFER, isSigner: false, isWritable: true },
      { pubkey: SYSVAR_RENT_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SYSVAR_CLOCK_PUBKEY, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      { pubkey: payer.publicKey, isSigner: true, isWritable: false },
    ],
    data: deployData,
  }));
  const { blockhash } = await conn.getLatestBlockhash("confirmed");
  tx.recentBlockhash = blockhash;
  tx.feePayer = payer.publicKey;
  tx.sign(payer, programKp);
  const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  console.log("deploy tx:", sig);
  console.log(`https://explorer.solana.com/tx/${sig}?cluster=devnet`);
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    const v = (await conn.getSignatureStatus(sig)).value;
    if (v && (v.confirmationStatus === "confirmed" || v.confirmationStatus === "finalized")) {
      if (v.err) throw new Error(`deploy failed: ${JSON.stringify(v.err)}`);
      console.log("DEPLOYED ✅", programKp.publicKey.toBase58());
      fs.writeFileSync("proofs/deploy.json", JSON.stringify({
        programId: programKp.publicKey.toBase58(), deployTx: sig,
        url: `https://explorer.solana.com/tx/${sig}?cluster=devnet`,
      }, null, 2));
      return;
    }
    await sleep(2000);
  }
  throw new Error("deploy tx not confirmed in 120s");
}

main().catch((e) => { console.error("DEPLOY ERROR:", e); process.exit(1); });
