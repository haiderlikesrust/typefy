import { getDb } from '../models/database';
import { solanaService } from './SolanaService';
import { GameService } from './GameService';
import { SocketService } from './SocketService';

export interface ParticipantScore {
  user_id: number;
  userId?: number; // Alias for compatibility
  gameId?: number;
  wpm: number;
  accuracy: number;
  score: number; // WPM × Accuracy
}

export class RewardService {
  /**
   * Calculate rewards for all participants in a game
   * Formula: (User WPM × User Accuracy / Sum of all (WPM × Accuracy)) × Prize Pool
   */
  static calculateRewards(gameId: number): Map<number, number> {
    // Get all qualified participants (not disqualified, minimum accuracy threshold)
    const MIN_ACCURACY_THRESHOLD = 70; // 70% minimum accuracy to qualify

    // First, get all participants to debug
    const allParticipants = getDb().prepare(`
      SELECT user_id, wpm, accuracy, is_disqualified, finished_at
      FROM game_participants
      WHERE game_id = ?
    `).all(gameId) as Array<{
      user_id: number;
      wpm: number | null;
      accuracy: number | null;
      is_disqualified: number;
      finished_at: string | null;
    }>;

    console.log(`Game ${gameId} - Total participants: ${allParticipants.length}`);
    allParticipants.forEach(p => {
      console.log(`  User ${p.user_id}: WPM=${p.wpm}, Accuracy=${p.accuracy}, Disqualified=${p.is_disqualified}, Finished=${p.finished_at !== null}`);
    });

    const participants = getDb().prepare(`
      SELECT user_id, wpm, accuracy, (wpm * accuracy) as score
      FROM game_participants
      WHERE game_id = ? 
        AND is_disqualified = 0 
        AND finished_at IS NOT NULL
        AND accuracy >= ?
        AND wpm > 0
    `).all(gameId, MIN_ACCURACY_THRESHOLD) as ParticipantScore[];

    console.log(`Game ${gameId} - Qualified participants: ${participants.length}`);
    participants.forEach(p => {
      const userId = p.user_id || p.userId || 0;
      console.log(`  User ${userId}: WPM=${p.wpm}, Accuracy=${p.accuracy}, Score=${p.score}`);
    });

    if (participants.length === 0) {
      console.log(`No qualified participants for game ${gameId}`);
      return new Map();
    }

    // Calculate total score (sum of all WPM × Accuracy)
    const totalScore = participants.reduce((sum, p) => sum + (p.wpm * p.accuracy), 0);

    if (totalScore === 0) {
      console.log(`Total score is 0 for game ${gameId}`);
      return new Map();
    }

    // Get prize pool
    const game = GameService.getGameById(gameId);
    if (!game) {
      throw new Error(`Game ${gameId} not found`);
    }

    const prizePool = game.prize_pool_sol;
    const rewards = new Map<number, number>();

    // Calculate reward for each participant
    for (const participant of participants) {
      const score = participant.wpm * participant.accuracy;
      const rewardAmount = (score / totalScore) * prizePool;
      const userId = participant.user_id || participant.userId || 0;
      if (userId > 0) {
        rewards.set(userId, Math.round(rewardAmount * 1e9) / 1e9); // Round to 9 decimal places (SOL precision)
        console.log(`  Calculated reward for user ${userId}: ${rewardAmount.toFixed(9)} SOL (WPM: ${participant.wpm}, Accuracy: ${participant.accuracy}, Score: ${score})`);
      }
    }

    return rewards;
  }

