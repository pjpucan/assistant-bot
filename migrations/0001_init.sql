-- Columns ending in _enc hold text encrypted by the app (see src/crypto.ts).
-- Times are Unix milliseconds in UTC.

CREATE TABLE users (
  id INTEGER PRIMARY KEY,           -- Telegram user id
  name_enc TEXT,
  status TEXT NOT NULL,             -- invited | active | blocked
  brief_minute INTEGER,             -- minutes after midnight, Manila; NULL = off
  last_brief_day TEXT,
  joined_at INTEGER NOT NULL
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,               -- user | assistant
  content_enc TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX messages_user ON messages(user_id, id);

CREATE TABLE memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fact_enc TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX memories_user ON memories(user_id);

CREATE TABLE reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text_enc TEXT NOT NULL,
  repeat TEXT NOT NULL,             -- none | daily | weekly | monthly
  anchor_day INTEGER NOT NULL,      -- day of month for monthly reminders
  due_at INTEGER NOT NULL,          -- when this occurrence is due
  next_send_at INTEGER,             -- next message to send; NULL = stop asking
  sends INTEGER NOT NULL DEFAULT 0, -- messages sent for this occurrence
  status TEXT NOT NULL DEFAULT 'open' -- open | done
);
CREATE INDEX reminders_next ON reminders(status, next_send_at);
CREATE INDEX reminders_user ON reminders(user_id, status, due_at);

CREATE TABLE daily_usage (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                -- Manila date
  messages INTEGER NOT NULL,
  PRIMARY KEY (user_id, day)
);

-- Total AI spend. Holds no personal data, so it survives /delete.
CREATE TABLE spend (
  month TEXT PRIMARY KEY,
  micro_usd INTEGER NOT NULL
);

-- Telegram can deliver the same update twice.
CREATE TABLE processed_updates (
  update_id INTEGER PRIMARY KEY,
  created_at INTEGER NOT NULL
);
