import { reply } from "./assistant";
import type { Env } from "./env";
import { Store, type User } from "./store";
import { Telegram, TelegramError, type TelegramUser, type Update } from "./telegram";
import { formatManila, formatMinute, tomorrowMorning } from "./time";

const HOUR = 3_600_000;

const HELP = `Sabihin mo lang kung ano'ng kailangan mo. Halimbawa:
• "Remind me bukas 8am magbayad ng Meralco"
• "Every 15th, paalala sa renta"
• "Tandaan mo, birthday ni Mama March 3"
• "Pa-draft ng message sa landlord ko"

/reminders - mga naka-set na paalala
/memory - mga natatandaan ko tungkol sa 'yo
/brief 7am - oras ng morning brief (/brief off para patayin)
/privacy - paano ginagamit ang data mo
/delete - burahin lahat ng data mo`;

function privacyNotice(env: Env): string {
  const contact = env.CONTACT ? `\n\nMay tanong? ${env.CONTACT}` : "";
  return `Privacy, sa madaling salita:

• Test ito ng isang AI assistant. AI ang kausap mo, hindi tao, at pwede itong magkamali.
• Sine-save ko ang pangalan mo sa Telegram, mga message natin (30 days), mga reminder, at mga bagay na natatandaan ko. Naka-encrypt ang mga ito.
• Para makasagot, ipinapadala ang mga message mo sa Claude, ang AI ng Anthropic.
• Binibilang ko kung ilang message ang ginagamit mo kada araw para masukat ang test.
• Hindi ko ibinebenta ang data mo o ginagamit pang-train ng AI.
• Pwede mong burahin lahat anytime gamit ang /delete.

Huwag magpadala ng password, PIN, OTP o card number.${contact}`;
}

const NEEDS_INVITE = "Hi! Invite-only pa ang test na ito. Buksan mo ang invite link na ibinigay sa 'yo.";
const NEEDS_CONSENT = "Pindutin mo muna ang \"Sige, game!\" para makapagsimula tayo.";
const TEXT_ONLY = "Text pa lang ang nababasa ko sa ngayon. Pwede mo bang i-type?";
const FAILED = "Pasensya na, nagka-problema ako. Subukan mo ulit mamaya.";

export async function handleUpdate(env: Env, update: Update, now: number): Promise<void> {
  const store = new Store(env);
  if (!(await store.claimUpdate(update.update_id, now))) return;

  const telegram = new Telegram(env);
  const message = update.message;
  const callback = update.callback_query;
  const chatId = message?.chat.id ?? callback?.from.id;
  if (chatId === undefined) return;

  try {
    if (callback) {
      await handleButton(env, store, telegram, callback, now);
    } else if (message?.from && !message.from.is_bot && message.chat.type === "private") {
      await handleMessage(env, store, telegram, message.from, message.text, now);
    }
  } catch (error) {
    // Log what failed, never what the user wrote.
    console.error("update failed", error instanceof Error ? `${error.name}: ${error.message}` : error);
    if (error instanceof TelegramError) return;
    await telegram.send(chatId, FAILED);
  }
}

async function handleMessage(
  env: Env,
  store: Store,
  telegram: Telegram,
  from: TelegramUser,
  text: string | undefined,
  now: number,
): Promise<void> {
  const [command = "", ...args] = (text ?? "").trim().split(/\s+/);
  const name = command.startsWith("/") ? command.toLowerCase().split("@")[0] : null;

  if (name === "/stats" && String(from.id) === env.ADMIN_TELEGRAM_ID) {
    return telegram.send(from.id, await statsText(env, store, now));
  }
  if (name === "/privacy") return telegram.send(from.id, privacyNotice(env));

  const user = await store.getUser(from.id);
  if (!user) {
    if (name !== "/start" || args[0] !== env.INVITE_CODE) return telegram.send(from.id, NEEDS_INVITE);
    if (!(await store.inviteUser(from.id, from.first_name, Number(env.MAX_USERS), now))) {
      return telegram.send(from.id, "Salamat sa interes! Puno na ang test sa ngayon.");
    }
    return askConsent(env, telegram, from);
  }

  if (name === "/delete") {
    return telegram.send(from.id, "Buburahin ko lahat: messages, reminders at mga natatandaan ko. Hindi na ito maibabalik. Sigurado ka?", [
      { text: "Oo, burahin", data: "delete" },
      { text: "Huwag", data: "keep" },
    ]);
  }
  if (user.status === "invited") {
    return name === "/start" ? askConsent(env, telegram, from) : telegram.send(from.id, NEEDS_CONSENT);
  }
  // Someone who blocked the bot and came back.
  if (user.status === "blocked") await store.setStatus(user.id, "active");

  switch (name) {
    case "/start":
    case "/help":
      return telegram.send(user.id, HELP);
    case "/reminders":
      return telegram.send(user.id, await remindersText(store, user));
    case "/memory":
      return telegram.send(user.id, await memoryText(store, user));
    case "/brief":
      return telegram.send(user.id, await setBrief(store, user, args.join("")));
  }
  if (name) return telegram.send(user.id, `Hindi ko alam ang command na 'yan.\n\n${HELP}`);
  if (!text) return telegram.send(user.id, TEXT_ONLY);

  if ((await store.countMessage(user.id, now)) > Number(env.DAILY_MESSAGE_LIMIT)) {
    return telegram.send(user.id, "Naabot mo na ang limit para sa araw na ito. Usap ulit tayo bukas! Tuloy pa rin ang mga reminder mo.");
  }
  if ((await store.getSpend(now)) >= Number(env.MONTHLY_BUDGET_USD) * 1_000_000) {
    return telegram.send(user.id, "Naubos na ang budget ng test ngayong buwan, kaya hindi muna ako makakasagot. Tuloy pa rin ang mga reminder mo.");
  }

  await telegram.typing(user.id);
  await telegram.send(user.id, await reply(env, store, user, text, now));
}

