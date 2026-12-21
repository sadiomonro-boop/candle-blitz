# Solana Blitz v11 — Submission pack (Candle Blitz)

**Event:** Solana Blitz v11 (MagicBlock), theme **Play the Market** (Entertainment Finance)
**Prizes:** 500 / 250 / 150 / 100 USDC · **Deadline:** 22 Dec 2026, 18:00 SGT = **17:00 WIB**
**Event page:** https://luma.com/9psgd8hp
**Submit at:** https://build.magicblock.app/?stage=blitz#submit
**Builder:** sadiocrypto

## Copy-paste fields

**Title**
```
Candle Blitz — Play the Market
```

**Short description / tagline**
```
A 60-second paper-trading battle where the market itself lives on a MagicBlock Ephemeral Rollup: survive the checkpoint cut line, split the pot, rip a pack from your PnL.
```

**Description**
```
Candle Blitz is a 60-second paper-trading battle built for Solana Blitz v11 (Play the Market). The first screen is playable in under 10 seconds with no wallet: 10,000 paper credits, one live market, LONG / SHORT / CLOSE, a battle-royale checkpoint cut line (survive 9,800 @45s, 9,900 @30s, 10,000 @15s or you are eliminated), a live leaderboard, a 1,000-credit paper pot split by survivors, and a Candle Pack ripped from your final PnL (Common to Legendary).

The same loop then runs provably on-chain. Your trader account is delegated to a MagicBlock Ephemeral Rollup (devnet-us), where the market ticks every ~0.6s and every trade is a gasless ER transaction. The price walk is computed inside the program from ER slot/clock state — there is no off-chain price server deciding your fills, and opening/closing first advances the market so stale-price sniping is impossible. finish_round auto-closes any position, records your best PnL, and commits + undelegates back to Solana devnet in one ER transaction.

Why MagicBlock is required: a 60-second trading battle needs ~100 ticks/trades per player per round. On the base layer that is fee-paying and slow; on the Ephemeral Rollup it is zero-fee with ~10ms blocks, and the full price path of a round is replayable from its transactions.

Devnet only, paper credits, $0 real money. Mainnet path: USDC buy-in escrow with on-chain pot split, VRF-rolled ownable packs, oracle price feed inside the ER — the game loop and settlement math are already built.
```

**Repo**
```
https://github.com/sadiomonro-boop/candle-blitz
```

**Live demo**
```
https://sadiomonro-boop.github.io/candle-blitz/
```

**Demo video (real app recording, 65s — instant play, then on-chain ER trades + commit proof on screen)**
```
https://github.com/sadiomonro-boop/candle-blitz/blob/main/proofs/demo-video/candle-blitz-demo-v2.mp4
```

**Program (Solana devnet)**
```
BCQuAx4wJSd9bzrNYe1rcNuWkAAQis3TDk45RN4NfAtv
```

**Proof links**
```
Deploy tx: https://explorer.solana.com/tx/3ab7qS3yiZkBav8WAoejUEEPp6DDP5Dr4gcTGNFKG5MYe11w4tK7nSiK94FiaF389LqkW5wbn7Du1GW6PXkDRLoK?cluster=devnet
Delegate tx: https://explorer.solana.com/tx/5GA6cf5HZT8ydMMWaGm14By2Z3J2aiVb8Xt4G5zoxB1X5oLrNSKF5z7f9pWfHz3XYpcoNgWQa2vqcv9vb5Go3Wwd?cluster=devnet
E2E proof JSON (all ER tx signatures): https://github.com/sadiomonro-boop/candle-blitz/blob/main/proofs/run-2026-12-21T03-54-32-528Z.json
```

**Tech / MagicBlock usage**
```
MagicBlock Ephemeral Rollups (zero-fee ticks + trades, delegate -> play -> commit/undelegate), Anchor 1.0.2, ephemeral-rollups-sdk 0.18.0, Vite + TypeScript. SBPFv3 build (SIMD-0500).
```

## Manual steps for Firmino (only you can do these)

1. **Register on Luma** (needs your personal data): open https://luma.com/9psgd8hp on your phone, tap Register/Join, fill in your name/email as asked. Use the public name **sadiocrypto** where a display name is asked.
2. **Submit the project**: open https://build.magicblock.app/?stage=blitz#submit before **22 Dec 2026 17:00 WIB**. If it asks to connect a wallet, connect your own wallet on your phone and approve — this is only for the submission form; the game itself needs no wallet and no real funds.
3. Paste the fields above (title, description, repo, demo, video). If a field asks for a video upload instead of a link, upload `proofs/demo-video/candle-blitz-demo-v2.mp4` from the repo.
4. Screenshot the submission confirmation and send it to Kira for the record.

## Honest scope notes (already stated in the README)

- Devnet + paper credits only; no mainnet, no real stakes yet.
- Instant mode rivals are simulated (labeled in-app); on-chain mode is single-trader vs the market + cut line.
- Cut-line elimination is enforced in the game layer; the program enforces round timing, position rules, and PnL settlement on-chain.
- Pack rarity is derived from round PnL (paper); VRF-minted ownable packs are the mainnet step, not claimed as built.
