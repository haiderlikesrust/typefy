import initSqlJs, { Database as SqlJsDatabase } from 'sql.js';
import path from 'path';
import fs from 'fs';

const dbPath = path.join(__dirname, '../../database/game.db');
const dbDir = path.dirname(dbPath);

// Ensure database directory exists
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

let sqlDb: SqlJsDatabase | null = null;
let dbInitialized = false;

// Wrapper class to match better-sqlite3 API
class DatabaseWrapper {
  private db: SqlJsDatabase;

  constructor(database: SqlJsDatabase) {
    this.db = database;
  }

  prepare(sql: string) {
    return {
      run: (...params: any[]) => {
        // Create a new statement each time to avoid reuse issues
        const stmt = this.db.prepare(sql);
        try {
          if (params && params.length > 0) {
            // sql.js bind accepts an array or individual values
            // We'll pass as individual values by spreading
            stmt.bind(params);
          }
          stmt.step();
          // Get last insert rowid using exec to avoid statement reuse
          const lastInsertRowidResult = this.db.exec("SELECT last_insert_rowid()");
          const lastInsertRowid = lastInsertRowidResult.length > 0 && lastInsertRowidResult[0]?.values?.[0]?.[0] 
            ? lastInsertRowidResult[0].values[0][0] as number 
            : 0;
          stmt.free();
          this.saveDatabase();
          return { lastInsertRowid };
        } catch (error: any) {
          try {
            stmt.free();
          } catch (freeError) {
            // Ignore errors when freeing
            console.warn('Error freeing statement:', freeError);
          }
          console.error('Database run error:', error);
          console.error('Error message:', error?.message);
          console.error('Error name:', error?.name);
          console.error('SQL:', sql);
          console.error('Params:', params);
          if (error?.stack) {
            console.error('Error stack:', error.stack);
          }
          throw error;
        }
      },
      get: (...params: any[]) => {
        // Create a new statement each time to avoid reuse issues
        const stmt = this.db.prepare(sql);
        try {
          const result: any = {};
          if (params && params.length > 0) {
            stmt.bind(params);
          }
          if (stmt.step()) {
            const columns = stmt.getColumnNames();
            const values = stmt.get();
            columns.forEach((col, i) => {
              // Convert column name to camelCase or keep as is
              const key = col.toLowerCase();
              result[key] = values[i];
              // Also add original column name for compatibility
              result[col] = values[i];
            });
          }
          stmt.free();
          return Object.keys(result).length > 0 ? result : undefined;
        } catch (error: any) {
          try {
            stmt.free();
          } catch (freeError) {
            // Ignore errors when freeing
            console.warn('Error freeing statement:', freeError);
          }
          console.error('Database get error:', error);
          console.error('Error message:', error?.message);
          console.error('Error name:', error?.name);
          console.error('SQL:', sql);
          console.error('Params:', params);
          if (error?.stack) {
            console.error('Error stack:', error.stack);
          }
          throw error;
        }
      },
      all: (...params: any[]) => {
        // Create a new statement each time to avoid reuse issues
        const stmt = this.db.prepare(sql);
        try {
          const results: any[] = [];
          if (params && params.length > 0) {
            stmt.bind(params);
          }
          const columns = stmt.getColumnNames();
          while (stmt.step()) {
            const values = stmt.get();
            const row: any = {};
            columns.forEach((col, i) => {
              const key = col.toLowerCase();
              row[key] = values[i];
              // Also add original column name for compatibility
              row[col] = values[i];
            });
            results.push(row);
          }
          stmt.free();
          return results;
        } catch (error: any) {
          try {
            stmt.free();
          } catch (freeError) {
            // Ignore errors when freeing
            console.warn('Error freeing statement:', freeError);
          }
          console.error('Database all error:', error);
          console.error('Error message:', error?.message);
          console.error('Error name:', error?.name);
          console.error('SQL:', sql);
          console.error('Params:', params);
          if (error?.stack) {
            console.error('Error stack:', error.stack);
          }
          throw error;
        }
      },
    };
  }

  exec(sql: string) {
    try {
      // sql.js exec executes SQL and returns results (we ignore results for DDL)
      this.db.exec(sql);
      this.saveDatabase();
    } catch (error) {
      console.error('Database exec error:', error);
      throw error;
    }
  }

  pragma(value: string) {
    // sql.js doesn't support pragma the same way, but we can ignore WAL mode
    // For sql.js, we don't need explicit WAL mode
  }

  private saveDatabase() {
    try {
      if (sqlDb) {
        const data = sqlDb.export();
        const buffer = Buffer.from(data);
        fs.writeFileSync(dbPath, buffer);
      }
    } catch (error) {
      console.error('Error saving database:', error);
    }
  }
}

// Export singleton database wrapper
let db: DatabaseWrapper | null = null;

export function getDb(): DatabaseWrapper {
  if (!db || !dbInitialized) {
    throw new Error('Database not initialized. Call initializeDatabase() first.');
  }
  return db;
}

