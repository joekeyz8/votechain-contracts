/**
 * relayerService.ts — Prototype gasless-voting relayer (issue #697)
 *
 * Scope
 * -----
 * This service is an exploration prototype for a gasless voting path. A voter
 * signs a vote payload locally (off-chain, no gas required). A relayer then
 * wraps that signed payload in a Stellar fee-bump transaction, pays the network
 * fee from the relayer's own account, and submits it on the voter's behalf.
 *
 * Trust model (summary — see docs/gasless-voting.md for the full write-up)
 * ------------------------------------------------------------------------
 * - The relayer NEVER sees the voter's secret key. It only receives a signed
 *   payload (signature + public key + vote data).
 * - The relayer cannot alter the vote: any change to the inner transaction
 *   invalidates the voter's signature.
 * - The relayer CAN censor (refuse to submit) and CAN observe vote intent
 *   before it lands on-chain. Relayers should therefore be treated as
 *   untrusted-but-accountable infrastructure; voters should be able to fall
 *   back to submitting their own transaction.
 * - Fee-bump transactions let the relayer pay fees without holding the
 *   voter's funds, but the relayer's own account must stay funded.
 * - Replay protection: the inner transaction carries a sequence number and
 *   the network passphrase is bound into the signature. Relayers must reject
 *   payloads whose sequence number is not the voter's current sequence.
 *
 * Required environment variables
 * ------------------------------
 *   RELAYER_SECRET_KEY   Secret key (S...) of the relayer account that pays
 *                        the fee-bump. Never commit this value; load it from
 *                        a secret manager in any non-local environment.
 *   RPC_URL              Horizon or Soroban RPC endpoint used to submit the
 *                        fee-bump transaction (e.g. https://horizon-testnet.stellar.org).
 *   NETWORK_PASSPHRASE   Stellar network passphrase the vote is bound to
 *                        (e.g. "Test SDF Network ; September 2015").
 *   RELAYER_FEE_MAX      Optional. Maximum fee (in stroops) the relayer will
 *                        pay per submission. Defaults to 100_000.
 *
 * Usage
 * -----
 *   import { RelayerService } from './relayerService';
 *
 *   const relayer = RelayerService.fromEnv();
 *   const result = await relayer.submitVote({
 *     voterPublicKey: 'G...',
 *     signedVoteXdr: 'AAAA...', // voter-signed inner transaction envelope
 *   });
 *   console.log(result.hash);
 *
 * CLI (prototype):
 *   RELAYER_SECRET_KEY=... RPC_URL=... NETWORK_PASSPHRASE=... \
 *     npx ts-node backend/src/services/relayerService.ts <signedVoteXdr>
 */

import {
  FeeBumpTransaction,
  Keypair,
  Networks,
  Transaction,
  TransactionBuilder,
  Horizon,
} from '@stellar/stellar-sdk';

/** Default cap on the fee the relayer is willing to pay, in stroops. */
const DEFAULT_MAX_FEE_STROOPS = 100_000;

/** Shape of a vote payload handed to the relayer by a voter. */
export interface SignedVotePayload {
  /** Voter's public key (G...). Used for validation and logging only. */
  voterPublicKey: string;
  /**
   * Base64-encoded XDR of the voter-signed inner transaction envelope.
   * The inner transaction must already be signed by the voter.
   */
  signedVoteXdr: string;
}

/** Result returned after a successful relayer submission. */
export interface RelayerSubmissionResult {
  /** Transaction hash of the submitted fee-bump transaction. */
  hash: string;
  /** Ledger the transaction was included in, if available. */
  ledger?: number;
  /** Fee paid by the relayer, in stroops. */
  feePaid: string;
  /** Whether the submission was accepted by the network. */
  successful: boolean;
}

/** Configuration for the relayer service. */
export interface RelayerConfig {
  relayerSecretKey: string;
  rpcUrl: string;
  networkPassphrase: string;
  maxFeeStroops?: number;
}

/**
 * Prototype relayer service that submits voter-signed vote transactions on
 * the voter's behalf using Stellar fee-bump transactions.
 */
export class RelayerService {
  private readonly relayerKeypair: Keypair;
  private readonly server: Horizon.Server;
  private readonly networkPassphrase: string;
  private readonly maxFeeStroops: number;

  constructor(config: RelayerConfig) {
    if (!config.relayerSecretKey) {
      throw new Error('RelayerService: relayerSecretKey is required');
    }
    if (!config.rpcUrl) {
      throw new Error('RelayerService: rpcUrl is required');
    }
    if (!config.networkPassphrase) {
      throw new Error('RelayerService: networkPassphrase is required');
    }

    this.relayerKeypair = Keypair.fromSecret(config.relayerSecretKey);
    this.server = new Horizon.Server(config.rpcUrl);
    this.networkPassphrase = config.networkPassphrase;
    this.maxFeeStroops = config.maxFeeStroops ?? DEFAULT_MAX_FEE_STROOPS;
  }

