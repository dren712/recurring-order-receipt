use anchor_lang::prelude::*;

declare_id!("3C89nsHDZRJoWEdBsfpCydkCsdb5sFxbWtmX5wFfYezU");

#[program]
pub mod receipt_attestation {
    use super::*;

    pub fn attest_receipt(ctx: Context<AttestReceipt>, args: AttestReceiptArgs) -> Result<()> {
        require!(
            args.order != Pubkey::default(),
            AttestationError::InvalidOrder
        );
        require!(
            args.receipt_hash != [0; 32],
            AttestationError::EmptyReceiptHash
        );
        require!(args.fills_count > 0, AttestationError::ZeroFills);
        require!(args.total_in_amount > 0, AttestationError::ZeroInputAmount);
        require!(
            args.coingecko_timestamp > 0,
            AttestationError::InvalidCoinGeckoTimestamp
        );

        let attestation = &mut ctx.accounts.attestation;
        attestation.set_inner(ReceiptAttestation {
            order: args.order,
            attestor: ctx.accounts.attestor.key(),
            receipt_hash: args.receipt_hash,
            fills_count: args.fills_count,
            total_in_amount: args.total_in_amount,
            total_out_amount: args.total_out_amount,
            lump_sum_delta_bps: args.lump_sum_delta_bps,
            coingecko_timestamp: args.coingecko_timestamp,
            attested_at: Clock::get()?.unix_timestamp,
            bump: ctx.bumps.attestation,
        });

        emit!(ReceiptAttested {
            order: attestation.order,
            attestor: attestation.attestor,
            attestation: attestation.key(),
            receipt_hash: attestation.receipt_hash,
            attested_at: attestation.attested_at,
        });

        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct AttestReceiptArgs {
    pub order: Pubkey,
    pub receipt_hash: [u8; 32],
    pub fills_count: u32,
    pub total_in_amount: u64,
    pub total_out_amount: u64,
    pub lump_sum_delta_bps: i32,
    pub coingecko_timestamp: i64,
}

#[derive(Accounts)]
#[instruction(args: AttestReceiptArgs)]
pub struct AttestReceipt<'info> {
    #[account(
        init,
        payer = attestor,
        space = ReceiptAttestation::DISCRIMINATOR.len() + ReceiptAttestation::INIT_SPACE,
        seeds = [b"receipt", args.order.as_ref(), attestor.key().as_ref()],
        bump,
    )]
    pub attestation: Account<'info, ReceiptAttestation>,
    #[account(mut)]
    pub attestor: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct ReceiptAttestation {
    pub order: Pubkey,
    pub attestor: Pubkey,
    pub receipt_hash: [u8; 32],
    pub fills_count: u32,
    pub total_in_amount: u64,
    pub total_out_amount: u64,
    pub lump_sum_delta_bps: i32,
    pub coingecko_timestamp: i64,
    pub attested_at: i64,
    pub bump: u8,
}

#[event]
pub struct ReceiptAttested {
    pub order: Pubkey,
    pub attestor: Pubkey,
    pub attestation: Pubkey,
    pub receipt_hash: [u8; 32],
    pub attested_at: i64,
}

#[error_code]
pub enum AttestationError {
    #[msg("Order cannot be the default public key")]
    InvalidOrder,
    #[msg("Receipt hash cannot be zero")]
    EmptyReceiptHash,
    #[msg("Receipt must contain a fill")]
    ZeroFills,
    #[msg("Total input amount must be positive")]
    ZeroInputAmount,
    #[msg("CoinGecko timestamp must be positive")]
    InvalidCoinGeckoTimestamp,
}
