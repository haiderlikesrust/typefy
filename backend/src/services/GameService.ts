import { getDb } from '../models/database';
import { OpenAIService } from './OpenAIService';
import * as cron from 'node-cron';
import { RewardService } from './RewardService';
import { SocketService } from './SocketService';

export interface Game {
  id: number;
  paragraph_text: string;
  prize_pool_sol: number;
  join_start_time: string;
  join_end_time: string;
  start_time: string;
  end_time: string;
  status: 'joining' | 'active' | 'completed' | 'distributing' | 'cancelled';
  created_at: string;
}

// Transaction fee estimate (SOL)
const TX_FEE_PER_RECIPIENT = 0.000005;
const TX_FEE_BUFFER = 0.001; // Extra buffer for safety
const MAX_EXPECTED_WINNERS = 100;

export class GameService {
  private static currentGame: Game | null = null;
  private static gameTimer: NodeJS.Timeout | null = null;
  private static joinTimer: NodeJS.Timeout | null = null;
  
  // Join window duration (30 seconds)
  private static readonly JOIN_WINDOW_DURATION = 30 * 1000; // 30 seconds in milliseconds
  // Game duration (45 seconds for testing)
  private static readonly GAME_DURATION = 45 * 1000; // 45 seconds in milliseconds

  static initialize() {
    // Schedule new game every 2 minutes (allows time for 30s join + 45s game + reward distribution)
    // This prevents overlapping games and ensures rewards are distributed before new games start
    // Note: Games also auto-start after previous game ends, so this is a backup
    cron.schedule('*/2 * * * *', async () => {
      // Only start if no current game exists (to avoid conflicts with auto-start)
      if (!this.currentGame) {
        console.log('Cron job: Starting new game (no current game exists)');
        await this.startNewGame();
      } else {
        console.log(`Cron job: Skipping game start - current game ${this.currentGame.id} still active`);
      }
    });

    // Start first game immediately
    this.startNewGame();
  }

  /**
   * Get dynamic prize pool based on wallet balance
   */
  static async getDynamicPrizePool(): Promise<number> {
    try {
      // Try to get actual wallet balance
      if (process.env.SOLANA_PRIVATE_KEY) {
        const { getSolanaService } = await import('./SolanaService');
        const solanaService = getSolanaService();
        const balance = await solanaService.getBalance();
        
        console.log(`Wallet balance: ${balance} SOL`);
        
        // Reserve fees for max expected winners + buffer
        const reservedForFees = (TX_FEE_PER_RECIPIENT * MAX_EXPECTED_WINNERS) + TX_FEE_BUFFER;
        console.log(`Reserved for fees: ${reservedForFees} SOL`);
        
        const availablePrizePool = Math.max(0, balance - reservedForFees);
        console.log(`Available prize pool: ${availablePrizePool} SOL`);
        
        // Round to 4 decimal places
        const roundedPool = Math.floor(availablePrizePool * 10000) / 10000;
        return roundedPool;
      }
    } catch (error: any) {
      console.warn('Could not get wallet balance for prize pool:', error);
      console.warn('Error message:', error?.message);
      console.warn('Error stack:', error?.stack);
    }
    
    // Fallback to env variable or default
    const fallbackPool = parseFloat(process.env.PRIZE_POOL_SOL || '1.0');
    console.log(`Using fallback prize pool: ${fallbackPool} SOL`);
    return fallbackPool;
  }

