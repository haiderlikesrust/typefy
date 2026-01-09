# typefy - Typing Speed Rewards Game

A full-stack typing speed rewards game where users compete every 5 minutes to win SOL rewards based on their typing speed (WPM) and accuracy.

## Features

- **Automatic Game Scheduling**: Games start every 5 minutes automatically
- **AI-Generated Paragraphs**: Unique paragraphs generated using OpenAI for each game
- **Real-time Typing Interface**: Character-by-character validation with visual feedback (green/red)
- **Live Statistics**: Real-time WPM, accuracy, words typed, and error tracking
- **Anti-Cheating System**: 
  - Copy-paste detection
  - IP address tracking for duplicate accounts
  - Typing pattern analysis
  - Suspicious behavior flagging
- **Solana Rewards**: Automatic SOL distribution using Helius RPC
- **Proof of Rewards**: Solscan links for all reward transactions
- **Game History**: View past games and reward distributions

## Tech Stack

- **Frontend**: Next.js 14+ (App Router), React, TypeScript, TailwindCSS
- **Backend**: Express.js, TypeScript, node-cron
- **Database**: SQLite (sql.js - pure JavaScript, no native compilation)
- **Blockchain**: Solana (@solana/web3.js), Helius RPC
- **AI**: OpenAI API

## Prerequisites

- Node.js 18+ and npm
- OpenAI API key
- Helius API key (for Solana RPC)
- Solana wallet private key (for reward distribution)
- Windows build tools (for better-sqlite3 native compilation)

## Installation

### 1. Clone and Install Dependencies

```bash
# Install root dependencies
npm install

# Install frontend dependencies
cd frontend
npm install
cd ..

# Install backend dependencies
cd backend
npm install
cd ..
```

**Note**: If `better-sqlite3` fails to compile on Windows, you may need to:
- Install Visual Studio Build Tools
- Install Python 3.x
- Run `npm install --build-from-source better-sqlite3`

### 2. Environment Variables

#### Backend (.env file in `backend/` directory)

Create `backend/.env`:

```env
OPENAI_API_KEY=your_openai_api_key_here
HELIUS_API_KEY=your_helius_api_key_here
SOLANA_PRIVATE_KEY=your_solana_private_key_base58_or_json_array
SOLANA_NETWORK=devnet
PRIZE_POOL_SOL=1.0
PORT=3001
FRONTEND_URL=http://localhost:3000
ADMIN_SECRET=your_admin_secret_here
```

#### Frontend (.env.local file in `frontend/` directory)

Create `frontend/.env.local`:

```env
NEXT_PUBLIC_API_URL=http://localhost:3001
```

### 3. Database Setup

The database will be automatically created and initialized when you start the backend server. The database file will be created at `backend/database/game.db`.

## Running the Application

### Development Mode

#### Option 1: Run Both Servers Separately

Terminal 1 (Backend):
```bash
cd backend
npm run dev
```

Terminal 2 (Frontend):
```bash
cd frontend
npm run dev
```

#### Option 2: Run Both Together (from root)

```bash
npm run dev
```

The application will be available at:
- Frontend: http://localhost:3000
- Backend API: http://localhost:3001

## Usage

1. **Start the Backend**: The backend will automatically initialize the database and start scheduling games every 5 minutes.
2. **Open Frontend**: Navigate to http://localhost:3000
3. **Join a Game**: 
   - Enter your Solana wallet address
   - Click "Join Game" when a game is active
4. **Type the Paragraph**: 
   - Start typing the displayed paragraph
   - Watch your real-time stats (WPM, accuracy, etc.)
   - Characters turn green (correct) or red (incorrect)
5. **Submit Results**: 
   - Results are automatically submitted when you finish or when time runs out
   - Rewards are calculated and distributed automatically
6. **View History**: 
   - Click "View Game History" to see past games
   - View reward distributions with Solscan links

## Reward Formula

Rewards are calculated using the following formula:

```
User Reward = (User WPM × User Accuracy / Sum of all (WPM × Accuracy)) × Prize Pool
```

- Only participants with ≥70% accuracy qualify
- Disqualified participants (cheating, etc.) are excluded
- Minimum reward threshold: 0.001 SOL

## Anti-Cheating Measures

The system implements multiple anti-cheating mechanisms:

1. **Paste Detection**: Monitors browser paste events
2. **IP Tracking**: Prevents multiple accounts from same IP in same game
3. **Duplicate Wallet Prevention**: One wallet per game
4. **Typing Pattern Analysis**: 
   - Detects impossibly fast typing
   - Flags consistent intervals (possible automation)
   - Monitors keystroke timing
5. **Statistics Validation**:
   - Flags impossibly high WPM (>300)
   - Flags perfect accuracy with very high speed
   - Reviews suspicious patterns

## Admin Endpoints

Admin endpoints require authentication via `Authorization: Bearer {ADMIN_SECRET}` header.

### Fund Prize Pool

```bash
POST /api/admin/fund-pool
Headers: Authorization: Bearer your_admin_secret
Body: {
  "gameId": 1,  // optional, funds current game if omitted
  "amount": 2.5  // SOL amount
}
```

## API Endpoints

### Game Endpoints

- `POST /api/game/join` - Join current active game
- `POST /api/game/submit` - Submit typing result
- `GET /api/game/current` - Get current game paragraph
- `GET /api/game/status` - Get game status and timer
- `GET /api/game/history` - Get game history with proofs
- `GET /api/rewards/:gameId` - Get rewards for specific game

### Health Check

- `GET /health` - Server health check

## Project Structure

```
keyboard-tek/
├── frontend/                 # Next.js application
│   ├── app/                  # Next.js App Router pages
│   ├── components/           # React components
│   ├── lib/                  # API client utilities
│   └── package.json
├── backend/                  # Express server
│   ├── src/
│   │   ├── routes/          # API routes
│   │   ├── models/          # Database models
│   │   ├── services/        # Business logic services
│   │   ├── middleware/      # Express middleware
│   │   └── utils/           # Utility functions
│   ├── database/            # SQLite database files
│   └── package.json
└── package.json             # Root workspace config
```

## Database Schema

- **users**: Wallet addresses, IP addresses, ban status
- **games**: Game information, paragraphs, prize pools, timestamps
- **game_participants**: Participant results (WPM, accuracy, etc.)
- **rewards**: Reward distributions with transaction signatures
- **ip_tracking**: IP address tracking for anti-cheating
- **typing_events**: Detailed typing events for analysis

## Security Considerations

- Input validation and sanitization
- Rate limiting on API endpoints
- SQL injection prevention (parameterized queries)
- CORS configuration
- Private key security (never exposed to frontend)
- IP address extraction (handles proxies)

## Troubleshooting

### Database Issues

The project uses **sql.js** which is a pure JavaScript SQLite implementation. No native compilation is required, so installation should work on all platforms without any build tools.

If you encounter any database-related issues:
- Make sure the `backend/database/` directory exists and is writable
- Check that the database file permissions are correct

### Solana Transaction Issues

- Ensure your distribution wallet has sufficient SOL
- Check network configuration (devnet vs mainnet)
- Verify Helius API key is correct
- Check transaction fees (need extra SOL for fees)

### OpenAI API Issues

- Verify API key is correct
- Check API quota/limits
- Fallback paragraphs are used if API fails

## License

MIT

## Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

