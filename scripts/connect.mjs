// Points your Telegram bot at the deployed Worker and sets its command menu.
// Usage: npm run connect -- https://assistant-bot.YOURNAME.workers.dev
import { createInterface } from "node:readline/promises";

const url = process.argv[2];
if (!url?.startsWith("https://")) {
  console.error("Usage: npm run connect -- https://assistant-bot.YOURNAME.workers.dev");
  process.exit(1);
}

const input = createInterface({ input: process.stdin, output: process.stdout });
const token = process.env.TELEGRAM_BOT_TOKEN ?? (await input.question("Telegram bot token: "));
const secret = process.env.TELEGRAM_WEBHOOK_SECRET ?? (await input.question("Webhook secret: "));
const invite = process.env.INVITE_CODE ?? (await input.question("Invite code: "));
input.close();

async function call(method, body = {}) {
  const response = await fetch(`https://api.telegram.org/bot${token.trim()}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!result.ok) throw new Error(`${method}: ${result.description}`);
  return result.result;
}

const bot = await call("getMe");
await call("setWebhook", {
  url: new URL("/telegram", url).href,
  secret_token: secret.trim(),
  allowed_updates: ["message", "callback_query"],
  max_connections: 10,
});
await call("setMyCommands", {
  commands: [
    { command: "reminders", description: "Mga naka-set na paalala" },
    { command: "memory", description: "Mga natatandaan ko tungkol sa 'yo" },
    { command: "brief", description: "Oras ng morning brief" },
    { command: "privacy", description: "Paano ginagamit ang data mo" },
    { command: "delete", description: "Burahin lahat ng data mo" },
    { command: "help", description: "Ano'ng kaya kong gawin" },
  ],
});
console.log(`Connected @${bot.username}.`);
console.log(`Invite link for testers: https://t.me/${bot.username}?start=${encodeURIComponent(invite.trim())}`);
