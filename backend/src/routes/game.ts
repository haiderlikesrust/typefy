import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { getDb } from '../models/database';
import { GameService } from '../services/GameService';
import { TypingService, TypingEvent } from '../services/TypingService';
import { AntiCheatService } from '../services/AntiCheatService';
import { RewardService } from '../services/RewardService';
import { SocketService } from '../services/SocketService';
import { getClientIP } from '../utils/getClientIP';
import { validateSolanaAddress } from '../utils/validateSolanaAddress';
import { apiLimiter, gameSubmissionLimiter, statusLimiter, liveStatsLimiter } from '../middleware/rateLimiter';

const router = Router();

// Validation schemas
const joinGameSchema = z.object({
  walletAddress: z.string().min(32).max(44),
});

const submitGameSchema = z.object({
  walletAddress: z.string().min(32).max(44),
  typedText: z.string(),
  startTime: z.string().datetime(),
  endTime: z.string().datetime(),
  events: z.array(z.object({
    type: z.enum(['keystroke', 'paste', 'backspace', 'delete']),
    timestamp: z.number(),
    key: z.string().optional(),
  })),
});

const updateStatsSchema = z.object({
  walletAddress: z.string().min(32).max(44),
  wpm: z.number().min(0),
  accuracy: z.number().min(0).max(100),
  wordsTyped: z.number().min(0),
  errorsCount: z.number().min(0),
  charsTyped: z.number().min(0),
});

/**
 * POST /api/game/join
 * Join current active game
 */
