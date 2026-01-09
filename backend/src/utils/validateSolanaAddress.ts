import bs58 from 'bs58';

export function validateSolanaAddress(address: string): boolean {
  try {
    // Solana addresses are base58 encoded and typically 32-44 characters
    if (!address || address.length < 32 || address.length > 44) {
      return false;
    }

    // Decode to verify it's valid base58
    const decoded = bs58.decode(address);
    
    // Solana addresses are 32 bytes when decoded
    return decoded.length === 32;
  } catch (error) {
    return false;
  }
}