function askConsent(env: Env, telegram: Telegram, from: TelegramUser): Promise<void> {
  return telegram.send(
    from.id,
    `Hi ${from.first_name}! Ako si ${env.BOT_NAME}, ang assistant mo para sa mga paalala, plano at kung anu-ano pa.\n\n${privacyNotice(env)}\n\nKung 18 pataas ka at okay sa 'yo ito, pindutin ang button.`,
    [{ text: "Sige, game!", data: "consent" }],
  );
}

async function handleButton(
  env: Env,
  store: Store,
  telegram: Telegram,
  callback: NonNullable<Update["callback_query"]>,
  now: number,
): Promise<void> {
  const user = await store.getUser(callback.from.id);
  if (!user) return telegram.answerButton(callback.id);
  const [action, idText, dueText] = (callback.data ?? "").split(":");
  const removeButtons = async () => {
    if (callback.message) {
      await telegram.removeButtons(callback.message.chat.id, callback.message.message_id);
    }
  };

  switch (action) {
    case "consent":
      await telegram.answerButton(callback.id);
      if (user.status === "invited") {
        await store.setStatus(user.id, "active");
        await telegram.send(user.id, `Ayos! Simulan na natin.\n\n${HELP}`);
      }
      return removeButtons();
    case "delete":
      await store.deleteUser(user.id);
      await telegram.answerButton(callback.id);
      await telegram.send(user.id, "Nabura na ang lahat ng data mo. Salamat sa pagsali!");
      return removeButtons();
    case "keep":
      await telegram.answerButton(callback.id, "Okay, walang binura.");
      return removeButtons();
    case "done":
    case "hour":
    case "tomorrow": {
      const reminder = await store.getReminder(user.id, Number(idText));
      let note: string;
      if (!reminder) {
        note = "Tapos na o nabura na ang reminder na ito.";
      } else if (reminder.dueAt !== Number(dueText)) {
        // The button belongs to an earlier time; don't touch the coming one.
        note = `Noted! Ang susunod: ${formatManila(reminder.dueAt)}.`;
      } else if (action === "done") {
        const next = await store.completeReminder(reminder, now);
        note = next === null ? "Ayos, tapos na!" : `Ayos! Ang susunod: ${formatManila(next)}.`;
      } else {
        const at = action === "hour" ? now + HOUR : tomorrowMorning(now);
        await store.snoozeReminder(reminder.id, at);
        note = `Sige, ipapaalala ko ulit: ${formatManila(at)}.`;
      }
      await telegram.answerButton(callback.id);
      await telegram.send(user.id, note);
      return removeButtons();
    }
    default:
      return telegram.answerButton(callback.id);
  }
}

async function remindersText(store: Store, user: User): Promise<string> {
  const reminders = await store.getOpenReminders(user.id);
  if (reminders.length === 0) return "Wala kang naka-set na reminder.";
  const repeats = { none: "", daily: " (araw-araw)", weekly: " (linggo-linggo)", monthly: " (buwan-buwan)" };
  const lines = reminders.map((r) => `• ${formatManila(r.dueAt)}${repeats[r.repeat]}: ${r.text}`);
  return `Mga reminder mo:\n${lines.join("\n")}\n\nSabihin mo lang kung may gusto kang baguhin o burahin.`;
}

async function memoryText(store: Store, user: User): Promise<string> {
  const memories = await store.getMemories(user.id);
  if (memories.length === 0) return "Wala pa akong natatandaan tungkol sa 'yo.";
  const lines = memories.map((m) => `• ${m.fact}`);
  return `Ito ang natatandaan ko:\n${lines.join("\n")}\n\nSabihin mo lang kung may gusto kang ipabura.`;
}

/** Accepts "7am", "7:30am", "19:00" and "off". */
export function parseBriefTime(value: string): number | "off" | null {
  const input = value.toLowerCase();
  if (input === "off") return "off";
  const match = /^(\d{1,2})(?::(\d{2}))?(am|pm)?$/.exec(input);
  if (!match) return null;
  let hour = Number(match[1]);
  const minute = Number(match[2] ?? 0);
  if (match[3]) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (match[3] === "pm" ? 12 : 0);
  }
  return hour < 24 && minute < 60 ? hour * 60 + minute : null;
}

async function setBrief(store: Store, user: User, value: string): Promise<string> {
  if (!value) {
    return user.briefMinute === null
      ? "Naka-off ang morning brief mo. I-type ang /brief 7am para buksan."
      : `${formatMinute(user.briefMinute)} ang morning brief mo. I-type ang /brief 6:30am para baguhin, o /brief off para patayin.`;
  }
  const time = parseBriefTime(value);
  if (time === null) return "Hindi ko nabasa ang oras. Subukan mo: /brief 7am";
  await store.setBriefMinute(user.id, time === "off" ? null : time);
  return time === "off"
    ? "Naka-off na ang morning brief."
    : `Sige, ${formatMinute(time)} ang morning brief mo tuwing may naka-schedule ka.`;
}

async function statsText(env: Env, store: Store, now: number): Promise<string> {
  const stats = await store.getStats(now);
  const spend = (await store.getSpend(now)) / 1_000_000;
  return `Test stats
Joined: ${stats.joined} of ${env.MAX_USERS}
Active today: ${stats.today}
Active in the last 7 days: ${stats.week}
Messages in the last 7 days: ${stats.weekMessages}
Reached week two: ${stats.reachedWeekTwo}
Used it in week two: ${stats.usedInWeekTwo} (goal: 10)
AI cost this month: $${spend.toFixed(2)} of $${env.MONTHLY_BUDGET_USD}`;
}