router.post('/join', apiLimiter, async (req: Request, res: Response) => {
  try {
    const { walletAddress } = joinGameSchema.parse(req.body);
    const ipAddress = getClientIP(req);
    
    console.log(`\n=== Join request received ===`);
    console.log(`Wallet: ${walletAddress}`);
    console.log(`IP: ${ipAddress}`);

    // Validate wallet address
    if (!validateSolanaAddress(walletAddress)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid Solana wallet address format',
      });
    }

    // Check if user is banned
    const bannedUser = getDb().prepare('SELECT id FROM users WHERE wallet_address = ? AND is_banned = 1')
      .get(walletAddress) as { id: number } | undefined;

    if (bannedUser) {
      return res.status(403).json({
        success: false,
        error: 'This wallet address has been banned',
      });
    }

    // Get or create user
    let user = getDb().prepare('SELECT id FROM users WHERE wallet_address = ?')
      .get(walletAddress) as { id: number } | undefined;

    if (!user) {
      const result = getDb().prepare('INSERT INTO users (wallet_address, ip_address) VALUES (?, ?)')
        .run(walletAddress, ipAddress);
      user = { id: result.lastInsertRowid as number };
    } else {
      // Update IP address
      getDb().prepare('UPDATE users SET ip_address = ? WHERE id = ?').run(ipAddress, user.id);
    }

    // Get current game
    const currentGame = GameService.getCurrentGame();

    if (!currentGame) {
      console.log(`Join failed: No current game available`);
      return res.status(400).json({
        success: false,
        error: 'No game available. Please wait for the next game to start.',
      });
    }
    
    console.log(`Current game: ${currentGame.id}, Status: ${currentGame.status}`);

    // Check if we're in the join window
    const nowTime = new Date();
    const joinEndTimeCheck = new Date(currentGame.join_end_time);
    const timeUntilEnd = joinEndTimeCheck.getTime() - nowTime.getTime();

    console.log(`Join window check: Status=${currentGame.status}, Time until end=${Math.floor(timeUntilEnd/1000)}s`);

    if (currentGame.status !== 'joining' || nowTime >= joinEndTimeCheck) {
      console.log(`Join failed: Join window closed (status: ${currentGame.status}, timeUntilEnd: ${timeUntilEnd}ms)`);
      return res.status(400).json({
        success: false,
        error: 'Join window has closed. This game has already started. Please wait for the next game or spectate the current one.',
      });
    }

    // Check for duplicate wallet in same game
    const duplicateCheck = AntiCheatService.checkDuplicateWallet(walletAddress, currentGame.id);
    if (duplicateCheck.hasDuplicate) {
      return res.status(400).json({
        success: false,
        error: duplicateCheck.reason || 'Wallet already registered in this game',
      });
    }

    // Check for duplicate IP - DISABLED FOR TESTING
    // const ipCheck = AntiCheatService.checkDuplicateIP(currentGame.id, user.id, ipAddress);
    // if (ipCheck.hasDuplicate) {
    //   return res.status(400).json({
    //     success: false,
    //     error: ipCheck.reason || 'Multiple accounts from same IP not allowed',
    //   });
    // }

    // Check if already participating
    const existingParticipant = getDb().prepare(`
      SELECT id FROM game_participants 
      WHERE game_id = ? AND user_id = ?
    `).get(currentGame.id, user.id) as { id: number } | undefined;

    if (existingParticipant) {
      return res.status(400).json({
        success: false,
        error: 'Already participating in this game',
      });
    }

    // Create participant entry
    console.log(`Creating participant: User ${user.id} (${walletAddress}) for game ${currentGame.id}`);
    const participantResult = getDb().prepare(`
      INSERT INTO game_participants (game_id, user_id, started_at)
      VALUES (?, ?, ?)
    `).run(currentGame.id, user.id, new Date().toISOString());
    const participantId = participantResult.lastInsertRowid as number;
    console.log(`✓ Participant created: ID ${participantId} for user ${user.id} in game ${currentGame.id}`);
    
    // Verify participant was created
    const verifyParticipant = getDb().prepare(`
      SELECT id FROM game_participants WHERE id = ?
    `).get(participantId) as { id: number } | undefined;
    
    if (!verifyParticipant) {
      console.error(`✗ ERROR: Participant ${participantId} was not found after creation!`);
    } else {
      console.log(`✓ Verified participant ${participantId} exists in database`);
    }
    
    // Count total participants for this game
    const totalParticipants = getDb().prepare(`
      SELECT COUNT(*) as count FROM game_participants WHERE game_id = ?
    `).get(currentGame.id) as { count: number };
    console.log(`Total participants in game ${currentGame.id}: ${totalParticipants.count}`);
    console.log(`=== Join request completed ===\n`);

    // Track IP
    getDb().prepare(`
      INSERT INTO ip_tracking (ip_address, user_id, game_id)
      VALUES (?, ?, ?)
    `).run(ipAddress, user.id, currentGame.id);

    // Calculate join time remaining
    const nowTimeCalc = new Date();
    const joinEndTimeCalc = new Date(currentGame.join_end_time);
    const joinTimeRemaining = Math.max(0, Math.floor((joinEndTimeCalc.getTime() - nowTimeCalc.getTime()) / 1000));

    // During join window, don't return paragraph yet (will be available when game starts)
    // Status is 'joining' at this point (we already checked it)
    const paragraph = null; // No paragraph during join window
    const timeRemaining = 0; // Game hasn't started yet

    res.json({
      success: true,
      data: {
        gameId: currentGame.id,
        paragraph, // null during join window
        timeRemaining,
        joinTimeRemaining, // Time until game starts
        gameStatus: currentGame.status, // 'joining' or 'active'
        joinEndTime: currentGame.join_end_time,
        gameStartTime: currentGame.start_time,
        participantId: participantResult.lastInsertRowid,
      },
    });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Validation error',
        details: error.errors,
      });
    }

    console.error('Join game error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to join game',
    });
  }
});

/**
 * POST /api/game/update-stats
 * Live update of typing stats (for real-time leaderboard)
 */
