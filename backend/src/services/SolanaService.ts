import { Connection, Keypair, PublicKey, Transaction, SystemProgram, LAMPORTS_PER_SOL, sendAndConfirmTransaction } from '@solana/web3.js';
import bs58 from 'bs58';

export class SolanaService {
  private connection: Connection;
  private distributorKeypair: Keypair;

  constructor() {
    const network = process.env.SOLANA_NETWORK || 'devnet';
    const heliusApiKey = process.env.HELIUS_API_KEY;
    
    // Use Helius RPC endpoint
    const rpcUrl = heliusApiKey
      ? `https://rpc.helius.xyz/?api-key=${heliusApiKey}`
      : network === 'devnet'
      ? 'https://api.devnet.solana.com'
      : 'https://api.mainnet-beta.solana.com';

    this.connection = new Connection(rpcUrl, 'confirmed');

    // Load distributor wallet from private key
    const privateKey = process.env.SOLANA_PRIVATE_KEY;
    if (!privateKey) {
      throw new Error('SOLANA_PRIVATE_KEY environment variable is required');
    }

    try {
      // Private key can be base58 string or array
      const privateKeyBytes = bs58.decode(privateKey);
      this.distributorKeypair = Keypair.fromSecretKey(privateKeyBytes);
    } catch (error) {
      // Try as array format if base58 fails
      try {
        const privateKeyArray = JSON.parse(privateKey);
        this.distributorKeypair = Keypair.fromSecretKey(Uint8Array.from(privateKeyArray));
      } catch (e) {
        throw new Error('Invalid SOLANA_PRIVATE_KEY format. Must be base58 string or JSON array.');
      }
    }
  }

  /**
   * Get distributor wallet address
   */
  getDistributorAddress(): string {
    return this.distributorKeypair.publicKey.toBase58();
  }

  /**
   * Get balance of distributor wallet
   */
  async getBalance(): Promise<number> {
    try {
      const balance = await this.connection.getBalance(this.distributorKeypair.publicKey);
      return balance / LAMPORTS_PER_SOL;
    } catch (error) {
      console.error('Error getting balance:', error);
      throw error;
    }
  }

  /**
   * Send SOL to a recipient
   */
  async sendSOL(toAddress: string, amountSOL: number): Promise<string> {
    try {
      const recipientPubkey = new PublicKey(toAddress);
      
      // Validate amount
      if (amountSOL <= 0) {
        throw new Error('Amount must be greater than 0');
      }

      const amountLamports = amountSOL * LAMPORTS_PER_SOL;

      // Check balance
      const balance = await this.getBalance();
      if (balance < amountSOL + 0.001) { // Add small buffer for fees
        throw new Error(`Insufficient balance. Have: ${balance} SOL, Need: ${amountSOL} SOL`);
      }

      // Create transaction
      const transaction = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: this.distributorKeypair.publicKey,
          toPubkey: recipientPubkey,
          lamports: amountLamports,
        })
      );

      // Get recent blockhash
      const { blockhash } = await this.connection.getLatestBlockhash();
      transaction.recentBlockhash = blockhash;
      transaction.feePayer = this.distributorKeypair.publicKey;

      // Sign and send transaction
      const signature = await sendAndConfirmTransaction(
        this.connection,
        transaction,
        [this.distributorKeypair],
        {
          commitment: 'confirmed',
        }
      );

      return signature;
    } catch (error) {
      console.error('Error sending SOL:', error);
      throw error;
    }
  }

  /**
   * Generate Solscan URL for transaction
   */
  generateSolscanURL(signature: string): string {
    const network = process.env.SOLANA_NETWORK || 'devnet';
    const subdomain = network === 'mainnet' ? 'solscan.io' : 'solscan.io';
    return `https://${subdomain}/tx/${signature}?cluster=${network === 'mainnet' ? 'mainnet' : 'devnet'}`;
  }

  /**
   * Verify transaction signature
   */
  async verifyTransaction(signature: string): Promise<boolean> {
    try {
      const transaction = await this.connection.getTransaction(signature, {
        commitment: 'confirmed',
      });
      return transaction !== null;
    } catch (error) {
      console.error('Error verifying transaction:', error);
      return false;
    }
  }

  /**
   * Validate Solana address format
   */
  static validateAddress(address: string): boolean {
    try {
      new PublicKey(address);
      return true;
    } catch {
      return false;
    }
  }
}

// Lazy singleton instance
let solanaServiceInstance: SolanaService | null = null;

export function getSolanaService(): SolanaService {
  if (!solanaServiceInstance) {
    // Only create if SOLANA_PRIVATE_KEY is set, otherwise throw when actually used
    if (!process.env.SOLANA_PRIVATE_KEY) {
      throw new Error('SOLANA_PRIVATE_KEY environment variable is required for Solana operations');
    }
    solanaServiceInstance = new SolanaService();
  }
  return solanaServiceInstance;
}

// For backwards compatibility, export as getter with lazy initialization
export const solanaService = {
  getDistributorAddress: () => getSolanaService().getDistributorAddress(),
  getBalance: async () => getSolanaService().getBalance(),
  sendSOL: async (toAddress: string, amountSOL: number) => getSolanaService().sendSOL(toAddress, amountSOL),
  generateSolscanURL: (signature: string) => getSolanaService().generateSolscanURL(signature),
  verifyTransaction: async (signature: string) => getSolanaService().verifyTransaction(signature),
};

