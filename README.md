# 🕯️ Candle Blitz — Play the Market

**A 60-second paper-trading battle royale on a MagicBlock Ephemeral Rollup — built for Solana Blitz v11 (MagicBlock), theme "Play the Market" (Entertainment Finance).**

![Candle Blitz demo](proofs/screenshot.png)

▶️ **Demo video (real app, real devnet transactions):** [proofs/demo-video/candle-blitz-demo.mp4](proofs/demo-video/candle-blitz-demo.mp4)
🎮 **Play it now:** https://sadiomonro-boop.github.io/candle-blitz/ — instant mode needs **no wallet** and starts in under 10 seconds.
⛓️ **Program (devnet):** `BCQuAx4wJSd9bzrNYe1rcNuWkAAQis3TDk45RN4NfAtv`

## The game loop (60 seconds)

1. **Instant play, no wallet** — the first screen is playable immediately: 10,000 paper credits, one live market, **LONG / SHORT / CLOSE**.
2. **Battle-royale cut line** — survive each checkpoint (45s → 9,800 · 30s → 9,900 · 15s → 10,000 equity) or you are eliminated. Survivors split the **1,000-credit paper pot**; a live leaderboard shows the field.
3. **Rip your Candle Pack** — your final PnL rips a paper collectible pack (Common / Rare / Epic / Legendary).
4. **Play it on-chain** — the exact same loop, provable: your trader account is **delegated to a MagicBlock Ephemeral Rollup**, the market ticks and every trade is a **gasless ER transaction**, and your final PnL is **committed back to Solana devnet**.

## What makes Candle Blitz different

Not a perp battle-royale clone, not a card/stock pack ripper. Three mechanics that actually run in this demo:

1. **Checkpoint cut line, not last-man-standing.** Elimination is scheduled and public: equity checkpoints at 45s/30s/15s (9,800 → 9,900 → 10,000). You play against the line and the clock, so every 15 seconds is a decision point — close to lock equity, or hold through the checkpoint.
2. **The market itself lives on the rollup.** There is no external pair, oracle server, or off-chain price feed deciding your fills: every price tick is an ER transaction and the walk is computed inside the program from ER slot/clock state. Opening or closing first advances the market, so stale-price sniping is impossible by construction. The full price path of a round is replayable from its transactions.
3. **The pack is earned from PnL, not bought.** Rarity is ripped from your realized round PnL (Common → Legendary), rewarding trading performance rather than a purchase — the mainnet slot for a VRF-minted ownable pack.

Plus: the first screen is playable in under 10 seconds with no wallet, and the identical loop then runs provably on-chain.

## Why MagicBlock is required, not decorative

A 60-second trading battle needs a price tick every ~0.6s and instant trade execution. On the base layer that means ~100 fee-paying transactions per player per round and 400ms+ slots — the game feel dies. On the Ephemeral Rollup:

- **Zero-fee, ~10ms blocks** — ticks and trades are free and feel instant, exactly the high-frequency action ERs exist for.
- **The whole price path is on-chain** — each `tick` instruction advances the simulated market by a pseudo-random −0.80%…+0.80% move mixed from the ER slot, clock, tick counter and price. No off-chain server decides your entry or exit price; opening/closing first ticks the market, so you can never trade on a stale price.
- **Settlement is committed** — `finish_round` auto-closes any open position, records your best PnL, and commits + undelegates the account to Solana in one ER transaction.

## How it works

```
Solana devnet                          Ephemeral Rollup (devnet-us)
┌──────────────────┐  delegate        ┌──────────────────────────────┐
│ Trader PDA       │ ───────────────► │ Trader PDA (cloned)          │
│ balance / best   │                  │ start_round, tick × ~100,    │
│ PnL / trades     │  ◄─────────────── │ open/close LONG·SHORT        │
└──────────────────┘  finish_round   └──────────────────────────────┘
  (commit + undelegate)          gasless, ~10 ms blocks
```

- **Program:** Anchor 1.0.2 + `ephemeral-rollups-sdk` 0.18.0 (`anchor` feature), `#[ephemeral]` macro so the Delegation Program can call back on undelegation.
- **Instructions:** `initialize`, `start_round`, `tick`, `open_position(side)`, `close_position`, `finish_round` (settle + `commit_and_undelegate` via `MagicIntentBundleBuilder`), `delegate`, `undelegate`.
- **Trader account:** PDA `["candle-blitz", player]` — `balance` (paper credits), `best_pnl`, `trades`, `wins`, `position` (−1/0/+1), `entry_price`, `price` (cents), `tick`, round clock.
- **PnL, settled on-chain:** fixed 5,000-credit notional per position; `PnL = side × 5,000 × (exit − entry) / entry`, losses capped at the balance (liquidation floor). Round timing enforced by the chain `Clock`.
- **Frontend:** Vite + vanilla TypeScript (`app/`), `@solana/web3.js` + `@coral-xyz/anchor`. Instant mode simulates the identical rules locally (rivals simulated, clearly labeled); on-chain mode uses a throwaway devnet demo keypair (localStorage) or Phantom/Solflare.