router.post('/update-stats', liveStatsLimiter, async (req: Request, res: Response) => {
  try {
    const { walletAddress, wpm, accuracy, wordsTyped, errorsCount, charsTyped } = updateStatsSchema.parse(req.body);

    // Get user
    const user = getDb().prepare('SELECT id FROM users WHERE wallet_address = ?')
      .get(walletAddress) as { id: number } | undefined;

    if (!user) {
      // User not found - silently return success (they might not have joined yet)
      return res.json({
        success: true,
      });
    }

    // Get current game
    const currentGame = GameService.getCurrentGame();

    if (!currentGame || currentGame.status !== 'active') {
      // No active game - silently return success
      return res.json({
        success: true,
      });
    }

    // Get participant
    const participant = getDb().prepare(`
      SELECT id, finished_at FROM game_participants 
      WHERE game_id = ? AND user_id = ?
    `).get(currentGame.id, user.id) as { id: number; finished_at: string | null } | undefined;

    if (!participant) {
      // Not participating yet - silently return success (they might have just joined)
      return res.json({
        success: true,
      });
    }

    // Only update if not finished
    if (!participant.finished_at) {
      try {
        const updateStmt = getDb().prepare(`
          UPDATE game_participants 
          SET wpm = ?, accuracy = ?, words_typed = ?, errors_count = ?, chars_typed = ?
          WHERE id = ?
        `);
        updateStmt.run(wpm, accuracy, wordsTyped, errorsCount, charsTyped, participant.id);

        // Emit participant stats update via WebSocket (throttled by client)
        SocketService.emitParticipantStatsUpdate(currentGame.id, walletAddress, {
          wpm,
          accuracy,
          errorsCount,
          wordsTyped
        });

        // Emit leaderboard update every 5 stats updates (throttled)
        // We'll use a simple counter in memory or just emit every time
        // For now, emit every update to keep leaderboard real-time
        SocketService.emitLeaderboardUpdate(currentGame.id).catch((err: Error) => {
          console.error('Error emitting leaderboard update:', err);
        });
      } catch (dbError: any) {
        console.error('Database update error in update-stats:', dbError);
        console.error('Error details:', {
          participantId: participant.id,
          wpm,
          accuracy,
          wordsTyped,
          errorsCount,
          charsTyped,
        });
        // Still return success to avoid breaking the frontend
        return res.json({
          success: true,
        });
      }
    }

    res.json({
      success: true,
    });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      console.error('Validation error in update-stats:', error.errors);
      return res.status(400).json({
        success: false,
        error: 'Validation error',
        details: error.errors,
      });
    }

    console.error('Update stats error:', error);
    // Return success even on error to prevent frontend from breaking
    // The stats will be updated on final submission anyway
    res.json({
      success: true,
    });
  }
});

/**
 * POST /api/game/submit
 * Submit typing result
 */
