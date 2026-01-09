import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import { getDb } from '../models/database';
import { RewardService } from './RewardService';

export class SocketService {
  private static io: SocketIOServer | null = null;
  private static httpServer: HttpServer | null = null;

  static initialize(httpServer: HttpServer) {
    this.httpServer = httpServer;
    
    this.io = new SocketIOServer(httpServer, {
      cors: {
        origin: process.env.FRONTEND_URL || 'http://localhost:3000',
        methods: ['GET', 'POST'],
        credentials: true
      },
      transports: ['websocket', 'polling']
    });

    this.io.on('connection', (socket: Socket) => {
      console.log(`Client connected: ${socket.id}`);

      // Handle joining game room
      socket.on('join-game', (gameId: number) => {
        socket.join(`game:${gameId}`);
        console.log(`Client ${socket.id} joined game ${gameId}`);
      });

      // Handle leaving game room
      socket.on('leave-game', (gameId: number) => {
        socket.leave(`game:${gameId}`);
        console.log(`Client ${socket.id} left game ${gameId}`);
      });

      // Handle subscribing to leaderboard updates
      socket.on('subscribe-leaderboard', (gameId: number) => {
        socket.join(`leaderboard:${gameId}`);
        console.log(`Client ${socket.id} subscribed to leaderboard for game ${gameId}`);
      });

      // Handle unsubscribing from leaderboard
      socket.on('unsubscribe-leaderboard', (gameId: number) => {
        socket.leave(`leaderboard:${gameId}`);
        console.log(`Client ${socket.id} unsubscribed from leaderboard for game ${gameId}`);
      });

      // Handle subscribing to game status
      socket.on('subscribe-game-status', () => {
        socket.join('game-status');
      });

      socket.on('disconnect', () => {
        console.log(`Client disconnected: ${socket.id}`);
      });
    });

    console.log('Socket.IO server initialized');
    return this.io;
  }

  static getIO(): SocketIOServer {
    if (!this.io) {
      throw new Error('Socket.IO server not initialized. Call initialize() first.');
    }
    return this.io;
  }

  // Emit game status update
  static emitGameStatus(data: {
    status: string;
    gameId: number | null;
    hasActiveGame: boolean;
    hasJoinWindow: boolean;
    prizePool: number;
    joinStartTime?: string | null;
    joinEndTime?: string | null;
    startTime?: string | null;
    endTime?: string | null;
  }) {
    if (this.io) {
      this.io.to('game-status').emit('game-status-update', data);
    }
  }

  // Emit game started event
  static emitGameStarted(gameId: number, data: {
    paragraph: string;
    endTime: string;
    prizePool: number;
  }) {
    if (this.io) {
      this.io.to(`game:${gameId}`).emit('game-started', {
        gameId,
        ...data
      });
    }
  }

  // Emit game ended event
  static emitGameEnded(gameId: number) {
    if (this.io) {
      console.log(`Emitting game-ended event for game ${gameId}`);
      // Emit to both game room and game-status room so all clients get it
      this.io.to(`game:${gameId}`).emit('game-ended', { gameId });
      this.io.to('game-status').emit('game-ended', { gameId });
      console.log(`Game ended event emitted to ${this.io.sockets.adapter.rooms.get(`game:${gameId}`)?.size || 0} game room subscribers`);
    }
  }

  // Emit leaderboard update
  static async emitLeaderboardUpdate(gameId: number) {
    if (!this.io) return;

    try {
      // Fetch current leaderboard data
      const participants = getDb().prepare(`
        SELECT 
          gp.user_id,
          u.wallet_address as walletAddress,
          gp.wpm,
          gp.accuracy,
          gp.errors_count as errorsCount,
          gp.words_typed as wordsTyped,
          gp.finished_at,
          (gp.wpm * gp.accuracy) as score
        FROM game_participants gp
        JOIN users u ON gp.user_id = u.id
        WHERE gp.game_id = ? AND gp.is_disqualified = 0
        ORDER BY 
          CASE WHEN gp.finished_at IS NOT NULL THEN 0 ELSE 1 END,
          score DESC,
          gp.errors_count ASC,
          gp.wpm DESC
        LIMIT 50
      `).all(gameId) as Array<{
        user_id: number;
        walletAddress: string;
        wpm: number | null;
        accuracy: number | null;
        errorsCount: number | null;
        wordsTyped: number | null;
        finished_at: string | null;
        score: number;
      }>;

      // Get prize pool for projected rewards
      const game = getDb().prepare('SELECT prize_pool_sol FROM games WHERE id = ?').get(gameId) as { prize_pool_sol: number } | undefined;
      const prizePool = game?.prize_pool_sol || 0;

      // Calculate total score for projected rewards
      const finishedParticipants = participants.filter(p => p.finished_at !== null && p.wpm && p.accuracy);
      const totalScore = finishedParticipants.reduce((sum, p) => sum + ((p.wpm || 0) * (p.accuracy || 0)), 0);

      const leaderboard = participants.slice(0, 10).map((p, index) => {
        const score = (p.wpm || 0) * (p.accuracy || 0);
        const projectedReward = totalScore > 0 && p.finished_at ? (score / totalScore) * prizePool : 0;

        return {
          rank: index + 1,
          walletAddress: p.walletAddress,
          wpm: p.wpm || 0,
          accuracy: p.accuracy || 0,
          errors: p.errorsCount || 0,
          wordsTyped: p.wordsTyped || 0,
          score: score,
          projectedReward: Math.max(0, projectedReward),
          finished: p.finished_at !== null
        };
      });

      const totalParticipants = participants.length;

      // Emit to both leaderboard room and game room
      const updateData = {
        gameId,
        leaderboard,
        totalParticipants,
        timestamp: new Date().toISOString()
      };
      
      this.io.to(`leaderboard:${gameId}`).emit('leaderboard-update', updateData);
      this.io.to(`game:${gameId}`).emit('leaderboard-update', updateData); // Also emit to game room
      
      console.log(`Emitted leaderboard update for game ${gameId} to ${this.io.sockets.adapter.rooms.get(`leaderboard:${gameId}`)?.size || 0} leaderboard subscribers and ${this.io.sockets.adapter.rooms.get(`game:${gameId}`)?.size || 0} game room subscribers`);
    } catch (error) {
      console.error('Error emitting leaderboard update:', error);
    }
  }

  // Emit reward distributed event
  static emitRewardDistributed(gameId: number, userId: number, data: {
    solAmount: number;
    transactionSignature: string | null;
    solscanUrl: string | null;
  }) {
    if (this.io) {
      this.io.to(`game:${gameId}`).emit('reward-distributed', {
        gameId,
        userId,
        ...data
      });
    }
  }

  // Emit participant stats update
  static emitParticipantStatsUpdate(gameId: number, walletAddress: string, stats: {
    wpm: number;
    accuracy: number;
    errorsCount: number;
    wordsTyped: number;
  }) {
    if (this.io) {
      this.io.to(`game:${gameId}`).emit('participant-stats-update', {
        gameId,
        walletAddress,
        ...stats,
        timestamp: new Date().toISOString()
      });
    }
  }

  // Emit new game started (join window)
  static emitNewGameStarted(gameId: number, data: {
    joinStartTime: string;
    joinEndTime: string;
    prizePool: number;
  }) {
    if (this.io) {
      this.io.to('game-status').emit('new-game-started', {
        gameId,
        ...data
      });
    }
  }

  // Emit join window ended
  static emitJoinWindowEnded(gameId: number) {
    if (this.io) {
      this.io.to(`game:${gameId}`).emit('join-window-ended', { gameId });
    }
  }
}

