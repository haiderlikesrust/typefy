# Migration to sql.js

The database has been migrated from `better-sqlite3` to `sql.js` to avoid native compilation issues on Windows.

## Changes Made

1. **Package**: Replaced `better-sqlite3` with `sql.js`
2. **Database Module**: Updated `backend/src/models/database.ts` to use sql.js API
3. **All Database Calls**: Updated to use `getDb()` function instead of direct `db` import

## Benefits

- ✅ **No Native Compilation**: Pure JavaScript, works on all platforms
- ✅ **No Build Tools Required**: No need for Visual Studio Build Tools or Python
- ✅ **Easier Installation**: Just `npm install` works everywhere

## Trade-offs

- ⚠️ **Slightly Slower**: sql.js is slower than native better-sqlite3, but still fast enough for this use case
- ⚠️ **Larger Bundle**: The WASM file is included (~1MB), but only loaded once at startup

## Installation

Just run:

```bash
cd backend
npm install
```

No additional build steps required!

## Usage

The API remains the same - all database operations work exactly as before:

```typescript
import { getDb } from '../models/database';

const db = getDb();
const user = db.prepare('SELECT * FROM users WHERE id = ?').get(1);
```

The database is automatically saved to disk after each write operation.

