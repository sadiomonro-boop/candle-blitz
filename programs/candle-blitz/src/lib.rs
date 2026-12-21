use anchor_lang::prelude::*;
use ephemeral_rollups_sdk::anchor::{commit, delegate, ephemeral};
use ephemeral_rollups_sdk::cpi::DelegateConfig;
use ephemeral_rollups_sdk::ephem::MagicIntentBundleBuilder;

declare_id!("BCQuAx4wJSd9bzrNYe1rcNuWkAAQis3TDk45RN4NfAtv");

pub const GAME_SEED: &[u8] = b"candle-blitz";
/// A trading round lasts 60 seconds.
pub const ROUND_SECONDS: i64 = 60;
/// Paper credits every trader starts a round with. No real money, ever.
pub const START_BALANCE: i64 = 10_000;
/// Fixed paper notional per position (credits).
pub const NOTIONAL: i64 = 5_000;
/// Simulated market opens at $150.00 (price is stored in cents).
pub const START_PRICE_CENTS: u64 = 15_000;
/// Price floor: $1.00.
pub const MIN_PRICE_CENTS: u64 = 100;

#[ephemeral]
#[program]
pub mod candle_blitz {
    use super::*;

    /// Create the player's trader account (base layer).
    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        game.player = ctx.accounts.player.key();
        game.balance = START_BALANCE;
        game.best_pnl = 0;
        game.trades = 0;
        game.wins = 0;
        game.position = 0;
        game.entry_price = 0;
        game.price = START_PRICE_CENTS;
        game.tick = 0;
        game.round_start = 0;
        game.round_active = false;
        game.bump = ctx.bumps.game;
        msg!("Candle Blitz trader created for {}", game.player);
        Ok(())
    }

    /// Start a new 60-second paper-trading round: fresh balance, flat
    /// position, market reopens at $150.00. Runs on the Ephemeral Rollup
    /// after delegation.
    pub fn start_round(ctx: Context<Play>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(game.player == ctx.accounts.player.key(), CandleBlitzError::NotPlayer);
        let now = Clock::get()?.unix_timestamp;
        game.balance = START_BALANCE;
        game.trades = 0;
        game.wins = 0;
        game.position = 0;
        game.entry_price = 0;
        game.price = START_PRICE_CENTS;
        game.tick = 0;
        game.round_start = now;
        game.round_active = true;
        msg!("Round started at {} for {}", now, game.player);
        Ok(())
    }

    /// Advance the simulated market by one tick. The move is a deterministic
    /// pseudo-random walk in [-0.80%, +0.80%] mixed from the ER slot, the
    /// clock, the tick counter and the current price — every tick is its own
    /// gasless ER transaction, so the whole price path is provable on-chain.
    pub fn tick(ctx: Context<Play>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(game.player == ctx.accounts.player.key(), CandleBlitzError::NotPlayer);
        require_round_live(game)?;
        advance_price(game)?;
        Ok(())
    }

    /// Open a LONG (+1) or SHORT (-1) paper position at the current price.
    /// The market ticks first, so you can never trade on a stale price.
    pub fn open_position(ctx: Context<Play>, side: i8) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(game.player == ctx.accounts.player.key(), CandleBlitzError::NotPlayer);
        require_round_live(game)?;
        require!(side == 1 || side == -1, CandleBlitzError::BadSide);
        require!(game.position == 0, CandleBlitzError::PositionOpen);
        require!(game.balance > 0, CandleBlitzError::Broke);
        advance_price(game)?;
        game.position = side;
        game.entry_price = game.price;
        msg!(
            "{} opened at {} cents (tick {})",
            if side > 0 { "LONG" } else { "SHORT" },
            game.entry_price,
            game.tick
        );
        Ok(())
    }

    /// Close the open position. The market ticks first, then paper PnL is
    /// settled into the balance: PnL = side * NOTIONAL * (exit-entry)/entry.
    pub fn close_position(ctx: Context<Play>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(game.player == ctx.accounts.player.key(), CandleBlitzError::NotPlayer);
        require_round_live(game)?;
        require!(game.position != 0, CandleBlitzError::NoPosition);
        advance_price(game)?;
        let pnl = settle(game)?;
        msg!(
            "Position closed at {} cents, PnL {} credits, balance {}",
            game.price,
            pnl,
            game.balance
        );
        Ok(())
    }

    /// End the round: auto-close any open position at the current price,
    /// record the best round PnL, then commit + undelegate the account back
    /// to the Solana base layer in one ER transaction.
    pub fn finish_round(ctx: Context<FinishRound>) -> Result<()> {
        let game = &mut ctx.accounts.game;
        require!(game.player == ctx.accounts.payer.key(), CandleBlitzError::NotPlayer);
        require!(game.round_active, CandleBlitzError::RoundNotActive);
        if game.position != 0 {
            settle(game)?;
        }
        let pnl = game.balance - START_BALANCE;
        if pnl > game.best_pnl {
            game.best_pnl = pnl;
        }
        game.round_active = false;
        msg!(
            "Round finished: balance {} (PnL {}), {} trades, {} wins, best PnL {}",
            game.balance,
            pnl,
            game.trades,
            game.wins,
            game.best_pnl
        );
        // Serialize the updated account, then commit + undelegate.
        game.exit(&crate::ID)?;
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.game.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }

    /// Delegate the trader account to the Ephemeral Rollup.
    /// Pass the target validator as the first remaining account to pin a region.
    pub fn delegate(ctx: Context<DelegateInput>) -> Result<()> {
        ctx.accounts.delegate_pda(
            &ctx.accounts.payer,
            &[GAME_SEED, ctx.accounts.payer.key().as_ref()],
            DelegateConfig {
                validator: ctx.remaining_accounts.first().map(|acc| acc.key()),
                ..Default::default()
            },
        )?;
        Ok(())
    }

    /// Undelegate without finalizing (cleanup path).
    pub fn undelegate(ctx: Context<FinishRound>) -> Result<()> {
        MagicIntentBundleBuilder::new(
            ctx.accounts.payer.to_account_info(),
            ctx.accounts.magic_context.to_account_info(),
            ctx.accounts.magic_program.to_account_info(),
        )
        .commit_and_undelegate(&[ctx.accounts.game.to_account_info()])
        .build_and_invoke()?;
        Ok(())
    }
}

