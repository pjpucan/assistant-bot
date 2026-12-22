import type { Env } from "./env";
import { type Reminder, Store } from "./store";
import { type Button, Telegram, TelegramError } from "./telegram";
import { endOfManilaDay, formatManila, manilaDay, manilaMinute } from "./time";

// The Workers free plan allows 50 outside requests per run. Anything over
// these limits goes out on the next run, a minute later.
const REMINDERS_PER_RUN = 25;
const BRIEFS_PER_RUN = 15;
const RETRY_AFTER = 5 * 60_000;

export async function runSchedule(env: Env, now: number): Promise<void> {
  const store = new Store(env);
  const telegram = new Telegram(env);

  for (const reminder of await store.getRemindersToSend(now, REMINDERS_PER_RUN)) {
    await sendReminder(store, telegram, reminder, now);
  }

  const minute = manilaMinute(now);
  for (const userId of await store.claimBriefs(manilaDay(now), minute, BRIEFS_PER_RUN)) {
    await sendBrief(store, telegram, userId, now);
  }

  if (minute === 3 * 60) await store.deleteOldData(now);
}

async function sendReminder(store: Store, telegram: Telegram, reminder: Reminder, now: number): Promise<void> {
  if (!(await store.claimReminder(reminder, now))) return;
  const text =
    reminder.sends === 0
      ? `⏰ Paalala: ${reminder.text}`
      : `Kumusta, nagawa mo na ba ito?\n${reminder.text}`;
  const key = `${reminder.id}:${reminder.dueAt}`;
  const buttons: Button[] = [
    { text: "Tapos na ✅", data: `done:${key}` },
    { text: "1 hour", data: `hour:${key}` },
    { text: "Bukas", data: `tomorrow:${key}` },
  ];
  try {
    await telegram.send(reminder.userId, text, buttons);
  } catch (error) {
    await handleSendFailure(store, reminder.userId, error);
    await store.restoreReminder(reminder, now + RETRY_AFTER);
  }
}

async function sendBrief(store: Store, telegram: Telegram, userId: number, now: number): Promise<void> {
  const reminders = await store.getOpenReminders(userId, endOfManilaDay(now));
  if (reminders.length === 0) return;
  const startOfDay = endOfManilaDay(now) - 86_400_000;
  const list = (items: Reminder[]) => items.map((r) => `• ${formatManila(r.dueAt)}: ${r.text}`).join("\n");
  const today = reminders.filter((r) => r.dueAt >= startOfDay);
  const late = reminders.filter((r) => r.dueAt < startOfDay);
  const sections = ["Magandang umaga! ☀️"];
  if (today.length > 0) sections.push(`Ngayong araw:\n${list(today)}`);
  if (late.length > 0) sections.push(`Hindi pa tapos:\n${list(late)}`);
  try {
    await telegram.send(userId, sections.join("\n\n"));
  } catch (error) {
    await handleSendFailure(store, userId, error);
  }
}

async function handleSendFailure(store: Store, userId: number, error: unknown): Promise<void> {
  console.error("send failed", error instanceof Error ? `${error.name}: ${error.message}` : error);
  // 403 means the user blocked the bot. Stop sending until they write again.
  if (error instanceof TelegramError && error.code === 403) await store.setStatus(userId, "blocked");
}