  /**
   * Build a RelayerService from environment variables.
   *
   * Reads RELAYER_SECRET_KEY, RPC_URL, NETWORK_PASSPHRASE and the optional
   * RELAYER_FEE_MAX. Throws if a required variable is missing.
   */
  static fromEnv(env: NodeJS.ProcessEnv = process.env): RelayerService {
    const relayerSecretKey = env.RELAYER_SECRET_KEY;
    const rpcUrl = env.RPC_URL;
    const networkPassphrase = env.NETWORK_PASSPHRASE;
    const maxFeeRaw = env.RELAYER_FEE_MAX;

    if (!relayerSecretKey) {
      throw new Error('Missing required env var: RELAYER_SECRET_KEY');
    }
    if (!rpcUrl) {
      throw new Error('Missing required env var: RPC_URL');
    }
    if (!networkPassphrase) {
      throw new Error('Missing required env var: NETWORK_PASSPHRASE');
    }

    let maxFeeStroops: number | undefined;
    if (maxFeeRaw) {
      const parsed = Number(maxFeeRaw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error('RELAYER_FEE_MAX must be a positive number of stroops');
      }
      maxFeeStroops = parsed;
    }

    return new RelayerService({
      relayerSecretKey,
      rpcUrl,
      networkPassphrase,
      maxFeeStroops,
    });
  }

  /** Public key of the relayer account paying the fees. */
  get relayerPublicKey(): string {
    return this.relayerKeypair.publicKey();
  }

  /**
   * Submit a voter-signed vote payload on the voter's behalf.
   *
   * Steps:
   *  1. Decode and validate the voter-signed inner transaction.
   *  2. Verify the inner transaction is signed by the claimed voter.
   *  3. Wrap it in a fee-bump transaction paid for by the relayer.
   *  4. Sign the fee-bump with the relayer key and submit it.
   */
  async submitVote(
    payload: SignedVotePayload,
  ): Promise<RelayerSubmissionResult> {
    const { voterPublicKey, signedVoteXdr } = payload;

    if (!voterPublicKey || !signedVoteXdr) {
      throw new Error('submitVote: voterPublicKey and signedVoteXdr are required');
    }

    // 1. Decode the inner transaction envelope.
    let innerTx: Transaction;
    try {
      innerTx = TransactionBuilder.fromXDR(
        signedVoteXdr,
        this.networkPassphrase,
      ) as Transaction;
    } catch (err) {
      throw new Error(
        `submitVote: failed to decode signedVoteXdr: ${(err as Error).message}`,
      );
    }

    if (!(innerTx instanceof Transaction)) {
      throw new Error(
        'submitVote: signedVoteXdr must be a regular Transaction, not a FeeBumpTransaction',
      );
    }

    // 2. Verify the inner transaction is signed by the claimed voter.
    if (!this.isSignedBy(innerTx, voterPublicKey)) {
      throw new Error(
        'submitVote: inner transaction is not signed by the claimed voter',
      );
    }

    // 3. Wrap in a fee-bump transaction paid for by the relayer.
    const feeBump = this.buildFeeBump(innerTx);

    // 4. Submit.
    const response = await this.server.submitTransaction(feeBump);

    return {
      hash: response.hash,
      ledger: response.ledger_attr,
      feePaid: feeBump.fee,
      successful: response.successful,
    };
  }

  /**
   * Wrap a voter-signed inner transaction in a fee-bump transaction whose
   * fee source is the relayer account.
   */
  private buildFeeBump(innerTx: Transaction): FeeBumpTransaction {
    const baseFee = BigInt(innerTx.fee);
    const maxFee = BigInt(this.maxFeeStroops);
    const fee = baseFee > maxFee ? maxFee : baseFee;

    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      this.relayerKeypair,
      fee.toString(),
      innerTx,
      this.networkPassphrase,
    );

    feeBump.sign(this.relayerKeypair);
    return feeBump;
  }

  /**
   * Check whether a transaction carries a valid signature from the given
   * public key.
   */
  private isSignedBy(tx: Transaction, publicKey: string): boolean {
    try {
      const keypair = Keypair.fromPublicKey(publicKey);
      return tx.signatures.some((sig) => {
        try {
          return keypair.verify(tx.hash(), sig.signature());
        } catch {
          return false;
        }
      });
    } catch {
      return false;
    }
  }
}

/**
 * Resolve the network passphrase constant for a named network. Exposed as a
 * convenience for callers that do not want to hard-code the passphrase.
 */
export function networkPassphraseFor(
  network: 'public' | 'testnet' | 'futurenet',
): string {
  switch (network) {
    case 'public':
      return Networks.PUBLIC;
    case 'testnet':
      return Networks.TESTNET;
    case 'futurenet':
      return Networks.FUTURENET;
    default:
      throw new Error(`Unknown network: ${network}`);
  }
}

/**
 * Minimal CLI entry point for the prototype.
 *
 * Usage:
 *   RELAYER_SECRET_KEY=... RPC_URL=... NETWORK_PASSPHRASE=... \
 *     npx ts-node backend/src/services/relayerService.ts <signedVoteXdr> <voterPublicKey>
 */
async function main(): Promise<void> {
  const [, , signedVoteXdr, voterPublicKey] = process.argv;

  if (!signedVoteXdr || !voterPublicKey) {
    console.error(
      'Usage: relayerService.ts <signedVoteXdr> <voterPublicKey>\n' +
        'Required env vars: RELAYER_SECRET_KEY, RPC_URL, NETWORK_PASSPHRASE',
    );
    process.exit(1);
  }

  const relayer = RelayerService.fromEnv();
  const result = await relayer.submitVote({ voterPublicKey, signedVoteXdr });
  console.log(JSON.stringify(result, null, 2));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}