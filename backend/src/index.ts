import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import http from 'http';

// Load environment variables FIRST before importing any services
dotenv.config();

import { initializeDatabase } from './models/database';
import { GameService } from './services/GameService';
import { SocketService } from './services/SocketService';
import gameRoutes from './routes/game';
import adminRoutes from './routes/admin';
import { errorHandler } from './middleware/errorHandler';

const app = express();
const server = http.createServer(app);
const PORT = process.env.PORT || 3001;

// Initialize database (async)
(async () => {
  try {
    await initializeDatabase();
    console.log('Database initialized');
    
    // Initialize WebSocket server
    SocketService.initialize(server);
    
    // Initialize game service (starts scheduling)
    GameService.initialize();
    
    // Start server
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Server running on port ${PORT}`);
      console.log(`WebSocket server initialized`);
    });
  } catch (error) {
    console.error('Failed to initialize application:', error);
    process.exit(1);
  }
})();

// Middleware
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:3000',
  credentials: true
}));
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Routes
app.use('/api/game', gameRoutes);
app.use('/api/admin', adminRoutes);

// Health check
app.get('/health', (req: express.Request, res: express.Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Error handling
app.use(errorHandler);

export default app;

