import rateLimit from 'express-rate-limit';

// Very lenient limiter for polling/status endpoints
// During a game, a player might poll status every 3s, leaderboard every 2s, update-stats every 2s
// That's roughly 90 requests per minute from one player
export const statusLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 300, // 300 requests per minute (very generous for polling)
  message: { success: false, error: 'Too many requests from this IP, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
  skipFailedRequests: true, // Don't count failed requests
});

// Limiter specifically for live stats updates (called frequently during typing)
export const liveStatsLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute  
  max: 120, // 2 per second for a minute (plenty for typing updates)
  message: { success: false, error: 'Stats update rate limit exceeded.' },
  standardHeaders: true,
  legacyHeaders: false,
  skipFailedRequests: true,
});

// General API limiter (for actions like join game)
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 200, // limit each IP to 200 requests per 15 minutes
  message: { success: false, error: 'Too many requests from this IP, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

// Strict limiter for game submissions (only 1 submit per game normally)
export const gameSubmissionLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutes
  max: 20, // limit each IP to 20 submissions per 5 minutes (generous for testing)
  message: { success: false, error: 'Too many game submissions, please try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});