  /**
   * Distribute rewards to all participants
   */
  static async distributeRewards(gameId: number): Promise<void> {
    console.log(`\n=== Starting reward distribution for game ${gameId} ===`);

    // Update game status to distributing
    getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('distributing', gameId);

    try {
      // Calculate rewards
      const rewards = this.calculateRewards(gameId);

      if (rewards.size === 0) {
        console.log(`Game ${gameId} - No rewards to distribute (no qualified participants)`);
        getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('completed', gameId);
        console.log(`=== Reward distribution completed for game ${gameId} (no rewards) ===\n`);
        return;
      }
      
      console.log(`Game ${gameId} - Distributing rewards to ${rewards.size} participants`);

      // Get user wallet addresses
      const users = getDb().prepare(`
        SELECT id, wallet_address FROM users WHERE id IN (${Array(rewards.size).fill('?').join(',')})
      `).all(...Array.from(rewards.keys())) as Array<{ id: number; wallet_address: string }>;

      const userMap = new Map(users.map(u => [u.id, u.wallet_address]));

      // Distribute rewards
      const distributionResults: Array<{
        userId: number;
        walletAddress: string;
        amount: number;
        signature: string | null;
        error: string | null;
      }> = [];

      // Store pending rewards in database BEFORE distribution (so frontend can see them)
      for (const [userId, amount] of rewards.entries()) {
        const walletAddress = userMap.get(userId);
        if (!walletAddress) {
          console.error(`Wallet address not found for user ${userId}`);
          // Store failed reward attempt
          getDb().prepare(`
            INSERT INTO rewards (game_id, user_id, sol_amount, transaction_signature, solscan_url, distributed_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(gameId, userId, amount, null, null, null);
          distributionResults.push({
            userId,
            walletAddress: '',
            amount,
            signature: null,
            error: 'Wallet address not found',
          });
          continue;
        }

        // Minimum reward amount (dust threshold) - reduced for testing
        // In production, you might want a higher threshold to avoid spam
        const MIN_REWARD_AMOUNT = 0.0001; // 0.0001 SOL minimum (was 0.001)
        if (amount < MIN_REWARD_AMOUNT) {
          console.log(`Skipping reward distribution for user ${userId}: amount too small (${amount} SOL, min: ${MIN_REWARD_AMOUNT})`);
          // Still store the reward in database even if too small to distribute (so frontend can see it)
          try {
            const existingReward = getDb().prepare(`
              SELECT id FROM rewards WHERE game_id = ? AND user_id = ?
            `).get(gameId, userId);
            
            if (!existingReward) {
              getDb().prepare(`
                INSERT INTO rewards (game_id, user_id, sol_amount, transaction_signature, solscan_url, distributed_at)
                VALUES (?, ?, ?, ?, ?, ?)
              `).run(gameId, userId, amount, null, null, null);
              console.log(`Stored pending reward for user ${userId}: ${amount} SOL (below threshold, not distributing)`);
            }
          } catch (err) {
            console.error(`Error storing pending reward for user ${userId}:`, err);
          }
          
          distributionResults.push({
            userId,
            walletAddress,
            amount,
            signature: null,
            error: 'Amount below minimum threshold',
          });
          continue;
        }

        // Store pending reward BEFORE distribution (so frontend can see it immediately)
        try {
          const existingReward = getDb().prepare(`
            SELECT id FROM rewards WHERE game_id = ? AND user_id = ?
          `).get(gameId, userId);
          
          if (!existingReward) {
            getDb().prepare(`
              INSERT INTO rewards (game_id, user_id, sol_amount, transaction_signature, solscan_url, distributed_at)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(gameId, userId, amount, null, null, null);
            console.log(`Stored pending reward for user ${userId}: ${amount} SOL (distribution starting...)`);
            
            // Emit WebSocket event for pending reward (so frontend can update immediately)
            SocketService.emitRewardDistributed(gameId, userId, {
              solAmount: amount,
              transactionSignature: null,
              solscanUrl: null
            });
          }
        } catch (err) {
          console.error(`Error storing pending reward for user ${userId}:`, err);
        }

        try {
          console.log(`Distributing ${amount} SOL to ${walletAddress}`);
          const signature = await solanaService.sendSOL(walletAddress, amount);
          const solscanUrl = solanaService.generateSolscanURL(signature);

          // Update existing reward with transaction signature (or insert if doesn't exist)
          const existingReward = getDb().prepare(`
            SELECT id FROM rewards WHERE game_id = ? AND user_id = ?
          `).get(gameId, userId);
          
          if (existingReward) {
            // Update existing reward with transaction signature
            getDb().prepare(`
              UPDATE rewards 
              SET transaction_signature = ?, solscan_url = ?, distributed_at = ?
              WHERE game_id = ? AND user_id = ?
            `).run(signature, solscanUrl, new Date().toISOString(), gameId, userId);
          } else {
            // Insert new reward (shouldn't happen if we stored pending reward, but safety check)
            getDb().prepare(`
              INSERT INTO rewards (game_id, user_id, sol_amount, transaction_signature, solscan_url, distributed_at)
              VALUES (?, ?, ?, ?, ?, ?)
            `).run(gameId, userId, amount, signature, solscanUrl, new Date().toISOString());
          }

          distributionResults.push({
            userId,
            walletAddress,
            amount,
            signature,
            error: null,
          });

          console.log(`✓ Distributed ${amount} SOL to ${walletAddress}: ${signature}`);

          // Emit WebSocket event for reward distribution
          SocketService.emitRewardDistributed(gameId, userId, {
            solAmount: amount,
            transactionSignature: signature,
            solscanUrl: solscanUrl || null
          });
        } catch (error: any) {
          const errorMessage = error.message || 'Unknown error';
          console.error(`✗ Failed to distribute reward to ${walletAddress}:`, errorMessage);

          // Store failed reward attempt
          getDb().prepare(`
            INSERT INTO rewards (game_id, user_id, sol_amount, transaction_signature, solscan_url, distributed_at)
            VALUES (?, ?, ?, ?, ?, ?)
          `).run(gameId, userId, amount, null, null, null);

          distributionResults.push({
            userId,
            walletAddress,
            amount,
            signature: null,
            error: errorMessage,
          });
        }

        // Small delay to avoid rate limiting
        await new Promise(resolve => setTimeout(resolve, 100));
      }

      // Update game status to completed
      getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('completed', gameId);

      const successCount = distributionResults.filter(r => r.signature !== null).length;
      const failCount = distributionResults.length - successCount;

      console.log(`Game ${gameId} - Reward distribution completed: ${successCount} successful, ${failCount} failed`);
      console.log(`=== Reward distribution completed for game ${gameId} ===\n`);

      // Emit final leaderboard update after rewards are distributed
      await SocketService.emitLeaderboardUpdate(gameId);
    } catch (error) {
      console.error(`=== Error distributing rewards for game ${gameId} ===`, error);
      // Update game status to indicate error (could be retried)
      getDb().prepare('UPDATE games SET status = ? WHERE id = ?').run('completed', gameId);
      throw error;
    }
  }