  static async startNewGame(): Promise<Game> {
    // End previous game if still active
    if (this.currentGame && (this.currentGame.status === 'active' || this.currentGame.status === 'joining')) {
      await this.endCurrentGame();
    }

    // Generate paragraph
    const paragraph = await OpenAIService.generateParagraph();

    // Set join window (30 seconds)
    const now = new Date();
    const joinStartTime = now;
    const joinEndTime = new Date(now.getTime() + this.JOIN_WINDOW_DURATION);

    // Set game duration (starts after join window ends)
    const gameStartTime = joinEndTime;
    const gameEndTime = new Date(gameStartTime.getTime() + this.GAME_DURATION);

    // Get dynamic prize pool based on actual wallet balance
    const prizePool = await this.getDynamicPrizePool();

    // Create game in database with 'joining' status
    const result = getDb().prepare(`
      INSERT INTO games (paragraph_text, prize_pool_sol, join_start_time, join_end_time, start_time, end_time, status)
      VALUES (?, ?, ?, ?, ?, ?, 'joining')
    `).run(
      paragraph, 
      prizePool, 
      joinStartTime.toISOString(), 
      joinEndTime.toISOString(),
      gameStartTime.toISOString(), 
      gameEndTime.toISOString()
    );
    
    const gameId = result.lastInsertRowid as number;

    // Fetch created game
    const game = getDb().prepare('SELECT * FROM games WHERE id = ?').get(gameId) as Game;

    this.currentGame = game;

    // Set timer to start game (after join window ends)
    this.joinTimer = setTimeout(async () => {
      await this.startGameAfterJoinWindow();
    }, this.JOIN_WINDOW_DURATION);

    // Set timer to end game (after join window + game duration)
    this.gameTimer = setTimeout(async () => {
      await this.endCurrentGame();
    }, this.JOIN_WINDOW_DURATION + this.GAME_DURATION);

    console.log(`Game ${gameId} created with join window: ${joinStartTime.toISOString()} - ${joinEndTime.toISOString()}`);
    console.log(`Game will start at: ${gameStartTime.toISOString()}`);
    console.log(`Prize pool: ${prizePool} SOL`);

    // Emit WebSocket event for new game started
    SocketService.emitNewGameStarted(gameId, {
      joinStartTime: joinStartTime.toISOString(),
      joinEndTime: joinEndTime.toISOString(),
      prizePool
    });

    // Emit game status update
    SocketService.emitGameStatus({
      status: 'joining',
      gameId,
      hasActiveGame: false,
      hasJoinWindow: true,
      prizePool,
      joinStartTime: joinStartTime.toISOString(),
      joinEndTime: joinEndTime.toISOString(),
      startTime: gameStartTime.toISOString(),
      endTime: gameEndTime.toISOString()
    });

    return game;
  }

  /**
   * Start the game after join window ends
   */
  static async startGameAfterJoinWindow(): Promise<void> {
    if (!this.currentGame || this.currentGame.status !== 'joining') {
      return;
    }

    // Check if there are any participants
    const participantCount = getDb().prepare(`
      SELECT COUNT(*) as count FROM game_participants WHERE game_id = ?
    `).get(this.currentGame.id) as { count: number };

    // Debug: Log all participants for this game
    const allParticipants = getDb().prepare(`
      SELECT id, user_id, started_at FROM game_participants WHERE game_id = ?
    `).all(this.currentGame.id) as Array<{ id: number; user_id: number; started_at: string | null }>;
    
    console.log(`Game ${this.currentGame.id} - Checking participants before start:`);
    console.log(`  Participant count from query: ${participantCount.count}`);
    console.log(`  All participants:`, allParticipants);

    if (participantCount.count === 0) {
      // No participants - cancel the game
      console.log(`Game ${this.currentGame.id} cancelled - no participants joined (count: ${participantCount.count})`);
      getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('cancelled', this.currentGame.id);
      
      // Clear timers
      if (this.joinTimer) {
        clearTimeout(this.joinTimer);
        this.joinTimer = null;
      }
      if (this.gameTimer) {
        clearTimeout(this.gameTimer);
        this.gameTimer = null;
      }

      // Emit game status update (cancelled)
      SocketService.emitGameStatus({
        status: 'cancelled',
        gameId: this.currentGame.id,
        hasActiveGame: false,
        hasJoinWindow: false,
        prizePool: this.currentGame.prize_pool_sol
      });

      // Reset current game
      const cancelledGameId = this.currentGame.id;
      this.currentGame = null;
      return;
    }

    // Update game status to active
    getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('active', this.currentGame.id);
    
    // Refresh from database
    const game = getDb().prepare('SELECT * FROM games WHERE id = ?').get(this.currentGame.id) as Game;
    this.currentGame = game;

    console.log(`Game ${this.currentGame.id} started with ${participantCount.count} participants - join window closed, game is now active`);
    
    // Clear join timer
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }

