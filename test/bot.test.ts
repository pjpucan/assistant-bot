// Runs the real Worker with a real local D1 database. Telegram and Claude are
// replaced by a local server that records what the Worker sends them.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createTestHarness } from "wrangler";
import type { Env } from "../src/env";
import { parseManila, toManilaLocal } from "../src/time";

const MINUTE = 60_000;
const DAY = 86_400_000;
const USER = 1001;
const ADMIN = 9;

type Json = Record<string, any>;
type Step = { text: string } | { tool: string; input: Json } | { stop: string } | { status: number };

const harness = createTestHarness();
let server: Server;
let db: D1Database;
let sent: { method: string; body: Json }[] = [];
let claudeCalls: Json[] = [];
let claudeSteps: Step[] = [];
let telegramFailure: number | null = null;
let updateId = 0;

beforeAll(async () => {
  server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw) as Json;
    const send = (status: number, json: Json) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(json));
    };
    if (request.url!.startsWith("/v1/messages")) {
      claudeCalls.push(body);
      const step = claudeSteps.shift() ?? { text: "Okay!" };
      if ("status" in step) return send(step.status, { type: "error", error: { type: "api_error", message: "x" } });
      const content =
        "tool" in step
          ? [{ type: "tool_use", id: `toolu_${claudeCalls.length}`, name: step.tool, input: step.input }]
          : "text" in step
            ? [{ type: "text", text: step.text }]
            : [];
      return send(200, {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: body.model,
        content,
        stop_reason: "tool" in step ? "tool_use" : "stop" in step ? step.stop : "end_turn",
        usage: { input_tokens: 2000, output_tokens: 100 },
      });
    }
    const method = request.url!.split("/").pop()!;
    if (telegramFailure && method === "sendMessage") {
      return send(telegramFailure, { ok: false, description: "failed" });
    }
    sent.push({ method, body });
    send(200, { ok: true, result: {} });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  await harness.update({
    workers: [
      {
        configPath: "./wrangler.toml",
        vars: {
          MAX_USERS: "3",
          DAILY_MESSAGE_LIMIT: "5",
          MONTHLY_BUDGET_USD: "1",
          TELEGRAM_API_BASE: base,
          ANTHROPIC_BASE_URL: base,
        },
        secrets: {
          TELEGRAM_BOT_TOKEN: "token",
          TELEGRAM_WEBHOOK_SECRET: "hook",
          ANTHROPIC_API_KEY: "key",
          DATA_KEY: Buffer.alloc(32, 7).toString("base64"),
          INVITE_CODE: "tropa",
          ADMIN_TELEGRAM_ID: String(ADMIN),
        },
      },
    ],
  });
  await harness.listen();
  const worker = harness.getWorker<Env>();
  await worker.applyD1Migrations("DB");
  db = (await worker.getEnv()).DB;
}, 60_000);

afterAll(async () => {
  await harness.close();
  server?.close();
});

beforeEach(async () => {
  for (const table of ["messages", "memories", "reminders", "daily_usage", "users", "spend"]) {
    await db.prepare(`DELETE FROM ${table}`).run();
  }
  sent = [];
  claudeCalls = [];
  claudeSteps = [];
  telegramFailure = null;
});

const texts = () => sent.filter((s) => s.method === "sendMessage").map((s) => s.body.text as string);
const lastText = () => texts().at(-1);

async function post(update: Json, secret = "hook") {
  return harness.fetch("/telegram", {
    method: "POST",
    headers: { "x-telegram-bot-api-secret-token": secret },
    body: JSON.stringify(update),
  });
}

function message(text: string | undefined, from = USER, type = "private") {
  return {
    update_id: ++updateId,
    message: {
      message_id: updateId,
      from: { id: from, first_name: "Ana", is_bot: false },
      chat: { id: from, type },
      text,
    },
  };
}

const say = (text: string | undefined, from = USER) => post(message(text, from));

const tap = (data: string, from = USER) =>
  post({
    update_id: ++updateId,
    callback_query: {
      id: "cb",
      from: { id: from, first_name: "Ana", is_bot: false },
      data,
      message: { message_id: 1, chat: { id: from } },
    },
  });

async function join(from = USER) {
  await say("/start tropa", from);
  await tap("consent", from);
  sent = [];
}

const tick = (now: number) =>
  harness.getWorker().scheduled({ cron: "* * * * *", scheduledTime: new Date(now) });

const tomorrowAt = (time: string) => `${toManilaLocal(Date.now() + DAY).slice(0, 10)}T${time}`;

async function addReminder(due: string, repeat = "none") {
  claudeSteps = [
    { tool: "create_reminder", input: { text: "Bayad Meralco", due_local: due, repeat } },
    { text: "Set na!" },
  ];
  await say("remind me");
  sent = [];
  return (await db.prepare("SELECT * FROM reminders").first<Json>())!;
}

