import { getDb } from '../models/database';
import { TypingService, TypingEvent } from './TypingService';

export interface CheatCheckResult {
  isCheating: boolean;
  reasons: string[];
  shouldDisqualify: boolean;
}

export class AntiCheatService {
  /**
   * Check for duplicate IP addresses in the same game
   */
  static checkDuplicateIP(gameId: number, userId: number, ipAddress: string): {
    hasDuplicate: boolean;
    reason: string | null;
  } {
    const existingIP = getDb().prepare(`
      SELECT user_id FROM ip_tracking 
      WHERE game_id = ? AND ip_address = ? AND user_id != ?
    `).get(gameId, ipAddress, userId) as { user_id: number } | undefined;

    if (existingIP) {
      return {
        hasDuplicate: true,
        reason: 'Multiple accounts from same IP address detected in this game',
      };
    }

    return { hasDuplicate: false, reason: null };
  }

  /**
   * Check for duplicate wallet address (excluding current user)
   */
  static checkDuplicateWallet(walletAddress: string, gameId: number, excludeUserId?: number): {
    hasDuplicate: boolean;
    reason: string | null;
  } {
    // If excludeUserId is provided, check for other users with same wallet
    // Otherwise, check if wallet is already in the game (for join endpoint)
    if (excludeUserId !== undefined) {
      const existing = getDb().prepare(`
        SELECT gp.id FROM game_participants gp
        JOIN users u ON gp.user_id = u.id
        WHERE gp.game_id = ? AND u.wallet_address = ? AND gp.user_id != ?
      `).get(gameId, walletAddress, excludeUserId) as { id: number } | undefined;

      if (existing) {
        return {
          hasDuplicate: true,
          reason: 'Another account with this wallet address is already registered in this game',
        };
      }
    } else {
      // For join endpoint - check if wallet is already in game
      const existing = getDb().prepare(`
        SELECT gp.id FROM game_participants gp
        JOIN users u ON gp.user_id = u.id
        WHERE gp.game_id = ? AND u.wallet_address = ?
      `).get(gameId, walletAddress) as { id: number } | undefined;

      if (existing) {
        return {
          hasDuplicate: true,
          reason: 'Wallet address already registered in this game',
        };
      }
    }

    return { hasDuplicate: false, reason: null };
  }

  /**
   * Check for suspicious WPM and accuracy combinations
   * Made much more lenient - only flag obvious cheating
   */
  static checkSuspiciousStats(wpm: number, accuracy: number): {
    isSuspicious: boolean;
    reason: string | null;
  } {
    // Only flag truly impossible WPM (> 250 is suspicious, > 300 is definitely cheating)
    if (wpm > 300) {
      return {
        isSuspicious: true,
        reason: `Impossibly high WPM detected: ${wpm} (human limit is around 200-220)`,
      };
    }

    // Only flag perfect accuracy with impossibly high speed (> 200 WPM)
    // Skilled typists can achieve 150-180 WPM with 100% accuracy legitimately
    if (accuracy >= 100 && wpm > 200) {
      return {
        isSuspicious: true,
        reason: `Perfect accuracy with impossibly high speed: ${wpm} WPM (possible copy-paste)`,
      };
    }

    // Don't flag high accuracy with high speed - this is normal for skilled typists
    // Removed the 98% accuracy check as it's way too strict

    return { isSuspicious: false, reason: null };
  }

  /**
   * Store typing events for analysis
   */
  static storeTypingEvents(
    gameId: number,
    userId: number,
    events: TypingEvent[]
  ): void {
    const stmt = getDb().prepare(`
      INSERT INTO typing_events (game_id, user_id, event_type, timestamp, data)
      VALUES (?, ?, ?, ?, ?)
    `);

    for (const event of events) {
      stmt.run(
        gameId,
        userId,
        event.type,
        new Date(event.timestamp).toISOString(),
        JSON.stringify(event)
      );
    }
  }

  /**
   * Get typing events for a user in a game
   */
  static getTypingEvents(gameId: number, userId: number): TypingEvent[] {
    const events = getDb().prepare(`
      SELECT event_type, timestamp, data 
      FROM typing_events 
      WHERE game_id = ? AND user_id = ?
      ORDER BY timestamp ASC
    `).all(gameId, userId) as Array<{
      event_type: string;
      timestamp: string;
      data: string;
    }>;

    return events.map((e) => ({
      type: e.event_type as TypingEvent['type'],
      timestamp: new Date(e.timestamp).getTime(),
      ...(e.data && JSON.parse(e.data)),
    }));
  }

  /**
   * Comprehensive cheat check
   */
  static async performCheatCheck(
    gameId: number,
    userId: number,
    ipAddress: string,
    walletAddress: string,
    wpm: number,
    accuracy: number,
    events: TypingEvent[]
  ): Promise<CheatCheckResult> {
    const reasons: string[] = [];
    let shouldDisqualify = false;

    // Check duplicate IP - DISABLED FOR TESTING
    // const ipCheck = this.checkDuplicateIP(gameId, userId, ipAddress);
    // if (ipCheck.hasDuplicate) {
    //   reasons.push(ipCheck.reason!);
    //   shouldDisqualify = true;
    // }

    // Check duplicate wallet (exclude current user - this is for submission, not join)
    const walletCheck = this.checkDuplicateWallet(walletAddress, gameId, userId);
    if (walletCheck.hasDuplicate) {
      reasons.push(walletCheck.reason!);
      shouldDisqualify = true;
    }

    // Check suspicious stats
    const statsCheck = this.checkSuspiciousStats(wpm, accuracy);
    if (statsCheck.isSuspicious) {
      reasons.push(statsCheck.reason!);
      // Flag for review but don't auto-disqualify
    }

    // Analyze typing pattern
    const patternAnalysis = TypingService.analyzeTypingPattern(events);
    if (patternAnalysis.isSuspicious) {
      reasons.push(...patternAnalysis.suspiciousReasons);
      // Only auto-disqualify on paste if it actually added significant text
      // (which shouldn't happen since we prevent paste, but check anyway)
      if (patternAnalysis.hasPasteEvent && patternAnalysis.suspiciousReasons.some(r => r.includes('Paste'))) {
        shouldDisqualify = true;
      }
      // Auto-disqualify only on clear bot patterns (machine-like consistency)
      if (patternAnalysis.suspiciousReasons.some(r => r.includes('automation') || r.includes('Machine-like'))) {
        shouldDisqualify = true;
      }
    }

    // Store events for future analysis
    if (events.length > 0) {
      this.storeTypingEvents(gameId, userId, events);
    }

    return {
      isCheating: reasons.length > 0,
      reasons,
      shouldDisqualify,
    };
  }

  /**
   * Disqualify a participant
   */
  static disqualifyParticipant(
    gameId: number,
    userId: number,
    reason: string
  ): void {
    getDb().prepare(`
      UPDATE game_participants 
      SET is_disqualified = 1, disqualification_reason = ?
      WHERE game_id = ? AND user_id = ?
    `).run(reason, gameId, userId);
  }
}