  /**
   * Get rewards for a specific game
   */
  static getGameRewards(gameId: number): Array<{
    id: number;
    userId: number;
    walletAddress: string;
    solAmount: number;
    transactionSignature: string | null;
    solscanUrl: string | null;
    distributedAt: string | null;
  }> {
    return getDb().prepare(`
      SELECT 
        r.id,
        r.user_id as userId,
        u.wallet_address as walletAddress,
        r.sol_amount as solAmount,
        r.transaction_signature as transactionSignature,
        r.solscan_url as solscanUrl,
        r.distributed_at as distributedAt
      FROM rewards r
      JOIN users u ON r.user_id = u.id
      WHERE r.game_id = ?
      ORDER BY r.sol_amount DESC
    `).all(gameId) as any[];
  }

  /**
   * Get rewards for a specific user across all games
   */
  static getUserRewards(userId: number): Array<{
    gameId: number;
    solAmount: number;
    transactionSignature: string | null;
    solscanUrl: string | null;
    distributedAt: string | null;
  }> {
    return getDb().prepare(`
      SELECT 
        game_id as gameId,
        sol_amount as solAmount,
        transaction_signature as transactionSignature,
        solscan_url as solscanUrl,
        distributed_at as distributedAt
      FROM rewards
      WHERE user_id = ? AND transaction_signature IS NOT NULL
      ORDER BY distributed_at DESC
    `).all(userId) as any[];
  }
}

