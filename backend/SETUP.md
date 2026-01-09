# Backend Setup Guide

## Environment Variables

Create a `.env` file in the `backend/` directory with the following variables:

```env
# OpenAI API Key (optional - will use fallback paragraphs if not set)
OPENAI_API_KEY=your_openai_api_key_here

# Helius API Key for Solana RPC (optional - will use public RPC if not set)
HELIUS_API_KEY=your_helius_api_key_here

# Solana Private Key (required for reward distribution)
# Format: base58 string or JSON array
SOLANA_PRIVATE_KEY=your_solana_private_key_here

# Solana Network (devnet or mainnet)
SOLANA_NETWORK=devnet

# Default Prize Pool Amount (SOL)
PRIZE_POOL_SOL=1.0

# Server Port
PORT=3001

# Frontend URL for CORS
FRONTEND_URL=http://localhost:3000

# Admin Secret (for admin endpoints)
ADMIN_SECRET=your_admin_secret_here
```

## Quick Start

1. Copy the example env file:
   ```bash
   cd backend
   cp env.example .env
   ```

2. Edit `.env` and add your keys (at minimum, you need `SOLANA_PRIVATE_KEY`)

3. Install dependencies:
   ```bash
   npm install
   ```

4. Start the server:
   ```bash
   npm run dev
   ```

## Required vs Optional

### Required for Basic Operation:
- `SOLANA_PRIVATE_KEY` - Required for reward distribution

### Optional (with fallbacks):
- `OPENAI_API_KEY` - If not set, uses pre-written paragraphs
- `HELIUS_API_KEY` - If not set, uses public Solana RPC endpoints
- `SOLANA_NETWORK` - Defaults to `devnet` if not set
- `PRIZE_POOL_SOL` - Defaults to `1.0` if not set
- `PORT` - Defaults to `3001` if not set
- `FRONTEND_URL` - Defaults to `http://localhost:3000` if not set
- `ADMIN_SECRET` - Defaults to `admin-secret-change-me` if not set

## Testing Without API Keys

You can run the server without OpenAI API key - it will use fallback paragraphs automatically.

For Solana rewards, you'll need at least `SOLANA_PRIVATE_KEY` set, but you can test the rest of the application without it initially.