router.post('/submit', gameSubmissionLimiter, async (req: Request, res: Response) => {
  try {
    const { walletAddress, typedText, startTime, endTime, events } = submitGameSchema.parse(req.body);
    const ipAddress = getClientIP(req);

    // Validate wallet address
    if (!validateSolanaAddress(walletAddress)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid Solana wallet address format',
      });
    }

    // Get user
    let user;
    try {
      user = getDb().prepare('SELECT id FROM users WHERE wallet_address = ?')
        .get(walletAddress) as { id: number } | undefined;
    } catch (error: any) {
      console.error('Database error getting user:', error);
      console.error('Error stack:', error?.stack);
      throw error;
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found. Please join the game first.',
      });
    }

    // Get participant first to find which game they're in
    let participant;
    try {
      participant = getDb().prepare(`
        SELECT gp.id, gp.game_id, g.status, g.paragraph_text
        FROM game_participants gp
        JOIN games g ON gp.game_id = g.id
        WHERE gp.user_id = ? AND g.status IN ('active', 'completed')
        ORDER BY gp.id DESC
        LIMIT 1
      `).get(user.id) as { id: number; game_id: number; status: string; paragraph_text: string } | undefined;
    } catch (error: any) {
      console.error('Database error getting participant:', error);
      console.error('Error stack:', error?.stack);
      throw error;
    }

    if (!participant) {
      return res.status(400).json({
        success: false,
        error: 'Participant not found. Please join the game first.',
      });
    }

    // Get the game (can be active or just completed)
    let currentGame;
    try {
      currentGame = getDb().prepare('SELECT * FROM games WHERE id = ?').get(participant.game_id) as {
        id: number;
        paragraph_text: string;
        prize_pool_sol: number;
        start_time: string;
        end_time: string;
        status: string;
        created_at: string;
      };
    } catch (error: any) {
      console.error('Database error getting game:', error);
      console.error('Error stack:', error?.stack);
      throw error;
    }

    if (!currentGame) {
      return res.status(400).json({
        success: false,
        error: 'Game not found',
      });
    }

    // Check if already submitted
    let existingSubmission;
    try {
      existingSubmission = getDb().prepare(`
        SELECT finished_at FROM game_participants 
        WHERE id = ?
      `).get(participant.id) as { finished_at: string | null } | undefined;
    } catch (error: any) {
      console.error('Database error checking existing submission:', error);
      console.error('Error stack:', error?.stack);
      throw error;
    }

    if (existingSubmission?.finished_at) {
      return res.status(400).json({
        success: false,
        error: 'Already submitted for this game',
      });
    }

    // Calculate typing statistics
    const start = new Date(startTime);
    const end = new Date(endTime);
    const typingEvents: TypingEvent[] = events.map(e => ({
      type: e.type,
      timestamp: e.timestamp,
      key: e.key,
    }));

    const paragraphText = currentGame.paragraph_text || participant.paragraph_text;
    
    if (!paragraphText) {
      console.error('No paragraph text found', { gameId: currentGame.id, participantId: participant.id });
      return res.status(400).json({
        success: false,
        error: 'Game paragraph not found',
      });
    }

    const result = TypingService.calculateResult(
      paragraphText,
      typedText,
      start,
      end,
      typingEvents
    );

    // Perform anti-cheat checks
    const cheatCheck = await AntiCheatService.performCheatCheck(
      currentGame.id,
      user.id,
      ipAddress,
      walletAddress,
      result.wpm,
      result.accuracy,
      typingEvents
    );

    // Update participant with results
    if (cheatCheck.shouldDisqualify) {
      AntiCheatService.disqualifyParticipant(
        currentGame.id,
        user.id,
        cheatCheck.reasons.join('; ')
      );

      try {
        getDb().prepare(`
          UPDATE game_participants 
          SET wpm = ?, accuracy = ?, words_typed = ?, errors_count = ?, 
              finished_at = ?, is_disqualified = 1, disqualification_reason = ?
          WHERE id = ?
        `).run(
          result.wpm,
          result.accuracy,
          result.wordsTyped,
          result.errorsCount,
          end.toISOString(),
          cheatCheck.reasons.join('; '),
          participant.id
        );
      } catch (error: any) {
        console.error('Database error updating disqualified participant:', error);
        console.error('Error stack:', error?.stack);
        throw error;
      }

      return res.json({
        success: false,
        disqualified: true,
        reason: 'Submission disqualified due to anti-cheat violations',
        details: cheatCheck.reasons,
        stats: result,
      });
    }

    // Update participant with valid results
    try {
      getDb().prepare(`
        UPDATE game_participants 
        SET wpm = ?, accuracy = ?, words_typed = ?, errors_count = ?, finished_at = ?
        WHERE id = ?
      `).run(
        result.wpm,
        result.accuracy,
        result.wordsTyped,
        result.errorsCount,
        end.toISOString(),
        participant.id
      );
    } catch (error: any) {
      console.error('Database error updating participant:', error);
      console.error('Error stack:', error?.stack);
      throw error;
    }

    // Get reward info if available
    let reward;
    try {
      reward = getDb().prepare(`
        SELECT sol_amount, transaction_signature, solscan_url, distributed_at
        FROM rewards
        WHERE game_id = ? AND user_id = ?
        LIMIT 1
      `).get(currentGame.id, user.id) as {
        sol_amount: number;
        transaction_signature: string | null;
        solscan_url: string | null;
        distributed_at: string | null;
      } | undefined;
    } catch (error: any) {
      console.error('Database error getting reward:', error);
      console.error('Error stack:', error?.stack);
      // Don't throw here - reward might not exist yet
      reward = undefined;
    }

    res.json({
      success: true,
      data: {
        gameId: currentGame.id,
        stats: result,
        flagged: cheatCheck.isCheating,
        warnings: cheatCheck.reasons,
        reward: reward ? {
          amount: reward.sol_amount,
          transactionSignature: reward.transaction_signature,
          solscanUrl: reward.solscan_url,
          distributedAt: reward.distributed_at,
        } : null,
      },
    });
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Validation error',
        details: error.errors,
      });
    }

    console.error('Submit game error:', error);
    console.error('Error stack:', error instanceof Error ? error.stack : 'No stack trace');
    res.status(500).json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to submit game',
      details: process.env.NODE_ENV === 'development' ? (error instanceof Error ? error.stack : String(error)) : undefined,
    });
  }
});

