import { decrypt, encrypt } from "./crypto";
import type { Env } from "./env";
import {
  followUpAt,
  manilaDay,
  manilaDayOfMonth,
  MAX_SENDS,
  nextOccurrence,
  type Repeat,
} from "./time";

export interface User {
  id: number;
  name: string;
  status: "invited" | "active" | "blocked";
  briefMinute: number | null;
}

export interface Reminder {
  id: number;
  userId: number;
  text: string;
  repeat: Repeat;
  anchorDay: number;
  dueAt: number;
  nextSendAt: number | null;
  sends: number;
}

export interface Memory {
  id: number;
  fact: string;
}

interface UserRow {
  id: number;
  name_enc: string;
  status: User["status"];
  brief_minute: number | null;
}

interface ReminderRow {
  id: number;
  user_id: number;
  text_enc: string;
  repeat: Repeat;
  anchor_day: number;
  due_at: number;
  next_send_at: number | null;
  sends: number;
}

const DAY = 86_400_000;
const HISTORY_LIMIT = 20;
const MESSAGE_RETENTION = 30 * DAY;
export const MAX_MEMORIES = 50;
export const MAX_OPEN_REMINDERS = 50;
const DEFAULT_BRIEF_MINUTE = 7 * 60;

export class Store {
  private readonly db: D1Database;
  private readonly key: string;

  constructor(env: Env) {
    this.db = env.DB;
    this.key = env.DATA_KEY;
  }

  /** Returns false if this Telegram update was already handled. */
  async claimUpdate(updateId: number, now: number): Promise<boolean> {
    const result = await this.db
      .prepare("INSERT OR IGNORE INTO processed_updates (update_id, created_at) VALUES (?, ?)")
      .bind(updateId, now)
      .run();
    return result.meta.changes === 1;
  }

  // Users

  async getUser(id: number): Promise<User | null> {
    const row = await this.db
      .prepare("SELECT id, name_enc, status, brief_minute FROM users WHERE id = ?")
      .bind(id)
      .first<UserRow>();
    if (!row) return null;
    return {
      id: row.id,
      name: await decrypt(this.key, row.name_enc),
      status: row.status,
      briefMinute: row.brief_minute,
    };
  }