## Proof — end-to-end run on devnet

Script: `scripts/e2e.mjs` — full JSON in `proofs/run-2026-12-21T03-54-32-528Z.json`, deploy in `proofs/deploy.json`.

| Step | Layer | Signature |
| --- | --- | --- |
| deploy program | devnet | [`3ab7qS3y…`](https://explorer.solana.com/tx/3ab7qS3yiZkBav8WAoejUEEPp6DDP5Dr4gcTGNFKG5MYe11w4tK7nSiK94FiaF389LqkW5wbn7Du1GW6PXkDRLoK?cluster=devnet) |
| initialize trader | devnet | [`28yReQfx…`](https://explorer.solana.com/tx/28yReQfx2n1cRrbiyNnmJUUPtijk6AadxXWoXTTdRkQbQMbKDWMQfGpwrN1a3esBHjM897n2k7Sz5ZN2pgRagtir?cluster=devnet) |
| delegate to ER | devnet | [`5GA6cf5H…`](https://explorer.solana.com/tx/5GA6cf5HZT8ydMMWaGm14By2Z3J2aiVb8Xt4G5zoxB1X5oLrNSKF5z7f9pWfHz3XYpcoNgWQa2vqcv9vb5Go3Wwd?cluster=devnet) |
| start round | ER devnet-us | `3mk9s2LM…` |
| open LONG @ $149.52, 8 ticks, close @ $145.85 | ER devnet-us | `3JM4fNiG…` → `22mRz1Bo…` (PnL −122) |
| open SHORT @ $145.92, 8 ticks, auto-close on finish | ER devnet-us | `66b8QLzK…` (PnL +16) |
| finish (commit + undelegate) | ER devnet-us | `eX1QmXyo…` |
| **Result on base layer** | devnet | `balance: 9894, trades: 2, wins: 1, tick: 19, round_active: false` ✅ |

Router `getDelegationStatus` confirmed `isDelegated: true`, `fqdn: https://devnet-us.magicblock.app/`, validator `MUS3hc9TCw4cGC12vHNoYcCGzJG1txjgQLZWVoeNHNd`. 16 ticks + 3 trades executed on the ER in 4.9s including HTTP confirmation polling. ER transaction links use the custom-cluster explorer URL format in the proof JSON.

## Mainnet-ready path (honest scope)

This entry is **devnet-only, paper credits, $0 real money** — deliberately. The loop is built so the mainnet version is a configuration change, not a rewrite:

- **Real stakes:** replace paper credits with a USDC buy-in escrow; survivors split the pot on-chain (the cut-line/pot logic already runs in the game layer).
- **Real assets:** the Candle Pack reveal is the slot for a **VRF-rolled, ownable pack** (MagicBlock VRF) — rarity is currently derived from round PnL and labeled paper.
- **Real market:** swap the on-chain simulated walk for a price oracle feed read inside the ER; trade settlement math is unchanged.
- **Multiplayer:** one delegated account per trader already; a shared round account + leaderboard PDA is the next step (instant mode shows the intended field/leaderboard UX with simulated rivals).

Known limitations, stated plainly: the simulated price walk is pseudo-random from public chain data (fine for a paper game, not a fairness guarantee for real stakes — that's what VRF/oracle feeds are for); elimination cut lines are enforced in the game layer, while the program enforces round timing, position rules and PnL settlement; wallet-connect mode needs a signature per tick, so the demo keypair is the smooth path.

## Run it yourself

```bash
# Program (Rust 1.89.0, Solana CLI 3.1.9, Anchor 1.0.2)
anchor build   # IDL + program
cargo build-sbf --arch v3 --tools-version v1.56   # SBPFv3 (SIMD-0500: devnet rejects v0–v2 deploys since 2 Dec 2026)
# If buffer writes time out behind a slow RPC, resume in parallel:
node scripts/deploy-resume.mjs <buffer-address>

# Frontend
cd app && npm install && npm run build   # -> dist/

# End-to-end proof (needs devnet SOL on the deployer keypair)
cd app && node ../scripts/e2e.mjs

# Record the real demo video (headless Chromium + ffmpeg)
cd app && node ../scripts/record-demo.mjs
```

## Project layout

```
programs/candle-blitz/src/lib.rs   Anchor program
app/                               Vite frontend (GitHub Pages)
app/src/idl/candle_blitz.json      Program IDL
scripts/e2e.mjs                    Headless end-to-end proof run
scripts/record-demo.mjs            Real demo-video recording (CDP screencast)
scripts/deploy-resume.mjs          Parallel buffer-write deploy resume
proofs/                            Proof JSON, screenshot, demo video
```

Built by **sadiocrypto** for Solana Blitz v11 (MagicBlock). MIT license.