// Initialize database (async)
export async function initializeDatabase() {
  if (dbInitialized) return;

  try {
    const SQL = await initSqlJs({
      locateFile: (file: string) => {
        try {
          return require.resolve(`sql.js/dist/${file}`);
        } catch {
          // Fallback to node_modules path
          return path.join(__dirname, '../../../node_modules/sql.js/dist/', file);
        }
      }
    });

    // Try to load existing database, or create new one
    if (fs.existsSync(dbPath)) {
      const buffer = fs.readFileSync(dbPath);
      sqlDb = new SQL.Database(buffer);
    } else {
      sqlDb = new SQL.Database();
    }

    db = new DatabaseWrapper(sqlDb);
    dbInitialized = true;

    // Initialize schema
    // Users table
    db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        wallet_address TEXT UNIQUE NOT NULL,
        ip_address TEXT,
        created_at DATETIME DEFAULT (datetime('now')),
        is_banned BOOLEAN DEFAULT 0
      )
    `);

    // Games table
    db.exec(`
      CREATE TABLE IF NOT EXISTS games (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        paragraph_text TEXT NOT NULL,
        prize_pool_sol REAL NOT NULL,
        join_start_time DATETIME NOT NULL,
        join_end_time DATETIME NOT NULL,
        start_time DATETIME NOT NULL,
        end_time DATETIME NOT NULL,
        status TEXT DEFAULT 'joining',
        created_at DATETIME DEFAULT (datetime('now'))
      )
    `);

    // Game participants table
    db.exec(`
      CREATE TABLE IF NOT EXISTS game_participants (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        wpm REAL DEFAULT 0,
        accuracy REAL DEFAULT 0,
        words_typed INTEGER DEFAULT 0,
        errors_count INTEGER DEFAULT 0,
        started_at DATETIME,
        finished_at DATETIME,
        is_disqualified BOOLEAN DEFAULT 0,
        disqualification_reason TEXT,
        FOREIGN KEY (game_id) REFERENCES games(id),
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `);

    // Rewards table
    db.exec(`
      CREATE TABLE IF NOT EXISTS rewards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        sol_amount REAL NOT NULL,
        transaction_signature TEXT,
        solscan_url TEXT,
        distributed_at DATETIME,
        FOREIGN KEY (game_id) REFERENCES games(id),
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `);

    // IP tracking table
    db.exec(`
      CREATE TABLE IF NOT EXISTS ip_tracking (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ip_address TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        game_id INTEGER NOT NULL,
        timestamp DATETIME DEFAULT (datetime('now')),
        FOREIGN KEY (user_id) REFERENCES users(id),
        FOREIGN KEY (game_id) REFERENCES games(id)
      )
    `);

    // Typing events table
    db.exec(`
      CREATE TABLE IF NOT EXISTS typing_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        game_id INTEGER NOT NULL,
        user_id INTEGER NOT NULL,
        event_type TEXT NOT NULL,
        timestamp DATETIME DEFAULT (datetime('now')),
        data TEXT,
        FOREIGN KEY (game_id) REFERENCES games(id),
        FOREIGN KEY (user_id) REFERENCES users(id)
      )
    `);

    // Create indexes for better performance
    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_users_wallet ON users(wallet_address);
      CREATE INDEX IF NOT EXISTS idx_games_status ON games(status);
      CREATE INDEX IF NOT EXISTS idx_participants_game ON game_participants(game_id);
      CREATE INDEX IF NOT EXISTS idx_rewards_game ON rewards(game_id);
      CREATE INDEX IF NOT EXISTS idx_ip_tracking_ip ON ip_tracking(ip_address);
      CREATE INDEX IF NOT EXISTS idx_typing_events_user ON typing_events(user_id, game_id);
    `);

    // Migration: Add join_start_time and join_end_time columns if they don't exist
    try {
      db.prepare('SELECT join_start_time, join_end_time FROM games LIMIT 1').get();
    } catch (error: any) {
      if (error.message && error.message.includes('no such column')) {
        try {
          console.log('Adding join_start_time and join_end_time columns to games table...');
          db.exec(`
            ALTER TABLE games ADD COLUMN join_start_time DATETIME;
            ALTER TABLE games ADD COLUMN join_end_time DATETIME;
          `);
          // Update existing games to have join times equal to start_time
          db.exec(`
            UPDATE games 
            SET join_start_time = start_time, 
                join_end_time = start_time 
            WHERE join_start_time IS NULL OR join_end_time IS NULL
          `);
          db.saveDatabase();
          console.log('Migration complete: Added join_start_time and join_end_time columns');
        } catch (migrationError: any) {
          console.error('Migration error:', migrationError);
        }
      }
    }

    // Migration: Add chars_typed column if it doesn't exist
    try {
      // Try to query the column to see if it exists
      db.prepare('SELECT chars_typed FROM game_participants LIMIT 1').get();
      // If we get here, column exists
    } catch (error: any) {
      // Column doesn't exist, add it
      if (error.message && error.message.includes('no such column')) {
        try {
          db.exec(`ALTER TABLE game_participants ADD COLUMN chars_typed INTEGER DEFAULT 0`);
          console.log('Added chars_typed column to game_participants table');
          // exec() automatically saves via saveDatabase() in the wrapper
        } catch (alterError: any) {
          // Column might already exist or other error
          if (alterError.message && !alterError.message.includes('duplicate column')) {
            console.error('Error adding chars_typed column:', alterError);
          }
        }
      }
    }

    console.log('Database initialized successfully');
  } catch (error) {
    console.error('Error initializing database:', error);
    throw error;
  }
}

// Default export for backwards compatibility (will throw if not initialized)
export default getDb;