  /** Adds an invited user. Returns false if the test is full. */
  async inviteUser(id: number, name: string, maxUsers: number, now: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO users (id, name_enc, status, brief_minute, joined_at)
         SELECT ?, ?, 'invited', ?, ? WHERE (SELECT COUNT(*) FROM users) < ?`,
      )
      .bind(id, await encrypt(this.key, name), DEFAULT_BRIEF_MINUTE, now, maxUsers)
      .run();
    return result.meta.changes === 1;
  }

  async setStatus(id: number, status: User["status"]): Promise<void> {
    await this.db.prepare("UPDATE users SET status = ? WHERE id = ?").bind(status, id).run();
  }

  async setBriefMinute(id: number, minute: number | null): Promise<void> {
    await this.db.prepare("UPDATE users SET brief_minute = ? WHERE id = ?").bind(minute, id).run();
  }

  async deleteUser(id: number): Promise<void> {
    await this.db.batch(
      ["messages", "memories", "reminders", "daily_usage"]
        .map((table) => this.db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(id))
        .concat(this.db.prepare("DELETE FROM users WHERE id = ?").bind(id)),
    );
  }

  // Conversation

  async addTurn(userId: number, user: string, assistant: string, now: number): Promise<void> {
    const insert = "INSERT INTO messages (user_id, role, content_enc, created_at) VALUES (?, ?, ?, ?)";
    await this.db.batch([
      this.db.prepare(insert).bind(userId, "user", await encrypt(this.key, user), now),
      this.db.prepare(insert).bind(userId, "assistant", await encrypt(this.key, assistant), now),
    ]);
  }

  async getHistory(userId: number): Promise<{ role: "user" | "assistant"; content: string }[]> {
    const { results } = await this.db
      .prepare("SELECT role, content_enc FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT ?")
      .bind(userId, HISTORY_LIMIT)
      .all<{ role: "user" | "assistant"; content_enc: string }>();
    return Promise.all(
      results.reverse().map(async (row) => ({
        role: row.role,
        content: await decrypt(this.key, row.content_enc),
      })),
    );
  }

  // Memory

  async getMemories(userId: number): Promise<Memory[]> {
    const { results } = await this.db
      .prepare("SELECT id, fact_enc FROM memories WHERE user_id = ? ORDER BY id")
      .bind(userId)
      .all<{ id: number; fact_enc: string }>();
    return Promise.all(
      results.map(async (row) => ({ id: row.id, fact: await decrypt(this.key, row.fact_enc) })),
    );
  }

  /** Returns false if the user's memory is full. */
  async addMemory(userId: number, fact: string, now: number): Promise<boolean> {
    const result = await this.db
      .prepare(
        `INSERT INTO memories (user_id, fact_enc, created_at)
         SELECT ?, ?, ? WHERE (SELECT COUNT(*) FROM memories WHERE user_id = ?) < ?`,
      )
      .bind(userId, await encrypt(this.key, fact), now, userId, MAX_MEMORIES)
      .run();
    return result.meta.changes === 1;
  }

  async deleteMemory(userId: number, id: number): Promise<boolean> {
    const result = await this.db
      .prepare("DELETE FROM memories WHERE id = ? AND user_id = ?")
      .bind(id, userId)
      .run();
    return result.meta.changes === 1;
  }

  // Reminders

  private async toReminder(row: ReminderRow): Promise<Reminder> {
    return {
      id: row.id,
      userId: row.user_id,
      text: await decrypt(this.key, row.text_enc),
      repeat: row.repeat,
      anchorDay: row.anchor_day,
      dueAt: row.due_at,
      nextSendAt: row.next_send_at,
      sends: row.sends,
    };
  }

  /** Returns the new id, or null if the user has too many open reminders. */
  async addReminder(
    userId: number,
    text: string,
    dueAt: number,
    repeat: Repeat,
  ): Promise<number | null> {
    const row = await this.db
      .prepare(
        `INSERT INTO reminders (user_id, text_enc, repeat, anchor_day, due_at, next_send_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE (SELECT COUNT(*) FROM reminders WHERE user_id = ? AND status = 'open') < ?
         RETURNING id`,
      )
      .bind(
        userId,
        await encrypt(this.key, text),
        repeat,
        manilaDayOfMonth(dueAt),
        dueAt,
        dueAt,
        userId,
        MAX_OPEN_REMINDERS,
      )
      .first<{ id: number }>();
    return row?.id ?? null;
  }

  async getReminder(userId: number, id: number): Promise<Reminder | null> {
    const row = await this.db
      .prepare("SELECT * FROM reminders WHERE id = ? AND user_id = ? AND status = 'open'")
      .bind(id, userId)
      .first<ReminderRow>();
    return row && this.toReminder(row);
  }

  async getOpenReminders(userId: number, dueBefore = Number.MAX_SAFE_INTEGER): Promise<Reminder[]> {
    const { results } = await this.db
      .prepare(
        "SELECT * FROM reminders WHERE user_id = ? AND status = 'open' AND due_at < ? ORDER BY due_at",
      )
      .bind(userId, dueBefore)
      .all<ReminderRow>();
    return Promise.all(results.map((row) => this.toReminder(row)));
  }

  /** Marks this occurrence done. A repeating reminder moves to its next date. */
  async completeReminder(reminder: Reminder, now: number): Promise<number | null> {
    if (reminder.repeat === "none") {
      await this.db.prepare("UPDATE reminders SET status = 'done' WHERE id = ?").bind(reminder.id).run();
      return null;
    }
    const next = nextOccurrence(reminder.dueAt, reminder.repeat, reminder.anchorDay, now);
    await this.db
      .prepare("UPDATE reminders SET due_at = ?, next_send_at = ?, sends = 0 WHERE id = ?")
      .bind(next, next, reminder.id)
      .run();
    return next;
  }

  /** Asks again at `at` without changing a repeating reminder's schedule. */
  async snoozeReminder(id: number, at: number): Promise<void> {
    await this.db
      .prepare("UPDATE reminders SET next_send_at = ?, sends = 0 WHERE id = ?")
      .bind(at, id)
      .run();
  }

  async rescheduleReminder(id: number, dueAt: number): Promise<void> {
    await this.db
      .prepare("UPDATE reminders SET due_at = ?, next_send_at = ?, anchor_day = ?, sends = 0 WHERE id = ?")
      .bind(dueAt, dueAt, manilaDayOfMonth(dueAt), id)
      .run();
  }

  async deleteReminder(userId: number, id: number): Promise<boolean> {
    const result = await this.db
      .prepare("DELETE FROM reminders WHERE id = ? AND user_id = ? AND status = 'open'")
      .bind(id, userId)
      .run();
    return result.meta.changes === 1;
  }

  async getRemindersToSend(now: number, limit: number): Promise<Reminder[]> {
    const { results } = await this.db
      .prepare(
        `SELECT r.* FROM reminders r JOIN users u ON u.id = r.user_id
         WHERE r.status = 'open' AND r.next_send_at <= ? AND u.status = 'active'
         ORDER BY r.next_send_at LIMIT ?`,
      )
      .bind(now, limit)
      .all<ReminderRow>();
    return Promise.all(results.map((row) => this.toReminder(row)));
  }

  /**
   * Records a send before it happens, so two overlapping runs can't both send it.
   * Returns false if another run got there first.
   */
  async claimReminder(reminder: Reminder, now: number): Promise<boolean> {
    const sends = reminder.sends + 1;
    let { dueAt } = reminder;
    let nextSendAt: number | null = sends < MAX_SENDS ? followUpAt(now) : null;
    let storedSends = sends;
    if (reminder.repeat !== "none") {
      const next = nextOccurrence(reminder.dueAt, reminder.repeat, reminder.anchorDay, now);
      if (nextSendAt === null || nextSendAt >= next) {
        dueAt = next;
        nextSendAt = next;
        storedSends = 0;
      }
    }
    const result = await this.db
      .prepare(
        `UPDATE reminders SET due_at = ?, next_send_at = ?, sends = ?
         WHERE id = ? AND status = 'open' AND next_send_at = ?`,
      )
      .bind(dueAt, nextSendAt, storedSends, reminder.id, reminder.nextSendAt)
      .run();
    return result.meta.changes === 1;
  }

  /** Puts a reminder back after a failed send, to try again at `retryAt`. */
  async restoreReminder(reminder: Reminder, retryAt: number): Promise<void> {
    await this.db
      .prepare("UPDATE reminders SET due_at = ?, next_send_at = ?, sends = ? WHERE id = ?")
      .bind(reminder.dueAt, retryAt, reminder.sends, reminder.id)
      .run();
  }

  // Morning brief

  /** Claims users whose brief time came within the last hour and who haven't had one today. */
  async claimBriefs(day: string, minute: number, limit: number): Promise<number[]> {
    const { results } = await this.db
      .prepare(
        `UPDATE users SET last_brief_day = ?1 WHERE id IN (
           SELECT id FROM users
           WHERE status = 'active' AND brief_minute <= ?2 AND brief_minute > ?2 - 60
             AND (last_brief_day IS NULL OR last_brief_day <> ?1)
           LIMIT ?3)
         RETURNING id`,
      )
      .bind(day, minute, limit)
      .all<{ id: number }>();
    return results.map((row) => row.id);
  }

  // Limits and cost

  /** Counts a message and returns today's total for the user. */
  async countMessage(userId: number, now: number): Promise<number> {
    const row = await this.db
      .prepare(
        `INSERT INTO daily_usage (user_id, day, messages) VALUES (?, ?, 1)
         ON CONFLICT (user_id, day) DO UPDATE SET messages = messages + 1
         RETURNING messages`,
      )
      .bind(userId, manilaDay(now))
      .first<{ messages: number }>();
    return row!.messages;
  }

  async addSpend(microUsd: number, now: number): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO spend (month, micro_usd) VALUES (?, ?)
         ON CONFLICT (month) DO UPDATE SET micro_usd = micro_usd + excluded.micro_usd`,
      )
      .bind(manilaDay(now).slice(0, 7), Math.ceil(microUsd))
      .run();
  }