/**
 * GET /api/game/current
 * Get current active game
 */
router.get('/current', statusLimiter, (req: Request, res: Response) => {
  try {
    const currentGame = GameService.getCurrentGame();
    const timeRemaining = GameService.getTimeRemaining();
    const joinTimeRemaining = GameService.getJoinTimeRemaining();

    if (!currentGame || (currentGame.status !== 'active' && currentGame.status !== 'joining')) {
      return res.json({
        success: true,
        data: {
          game: null,
          timeRemaining: 0,
          joinTimeRemaining: 0,
        },
      });
    }

    // Only show paragraph when game is active (not during join window)
    const paragraph = currentGame.status === 'active' ? currentGame.paragraph_text : null;

    res.json({
      success: true,
      data: {
        game: {
          id: currentGame.id,
          paragraph,
          status: currentGame.status,
          joinStartTime: currentGame.join_start_time,
          joinEndTime: currentGame.join_end_time,
          startTime: currentGame.start_time,
          endTime: currentGame.end_time,
          prizePool: currentGame.prize_pool_sol,
        },
        timeRemaining,
        joinTimeRemaining,
      },
    });
  } catch (error) {
    console.error('Get current game error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get current game',
    });
  }
});

/**
 * GET /api/game/status
 * Get game status and timer
 */
router.get('/status', statusLimiter, (req: Request, res: Response) => {
  try {
    const currentGame = GameService.getCurrentGame();
    const timeRemaining = GameService.getTimeRemaining();
    const joinTimeRemaining = GameService.getJoinTimeRemaining();

    res.json({
      success: true,
      data: {
        hasActiveGame: currentGame !== null && currentGame.status === 'active',
        hasJoinWindow: currentGame !== null && currentGame.status === 'joining',
        timeRemaining,
        joinTimeRemaining,
        gameId: currentGame?.id || null,
        status: currentGame?.status || 'none',
        prizePool: currentGame?.prize_pool_sol || 0,
        joinStartTime: currentGame?.join_start_time || null,
        joinEndTime: currentGame?.join_end_time || null,
        startTime: currentGame?.start_time || null,
        endTime: currentGame?.end_time || null,
      },
    });
  } catch (error) {
    console.error('Get game status error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get game status',
    });
  }
});

/**
 * GET /api/game/history
 * Get game history with proofs and statistics
 */