const buttons = () => sent.at(-1)!.body.reply_markup.inline_keyboard[0] as { callback_data: string }[];

it("rejects calls that don't come from Telegram", async () => {
  expect((await post(message("hi"), "wrong")).status).toBe(403);
  expect(sent).toEqual([]);
});

it("lets in only invited people who agree, up to the limit", async () => {
  await say("hello");
  await say("/start wrong");
  expect(texts().every((t) => t.includes("Invite-only"))).toBe(true);
  expect(await db.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(0);

  await say("/start tropa");
  expect(lastText()).toContain("Claude");
  await say("hello");
  expect(lastText()).toContain("Sige, game!");
  expect(claudeCalls).toEqual([]);

  await tap("consent");
  await say("hello");
  expect(lastText()).toBe("Okay!");

  await say("/start tropa", 2);
  await say("/start tropa", 3);
  await say("/start tropa", 4);
  expect(lastText()).toContain("Puno na");
});

it("ignores groups and repeated deliveries", async () => {
  await join();
  await post(message("hi", USER, "group"));
  expect(claudeCalls).toHaveLength(0);
  const update = message("hi");
  await post(update);
  await post(update);
  expect(claudeCalls).toHaveLength(1);
  expect(texts()).toEqual(["Okay!"]);
});

it("remembers facts and past messages, and stores them encrypted", async () => {
  await join();
  claudeSteps = [{ tool: "remember", input: { fact: "Payday is the 15th" } }, { text: "Noted!" }];
  await say("sweldo ko every 15");
  await say("kailan sweldo ko?");

  const call = claudeCalls.at(-1)!;
  expect(call.system).toContain("Payday is the 15th");
  expect(call.messages).toEqual([
    { role: "user", content: "sweldo ko every 15" },
    { role: "assistant", content: "Noted!" },
    { role: "user", content: "kailan sweldo ko?" },
  ]);
  await say("/memory");
  expect(lastText()).toContain("Payday is the 15th");

  const stored = JSON.stringify([
    (await db.prepare("SELECT * FROM users").all()).results,
    (await db.prepare("SELECT * FROM messages").all()).results,
    (await db.prepare("SELECT * FROM memories").all()).results,
  ]);
  expect(stored).not.toMatch(/Ana|sweldo|Payday|Noted/);
});

it("keeps each person's data separate", async () => {
  await join();
  await join(2);
  const reminder = await addReminder(tomorrowAt("09:00"));
  claudeSteps = [{ tool: "delete_reminder", input: { id: reminder.id } }, { text: "Hindi ko nakita." }];
  await say("delete it", 2);
  await tap(`done:${reminder.id}:${reminder.due_at}`, 2);
  expect(JSON.stringify(claudeCalls.at(-1)!.messages.at(-1))).toContain("no open reminder");
  expect(await db.prepare("SELECT status FROM reminders").first("status")).toBe("open");
});

it("refuses a reminder in the past and tells Claude why", async () => {
  await join();
  claudeSteps = [
    { tool: "create_reminder", input: { text: "x", due_local: "2020-01-01T09:00", repeat: "none" } },
    { text: "Kailan po?" },
  ];
  await say("remind me");
  const result = claudeCalls.at(-1)!.messages.at(-1).content[0];
  expect(result).toMatchObject({ is_error: true });
  expect(JSON.stringify(result)).toContain("already passed");
  expect(await db.prepare("SELECT COUNT(*) AS n FROM reminders").first("n")).toBe(0);
});

it("sends a reminder once, follows up twice, then stops", async () => {
  await join();
  const due = parseManila(tomorrowAt("09:00"))!;
  await addReminder(tomorrowAt("09:00"));

  await tick(due - MINUTE);
  expect(sent).toEqual([]);
  await tick(due);
  await tick(due + MINUTE);
  expect(texts()).toEqual(["⏰ Paalala: Bayad Meralco"]);

  await tick(due + 240 * MINUTE);
  await tick(due + 480 * MINUTE);
  await tick(due + 720 * MINUTE);
  expect(texts()).toHaveLength(3);
  expect(lastText()).toContain("nagawa mo na ba");
});

it("sends one reminder when two runs overlap", async () => {
  await join();
  await addReminder(tomorrowAt("09:00"));
  const due = parseManila(tomorrowAt("09:00"))!;
  await Promise.all([tick(due), tick(due), tick(due)]);
  expect(texts()).toHaveLength(1);
});

it("handles the Done and later buttons", async () => {
  await join();
  await addReminder(tomorrowAt("09:00"));
  const due = parseManila(tomorrowAt("09:00"))!;
  await tick(due);
  const [done, hour] = buttons();

  await tap(hour!.callback_data);
  const nextSend = await db.prepare("SELECT next_send_at FROM reminders").first<number>("next_send_at");
  expect(Math.abs(nextSend! - (Date.now() + 60 * MINUTE))).toBeLessThan(MINUTE);

  await tap(done!.callback_data);
  expect(lastText()).toBe("Ayos, tapos na!");
  sent = [];
  await tick(due + 2 * DAY);
  expect(sent).toEqual([]);
});

it("moves a repeating reminder on, and an old button can't finish the new one", async () => {
  await join();
  await addReminder(tomorrowAt("09:00"), "daily");
  const due = parseManila(tomorrowAt("09:00"))!;
  await tick(due);
  const oldButton = buttons()[0]!.callback_data;
  await tick(due + 240 * MINUTE);
  await tick(due + 480 * MINUTE);
  const readDue = () => db.prepare("SELECT due_at FROM reminders").first<number>("due_at");
  expect(await readDue()).toBe(due + DAY);

  await tap(oldButton);
  expect(lastText()).toContain("Ang susunod");
  expect(await readDue()).toBe(due + DAY);

  sent = [];
  await tick(due + DAY);
  expect(lastText()).toBe("⏰ Paalala: Bayad Meralco");
});

it("retries a reminder after a failed send, and stops for people who blocked the bot", async () => {
  await join();
  await addReminder(tomorrowAt("09:00"));
  const due = parseManila(tomorrowAt("09:00"))!;
  telegramFailure = 500;
  await tick(due);
  telegramFailure = null;
  await tick(due + 5 * MINUTE);
  expect(lastText()).toBe("⏰ Paalala: Bayad Meralco");

  telegramFailure = 403;
  await tick(due + 6 * 60 * MINUTE);
  expect(await db.prepare("SELECT status FROM users").first("status")).toBe("blocked");
  telegramFailure = null;
  sent = [];
  await tick(due + DAY);
  expect(sent).toEqual([]);
  await say("balik ako");
  expect(await db.prepare("SELECT status FROM users").first("status")).toBe("active");
});

it("sends one morning brief, only when something is due", async () => {
  await join();
  await join(2);
  await addReminder(tomorrowAt("15:00"));
  const seven = parseManila(tomorrowAt("07:00"))!;
  await tick(seven - MINUTE);
  expect(sent).toEqual([]);
  await tick(seven);
  await tick(seven + MINUTE);
  expect(texts()).toHaveLength(1);
  expect(lastText()).toContain("Magandang umaga");
  expect(lastText()).toContain("Bayad Meralco");

  await say("/brief off");
  sent = [];
  await tick(seven + DAY);
  // The unfinished reminder still goes out; the brief doesn't.
  expect(texts()).toEqual(["⏰ Paalala: Bayad Meralco"]);
});

it("stops at the daily limit and at the monthly budget", async () => {
  await join();
  for (let i = 0; i < 6; i++) await say("hi");
  expect(claudeCalls).toHaveLength(5);
  expect(lastText()).toContain("limit para sa araw");
  // 5 calls at 2,000 in and 100 out on Haiku.
  expect(await db.prepare("SELECT micro_usd FROM spend").first("micro_usd")).toBe(5 * 250);

  await join(2);
  await db.prepare("UPDATE spend SET micro_usd = 1000000").run();
  await say("hi", 2);
  expect(claudeCalls).toHaveLength(5);
  expect(lastText()).toContain("Naubos na ang budget");
});

it("answers politely when Claude refuses, runs out of room or fails", async () => {
  await join();
  claudeSteps = [{ stop: "refusal" }];
  await say("a");
  expect(lastText()).toContain("hindi kita matutulungan");
  claudeSteps = [{ stop: "max_tokens" }];
  await say("b");
  expect(lastText()).toContain("hindi ko natapos");
  claudeSteps = [{ status: 400 }];
  await say("c");
  expect(lastText()).toContain("nagka-problema");
  expect(await db.prepare("SELECT COUNT(*) AS n FROM messages").first("n")).toBe(0);
  await say(undefined);
  expect(lastText()).toContain("Text pa lang");
});

it("deletes everything after a confirmation", async () => {
  await join();
  await addReminder(tomorrowAt("09:00"));
  await say("/delete");
  expect(await db.prepare("SELECT COUNT(*) AS n FROM users").first("n")).toBe(1);
  await tap("delete");
  for (const table of ["users", "messages", "memories", "reminders", "daily_usage"]) {
    expect(await db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first("n"), table).toBe(0);
  }
});

it("shows stats to the admin only", async () => {
  await join();
  await say("hi");
  await say("/stats");
  expect(lastText()).not.toContain("Test stats");
  await db.prepare("UPDATE users SET joined_at = ?").bind(Date.now() - 8 * DAY).run();
  await say("/stats", ADMIN);
  expect(lastText()).toContain("Active today: 1");
  expect(lastText()).toContain("Used it in week two: 1");
});
