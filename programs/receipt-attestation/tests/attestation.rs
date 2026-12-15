use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use litesvm::{types::TransactionResult, LiteSVM};
use receipt_attestation::{
    accounts, instruction, AttestReceiptArgs, AttestationError, ReceiptAttestation, ID,
};
use solana_sdk::{
    clock::Clock,
    instruction::{Instruction, InstructionError},
    pubkey::Pubkey,
    signature::{Keypair, Signer},
    system_program,
    transaction::{Transaction, TransactionError},
};

const ATTESTED_AT: i64 = 1_768_000_000;

fn setup() -> (LiteSVM, Keypair, AttestReceiptArgs) {
    let mut svm = LiteSVM::new();
    svm.add_program_from_file(
        ID,
        concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../target/deploy/receipt_attestation.so"
        ),
    )
    .unwrap();
    svm.set_sysvar(&Clock {
        unix_timestamp: ATTESTED_AT,
        ..Clock::default()
    });
    let attestor = Keypair::new();
    svm.airdrop(&attestor.pubkey(), 100_000_000).unwrap();
    let args = AttestReceiptArgs {
        order: Pubkey::new_unique(),
        receipt_hash: [71; 32],
        fills_count: 11,
        total_in_amount: 10_000_000_000,
        total_out_amount: 28_000_000_000,
        lump_sum_delta_bps: -147,
        coingecko_timestamp: ATTESTED_AT - 3600,
    };
    (svm, attestor, args)
}

fn address(order: Pubkey, attestor: Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[b"receipt", order.as_ref(), attestor.as_ref()], &ID)
}

fn attest(svm: &mut LiteSVM, attestor: &Keypair, args: AttestReceiptArgs) -> TransactionResult {
    let ix = Instruction {
        program_id: ID,
        accounts: accounts::AttestReceipt {
            attestation: address(args.order, attestor.pubkey()).0,
            attestor: attestor.pubkey(),
            system_program: system_program::ID,
        }
        .to_account_metas(None),
        data: instruction::AttestReceipt { args }.data(),
    };
    svm.send_transaction(Transaction::new_signed_with_payer(
        &[ix],
        Some(&attestor.pubkey()),
        &[attestor],
        svm.latest_blockhash(),
    ))
}

#[test]
fn records_receipt_fields() {
    let (mut svm, attestor, args) = setup();
    let (pda, bump) = address(args.order, attestor.pubkey());
    attest(&mut svm, &attestor, args.clone()).unwrap();

    let account = svm.get_account(&pda).unwrap();
    assert_eq!(account.owner, ID);
    let receipt = ReceiptAttestation::try_deserialize(&mut account.data.as_slice()).unwrap();
    assert_eq!(receipt.order, args.order);
    assert_eq!(receipt.attestor, attestor.pubkey());
    assert_eq!(receipt.receipt_hash, args.receipt_hash);
    assert_eq!(receipt.fills_count, args.fills_count);
    assert_eq!(receipt.total_in_amount, args.total_in_amount);
    assert_eq!(receipt.total_out_amount, args.total_out_amount);
    assert_eq!(receipt.lump_sum_delta_bps, args.lump_sum_delta_bps);
    assert_eq!(receipt.coingecko_timestamp, args.coingecko_timestamp);
    assert_eq!(receipt.attested_at, ATTESTED_AT);
    assert_eq!(receipt.bump, bump);
}

#[test]
fn a_second_attestation_by_the_same_signer_cannot_replace_it() {
    let (mut svm, attestor, mut args) = setup();
    let (pda, _) = address(args.order, attestor.pubkey());
    attest(&mut svm, &attestor, args.clone()).unwrap();
    let original = svm.get_account(&pda).unwrap();

    args.receipt_hash[0] ^= 1;
    let failure = attest(&mut svm, &attestor, args).unwrap_err();
    assert_eq!(
        failure.err,
        TransactionError::InstructionError(0, InstructionError::Custom(0))
    );
    assert_eq!(svm.get_account(&pda).unwrap(), original);
}

#[test]
fn different_signers_can_attest_to_the_same_order() {
    let (mut svm, attestor, args) = setup();
    let other = Keypair::new();
    svm.airdrop(&other.pubkey(), 100_000_000).unwrap();
    attest(&mut svm, &attestor, args.clone()).unwrap();
    attest(&mut svm, &other, args.clone()).unwrap();

    for signer in [attestor.pubkey(), other.pubkey()] {
        let account = svm.get_account(&address(args.order, signer).0).unwrap();
        let receipt = ReceiptAttestation::try_deserialize(&mut account.data.as_slice()).unwrap();
        assert_eq!(receipt.attestor, signer);
        assert_eq!(receipt.order, args.order);
    }
}

#[test]
fn rejects_invalid_receipts_without_creating_an_account() {
    let (mut svm, attestor, valid) = setup();
    let invalid = [
        (
            AttestReceiptArgs {
                order: Pubkey::default(),
                ..valid.clone()
            },
            AttestationError::InvalidOrder,
        ),
        (
            AttestReceiptArgs {
                receipt_hash: [0; 32],
                ..valid.clone()
            },
            AttestationError::EmptyReceiptHash,
        ),
        (
            AttestReceiptArgs {
                fills_count: 0,
                ..valid.clone()
            },
            AttestationError::ZeroFills,
        ),
        (
            AttestReceiptArgs {
                total_in_amount: 0,
                ..valid.clone()
            },
            AttestationError::ZeroInputAmount,
        ),
        (
            AttestReceiptArgs {
                coingecko_timestamp: 0,
                ..valid.clone()
            },
            AttestationError::InvalidCoinGeckoTimestamp,
        ),
        (
            AttestReceiptArgs {
                coingecko_timestamp: -1,
                ..valid
            },
            AttestationError::InvalidCoinGeckoTimestamp,
        ),
    ];
    for (args, error) in invalid {
        let (pda, _) = address(args.order, attestor.pubkey());
        let failure = attest(&mut svm, &attestor, args).unwrap_err();
        assert_eq!(
            failure.err,
            TransactionError::InstructionError(0, InstructionError::Custom(error.into()))
        );
        assert!(svm.get_account(&pda).is_none());
    }
}