router.get('/history', statusLimiter, (req: Request, res: Response) => {
  try {
    const limit = parseInt(req.query.limit as string) || 10;
    const games = GameService.getGameHistory(limit);

    const gamesWithRewards = games.map(game => {
      const rewards = RewardService.getGameRewards(game.id);
      const validRewards = rewards.filter(r => r.transactionSignature !== null);

      // Get participant statistics
      const participantStats = getDb().prepare(`
        SELECT 
          COUNT(*) as participant_count,
          COUNT(CASE WHEN finished_at IS NOT NULL THEN 1 END) as finished_count,
          COUNT(CASE WHEN finished_at IS NOT NULL AND is_disqualified = 0 AND accuracy >= 70 AND wpm > 0 THEN 1 END) as qualified_count
        FROM game_participants
        WHERE game_id = ?
      `).get(game.id) as {
        participant_count: number;
        finished_count: number;
        qualified_count: number;
      } | undefined;

      // Calculate game duration in seconds
      const startTime = new Date(game.start_time).getTime();
      const endTime = new Date(game.end_time).getTime();
      const duration = Math.floor((endTime - startTime) / 1000);

      // Get winner statistics (participants who received rewards)
      const winnersWithStats = getDb().prepare(`
        SELECT 
          gp.wpm,
          gp.accuracy,
          gp.errors_count as errorsCount,
          gp.words_typed as wordsTyped,
          u.wallet_address as walletAddress,
          r.sol_amount as solAmount,
          r.transaction_signature as transactionSignature,
          r.solscan_url as solscanUrl
        FROM game_participants gp
        JOIN users u ON gp.user_id = u.id
        JOIN rewards r ON gp.game_id = r.game_id AND gp.user_id = r.user_id
        WHERE gp.game_id = ? AND r.transaction_signature IS NOT NULL
        ORDER BY (gp.wpm * gp.accuracy) DESC
      `).all(game.id) as Array<{
        wpm: number | null;
        accuracy: number | null;
        errorsCount: number | null;
        wordsTyped: number | null;
        walletAddress: string;
        solAmount: number;
        transactionSignature: string | null;
        solscanUrl: string | null;
      }>;

      // Map winners to include stats and match existing reward structure
      const winners = winnersWithStats.map(winner => ({
        walletAddress: winner.walletAddress,
        wpm: winner.wpm || 0,
        accuracy: winner.accuracy || 0,
        errorsCount: winner.errorsCount || 0,
        wordsTyped: winner.wordsTyped || 0,
        solAmount: winner.solAmount,
        amount: winner.solAmount, // Keep for backwards compatibility
        transactionSignature: winner.transactionSignature,
        transaction_signature: winner.transactionSignature, // Keep for backwards compatibility
        solscanUrl: winner.solscanUrl,
      }));

      return {
        ...game,
        rewards: validRewards.map(r => ({
          walletAddress: r.walletAddress,
          amount: r.solAmount,
          solAmount: r.solAmount,
          transactionSignature: r.transactionSignature,
          transaction_signature: r.transactionSignature,
          solscanUrl: r.solscanUrl,
        })),
        totalRewarded: validRewards.reduce((sum, r) => sum + r.solAmount, 0),
        participantCount: participantStats?.participant_count || 0,
        finishedCount: participantStats?.finished_count || 0,
        qualifiedCount: participantStats?.qualified_count || 0,
        duration: duration,
        winners: winners,
      };
    });

    res.json({
      success: true,
      data: {
        games: gamesWithRewards,
      },
    });
  } catch (error) {
    console.error('Get game history error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get game history',
    });
  }
});

/**
 * GET /api/rewards/:gameId
 * Get rewards for specific game
 */
router.get('/rewards/:gameId', statusLimiter, (req: Request, res: Response) => {
  try {
    const gameId = parseInt(req.params.gameId);
    
    if (isNaN(gameId)) {
      return res.status(400).json({
        success: false,
        error: 'Invalid game ID',
      });
    }

    const rewards = RewardService.getGameRewards(gameId);
    const game = GameService.getGameById(gameId);

    // Return all rewards (including pending ones without transaction signature)
    // This allows the frontend to show that a reward was calculated but not yet distributed
    res.json({
      success: true,
      data: {
        gameId,
        game: game ? {
          id: game.id,
          startTime: game.start_time,
          endTime: game.end_time,
          prizePool: game.prize_pool_sol,
          status: game.status,
        } : null,
        rewards: rewards, // Return all rewards, not just those with transaction signatures
      },
    });
  } catch (error) {
    console.error('Get rewards error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get rewards',
    });
  }
});

/**
 * GET /api/game/leaderboard
 * Get current game leaderboard (top 10 + user position)
 */