    // Emit WebSocket events
    SocketService.emitJoinWindowEnded(this.currentGame.id);
    SocketService.emitGameStarted(this.currentGame.id, {
      paragraph: this.currentGame.paragraph_text,
      endTime: this.currentGame.end_time,
      prizePool: this.currentGame.prize_pool_sol
    });
    SocketService.emitGameStatus({
      status: 'active',
      gameId: this.currentGame.id,
      hasActiveGame: true,
      hasJoinWindow: false,
      prizePool: this.currentGame.prize_pool_sol,
      startTime: this.currentGame.start_time,
      endTime: this.currentGame.end_time
    });

    // Emit initial leaderboard update
    await SocketService.emitLeaderboardUpdate(this.currentGame.id);
  }

  static async endCurrentGame(): Promise<void> {
    if (!this.currentGame || (this.currentGame.status !== 'active' && this.currentGame.status !== 'joining')) {
      return;
    }

    // Clear join timer if game is still in joining phase
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }

    // Before ending the game, mark all participants who have stats but no finished_at as finished
    // This handles cases where auto-submit didn't trigger or failed
    const participantsWithStats = getDb().prepare(`
      SELECT id FROM game_participants
      WHERE game_id = ? 
        AND finished_at IS NULL 
        AND wpm IS NOT NULL 
        AND accuracy IS NOT NULL
        AND wpm > 0
    `).all(this.currentGame.id) as Array<{ id: number }>;

    if (participantsWithStats.length > 0) {
      console.log(`Game ${this.currentGame.id} - Auto-finishing ${participantsWithStats.length} participants with stats but no finished_at`);
      const endTime = new Date(this.currentGame.end_time);
      for (const p of participantsWithStats) {
        try {
          getDb().prepare(`
            UPDATE game_participants 
            SET finished_at = ?
            WHERE id = ?
          `).run(endTime.toISOString(), p.id);
          console.log(`  Auto-finished participant ${p.id}`);
        } catch (error) {
          console.error(`  Error auto-finishing participant ${p.id}:`, error);
        }
      }
    }

    // Update game status to completed
    getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('completed', this.currentGame.id);

    this.currentGame.status = 'completed';

    // Clear timer
    if (this.gameTimer) {
      clearTimeout(this.gameTimer);
      this.gameTimer = null;
    }

    console.log(`Game ${this.currentGame.id} ended`);

    const endedGameId = this.currentGame.id;

    // Emit game ended event
    SocketService.emitGameEnded(endedGameId);
    SocketService.emitGameStatus({
      status: 'completed',
      gameId: endedGameId,
      hasActiveGame: false,
      hasJoinWindow: false,
      prizePool: this.currentGame.prize_pool_sol
    });

    // Distribute rewards - WAIT for this to complete before starting new game
    try {
      console.log(`Game ${endedGameId} - Starting reward distribution...`);
      await RewardService.distributeRewards(endedGameId);
      console.log(`Game ${endedGameId} - Reward distribution completed`);
    } catch (error) {
      console.error(`Game ${endedGameId} - Error distributing rewards:`, error);
      // Update status to indicate distribution failure
      getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('distributing', endedGameId);
    }

    // Clear current game reference
    this.currentGame = null;

    // Automatically start a new game after reward distribution completes
    // Use a flag to prevent multiple starts
    // Increased delay to 5 seconds to ensure reward distribution is fully complete
    if (!this.isStartingNewGame) {
      this.isStartingNewGame = true;
      setTimeout(async () => {
        try {
          console.log(`Game ${endedGameId} - Starting new game after reward distribution...`);
          await this.startNewGame();
        } catch (error) {
          console.error('Error starting new game after reward distribution:', error);
        } finally {
          this.isStartingNewGame = false;
        }
      }, 5000); // Increased from 2 seconds to 5 seconds
    }
  }

  private static isStartingNewGame = false;

  static getCurrentGame(): Game | null {
    if (!this.currentGame) {
      return null;
    }

    // Check if game was cancelled
    if (this.currentGame.status === 'cancelled') {
      this.currentGame = null;
      return null;
    }

    // Check if current game should transition from joining to active
    const now = new Date();
    const joinEndTime = new Date(this.currentGame.join_end_time);
    const endTime = new Date(this.currentGame.end_time);

    if (this.currentGame.status === 'joining' && now >= joinEndTime) {
      // Join window ended, start the game (will check for participants)
      this.startGameAfterJoinWindow();
      // After calling startGameAfterJoinWindow, refresh from database and check status
      const refreshedGame = getDb().prepare('SELECT * FROM games WHERE id = ?').get(this.currentGame?.id) as Game | null;
      if (!refreshedGame || refreshedGame.status === 'cancelled') {
        this.currentGame = null;
        return null;
      }
      this.currentGame = refreshedGame;
    }

    if (now >= endTime && (this.currentGame.status === 'active' || this.currentGame.status === 'joining')) {
      // Game should have ended
      this.endCurrentGame();
      return null;
    }

    // Refresh from database
    const game = getDb().prepare('SELECT * FROM games WHERE id = ?').get(this.currentGame.id) as Game;
    this.currentGame = game;

    // Double-check status after refresh
    if (this.currentGame.status === 'cancelled') {
      this.currentGame = null;
      return null;
    }

    return this.currentGame;
  }

  /**
   * Get time remaining until join window ends (in seconds)
   */
  static getJoinTimeRemaining(): number {
    if (!this.currentGame || this.currentGame.status !== 'joining') {
      return 0;
    }

    const now = new Date();
    const joinEndTime = new Date(this.currentGame.join_end_time);
    const remaining = joinEndTime.getTime() - now.getTime();

    return Math.max(0, Math.floor(remaining / 1000)); // Return seconds
  }

  static getGameById(gameId: number): Game | null {
    return getDb().prepare('SELECT * FROM games WHERE id = ?').get(gameId) as Game | null;
  }

  static getGameHistory(limit: number = 10): Game[] {
    return getDb().prepare(`
      SELECT * FROM games 
      WHERE status = 'completed' 
      ORDER BY end_time DESC 
      LIMIT ?
    `).all(limit) as Game[];
  }

  static getCancelledGameHistory(limit: number = 10): Game[] {
    return getDb().prepare(`
      SELECT * FROM games 
      WHERE status = 'cancelled' 
      ORDER BY created_at DESC 
      LIMIT ?
    `).all(limit) as Game[];
  }

  static getTimeRemaining(): number {
    if (!this.currentGame || this.currentGame.status !== 'active') {
      return 0;
    }

    const now = new Date();
    const endTime = new Date(this.currentGame.end_time);
    const remaining = endTime.getTime() - now.getTime();

    return Math.max(0, Math.floor(remaining / 1000)); // Return seconds
  }

  static async updatePrizePool(gameId: number, amount: number): Promise<void> {
    getDb().prepare('UPDATE games SET prize_pool_sol = ? WHERE id = ?').run(amount, gameId);
    
    if (this.currentGame && this.currentGame.id === gameId) {
      this.currentGame.prize_pool_sol = amount;
    }
  }

  /**
   * Refresh prize pool for current game (called when balance changes)
   */
  static async refreshCurrentPrizePool(): Promise<void> {
    if (!this.currentGame || (this.currentGame.status !== 'active' && this.currentGame.status !== 'joining')) {
      return;
    }

    const newPrizePool = await this.getDynamicPrizePool();
    await this.updatePrizePool(this.currentGame.id, newPrizePool);
  }

  /**
   * Get current prize pool
   */
  static getPrizePool(): number {
    if (this.currentGame) {
      return this.currentGame.prize_pool_sol;
    }
    return 0;
  }
}