  async getSpend(now: number): Promise<number> {
    const row = await this.db
      .prepare("SELECT micro_usd FROM spend WHERE month = ?")
      .bind(manilaDay(now).slice(0, 7))
      .first<{ micro_usd: number }>();
    return row?.micro_usd ?? 0;
  }

  /** Counts for /stats. "Week two" is days 8 to 14 after joining. */
  async getStats(now: number) {
    const day = (ms: number) => manilaDay(ms);
    const row = await this.db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM users WHERE status <> 'invited') AS joined,
           (SELECT COUNT(DISTINCT user_id) FROM daily_usage WHERE day = ?1) AS today,
           (SELECT COUNT(DISTINCT user_id) FROM daily_usage WHERE day > ?2) AS week,
           (SELECT COALESCE(SUM(messages), 0) FROM daily_usage WHERE day > ?2) AS weekMessages,
           (SELECT COUNT(*) FROM users WHERE status <> 'invited' AND joined_at <= ?3) AS reachedWeekTwo,
           (SELECT COUNT(DISTINCT u.id) FROM users u JOIN daily_usage d ON d.user_id = u.id
             WHERE julianday(d.day) - julianday(date((u.joined_at + 28800000) / 1000, 'unixepoch'))
               BETWEEN 7 AND 13) AS usedInWeekTwo`,
      )
      .bind(day(now), day(now - 7 * DAY), now - 7 * DAY)
      .first<{
        joined: number;
        today: number;
        week: number;
        weekMessages: number;
        reachedWeekTwo: number;
        usedInWeekTwo: number;
      }>();
    return row!;
  }

  async deleteOldData(now: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM messages WHERE created_at < ?").bind(now - MESSAGE_RETENTION),
      this.db.prepare("DELETE FROM reminders WHERE status = 'done' AND due_at < ?").bind(now - MESSAGE_RETENTION),
      this.db.prepare("DELETE FROM processed_updates WHERE created_at < ?").bind(now - 2 * DAY),
    ]);
  }
}