router.get('/leaderboard', statusLimiter, (req: Request, res: Response) => {
  try {
    const walletAddress = req.query.walletAddress as string | undefined;
    const currentGame = GameService.getCurrentGame();

    // Show leaderboard for both joining and active games (but not cancelled or other statuses)
    if (!currentGame || currentGame.status === 'cancelled' || (currentGame.status !== 'active' && currentGame.status !== 'joining')) {
      return res.json({
        success: true,
        data: {
          leaderboard: [],
          userPosition: null,
          totalParticipants: 0,
        },
      });
    }

    // Get all participants with their stats (including those who haven't finished)
    // Sort by finished players first, then by score (WPM * Accuracy) descending, then by fewer errors
    const participants = getDb().prepare(`
      SELECT 
        gp.id,
        gp.user_id,
        gp.wpm,
        gp.accuracy,
        gp.errors_count,
        gp.words_typed,
        (gp.wpm * gp.accuracy) as score,
        gp.is_disqualified,
        u.wallet_address,
        CASE 
          WHEN gp.finished_at IS NULL THEN 1
          ELSE 0
        END as is_active
      FROM game_participants gp
      JOIN users u ON gp.user_id = u.id
      WHERE gp.game_id = ?
        AND gp.is_disqualified = 0
      ORDER BY 
        CASE WHEN gp.finished_at IS NULL THEN 1 ELSE 0 END,
        (gp.wpm * gp.accuracy) DESC,
        gp.errors_count ASC,
        gp.wpm DESC
      LIMIT 50
    `).all(currentGame.id) as Array<{
      id: number;
      user_id: number;
      wpm: number;
      accuracy: number;
      errors_count: number;
      words_typed: number;
      score: number;
      is_disqualified: number;
      wallet_address: string;
      is_active: number;
    }>;

    // Calculate projected rewards for each participant
    const prizePool = currentGame.prize_pool_sol;
    const qualifiedParticipants = participants.filter(p => p.accuracy >= 70 && p.wpm > 0);
    const totalScore = qualifiedParticipants.reduce((sum, p) => sum + (p.wpm * p.accuracy), 0);

    // Create leaderboard with proper rankings
    const leaderboard = participants.slice(0, 10).map((p, index) => {
      let projectedReward = 0;
      if (totalScore > 0 && p.accuracy >= 70 && p.wpm > 0) {
        const score = p.wpm * p.accuracy;
        projectedReward = (score / totalScore) * prizePool;
      }

      return {
        rank: index + 1,
        walletAddress: `${p.wallet_address.slice(0, 4)}...${p.wallet_address.slice(-4)}`,
        fullWalletAddress: p.wallet_address,
        wpm: p.wpm || 0,
        accuracy: p.accuracy || 0,
        errors: p.errors_count || 0,
        score: p.score || 0,
        projectedReward: Math.round(projectedReward * 1e9) / 1e9,
        isActive: p.is_active === 1,
      };
    });

    // Find user position
    let userPosition: any = null;
    if (walletAddress) {
      const userIndex = participants.findIndex(p => p.wallet_address === walletAddress);
      if (userIndex !== -1) {
        const user = participants[userIndex];
        let projectedReward = 0;
        if (totalScore > 0 && user.accuracy >= 70 && user.wpm > 0) {
          const score = user.wpm * user.accuracy;
          projectedReward = (score / totalScore) * prizePool;
        }

        userPosition = {
          rank: userIndex + 1,
          walletAddress: `${user.wallet_address.slice(0, 4)}...${user.wallet_address.slice(-4)}`,
          fullWalletAddress: user.wallet_address,
          wpm: user.wpm || 0,
          accuracy: user.accuracy || 0,
          errors: user.errors_count || 0,
          score: user.score || 0,
          projectedReward: Math.round(projectedReward * 1e9) / 1e9,
          isActive: user.is_active === 1,
        };
      }
    }

    res.json({
      success: true,
      data: {
        leaderboard,
        userPosition,
        totalParticipants: participants.length,
      },
    });
  } catch (error) {
    console.error('Get leaderboard error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to get leaderboard',
    });
  }
});

export default router;