/// Round must be active and inside the 60-second window (chain clock).
fn require_round_live(game: &Game) -> Result<()> {
    require!(game.round_active, CandleBlitzError::RoundNotActive);
    let now = Clock::get()?.unix_timestamp;
    require!(
        now < game.round_start + ROUND_SECONDS,
        CandleBlitzError::RoundOver
    );
    Ok(())
}

/// One step of the on-chain price walk. SplitMix64-style mixing of slot,
/// timestamp, tick and price gives a move in [-80, +80] basis points.
fn advance_price(game: &mut Game) -> Result<()> {
    let clock = Clock::get()?;
    game.tick = game.tick.checked_add(1).ok_or(CandleBlitzError::Overflow)?;
    let mut z = clock
        .slot
        .wrapping_mul(0x9E37_79B9_7F4A_7C15)
        ^ (clock.unix_timestamp as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9)
        ^ game.tick.wrapping_mul(0x94D0_49BB_1331_11EB)
        ^ game.price.wrapping_mul(0x2545_F491_4F6C_DD1D);
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^= z >> 31;
    let delta_bps: i64 = (z % 161) as i64 - 80;
    let delta = (game.price as i64).saturating_mul(delta_bps) / 10_000;
    let next = (game.price as i64).saturating_add(delta);
    game.price = if next < MIN_PRICE_CENTS as i64 {
        MIN_PRICE_CENTS
    } else {
        next as u64
    };
    Ok(())
}

/// Settle the open position at the current price into the paper balance.
/// Returns the realized PnL in credits. Losses are capped at the balance.
fn settle(game: &mut Game) -> Result<i64> {
    let entry = game.entry_price as i64;
    require!(entry > 0, CandleBlitzError::NoPosition);
    let diff = game.price as i64 - entry;
    let mut pnl = (game.position as i64)
        .checked_mul(NOTIONAL)
        .and_then(|n| n.checked_mul(diff))
        .ok_or(CandleBlitzError::Overflow)?
        / entry;
    if pnl < -game.balance {
        pnl = -game.balance; // liquidation floor: balance never goes negative
    }
    game.balance += pnl;
    game.trades = game.trades.checked_add(1).ok_or(CandleBlitzError::Overflow)?;
    if pnl > 0 {
        game.wins = game.wins.checked_add(1).ok_or(CandleBlitzError::Overflow)?;
    }
    game.position = 0;
    game.entry_price = 0;
    Ok(pnl)
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(
        init_if_needed,
        payer = player,
        space = 8 + 32 + 8 + 8 + 8 + 8 + 1 + 8 + 8 + 8 + 8 + 1 + 1,
        seeds = [GAME_SEED, player.key().as_ref()],
        bump
    )]
    pub game: Account<'info, Game>,
    #[account(mut)]
    pub player: Signer<'info>,
    pub system_program: Program<'info, System>,
}

/// Playing a round: start_round / tick / open_position / close_position.
#[derive(Accounts)]
pub struct Play<'info> {
    #[account(mut, seeds = [GAME_SEED, player.key().as_ref()], bump = game.bump)]
    pub game: Account<'info, Game>,
    pub player: Signer<'info>,
}

/// Finish / undelegate: needs the MagicBlock commit accounts.
#[commit]
#[derive(Accounts)]
pub struct FinishRound<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(mut, seeds = [GAME_SEED, payer.key().as_ref()], bump = game.bump)]
    pub game: Account<'info, Game>,
}

/// Add delegate function to the context.
#[delegate]
#[derive(Accounts)]
pub struct DelegateInput<'info> {
    pub payer: Signer<'info>,
    /// CHECK: the trader PDA to delegate.
    #[account(mut, del)]
    pub pda: UncheckedAccount<'info>,
}

#[account]
pub struct Game {
    pub player: Pubkey,
    /// Paper credits (starts at 10,000 each round).
    pub balance: i64,
    /// Best round PnL ever committed (credits).
    pub best_pnl: i64,
    pub trades: u64,
    pub wins: u64,
    /// -1 short, 0 flat, +1 long.
    pub position: i8,
    /// Entry price in cents (0 when flat).
    pub entry_price: u64,
    /// Current simulated price in cents.
    pub price: u64,
    pub tick: u64,
    pub round_start: i64,
    pub round_active: bool,
    pub bump: u8,
}

#[error_code]
pub enum CandleBlitzError {
    #[msg("Only the trader who owns this account can play")]
    NotPlayer,
    #[msg("No round is active — press Start round first")]
    RoundNotActive,
    #[msg("The 60-second round is over")]
    RoundOver,
    #[msg("Side must be +1 (LONG) or -1 (SHORT)")]
    BadSide,
    #[msg("A position is already open — close it first")]
    PositionOpen,
    #[msg("No position is open")]
    NoPosition,
    #[msg("Paper balance is gone — start a new round")]
    Broke,
    #[msg("Arithmetic overflow")]
    Overflow,
}
