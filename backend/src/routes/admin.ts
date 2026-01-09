import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { GameService } from '../services/GameService';
import { apiLimiter } from '../middleware/rateLimiter';

const router = Router();

// Simple admin auth (you can enhance this with proper authentication)
const ADMIN_SECRET = process.env.ADMIN_SECRET || 'admin-secret-change-me';

const authenticateAdmin = (req: Request, res: Response, next: () => void) => {
  const authHeader = req.headers.authorization;
  
  if (!authHeader || authHeader !== `Bearer ${ADMIN_SECRET}`) {
    return res.status(401).json({
      success: false,
      error: 'Unauthorized. Admin secret required.',
    });
  }

  next();
};

// Validation schemas
const fundPoolSchema = z.object({
  gameId: z.number().optional(),
  amount: z.number().positive(),
});

/**
 * POST /api/admin/fund-pool
 * Fund prize pool for a game
 */
router.post('/fund-pool', apiLimiter, authenticateAdmin, async (req: Request, res: Response) => {
  try {
    const { gameId, amount } = fundPoolSchema.parse(req.body);

    if (gameId) {
      // Fund specific game
      const game = GameService.getGameById(gameId);
      if (!game) {
        return res.status(404).json({
          success: false,
          error: 'Game not found',
        });
      }

      await GameService.updatePrizePool(gameId, amount);

      res.json({
        success: true,
        data: {
          gameId,
          newPrizePool: amount,
        },
      });
    } else {
      // Fund current game
      const currentGame = GameService.getCurrentGame();
      if (!currentGame) {
        return res.status(400).json({
          success: false,
          error: 'No active game to fund',
        });
      }

      await GameService.updatePrizePool(currentGame.id, amount);

      res.json({
        success: true,
        data: {
          gameId: currentGame.id,
          newPrizePool: amount,
        },
      });
    }
  } catch (error: any) {
    if (error instanceof z.ZodError) {
      return res.status(400).json({
        success: false,
        error: 'Validation error',
        details: error.errors,
      });
    }

    console.error('Fund pool error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to fund prize pool',
    });
  }
});

export default router;

