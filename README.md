# Assistant bot

A Telegram bot for a two-week test of a Taglish personal assistant. It chats, remembers things, sends reminders that follow up, and sends a morning brief. It runs on Cloudflare Workers with a D1 database, and uses Claude Haiku 5.5.

It does not read email, search the web, see photos, or send messages to other people.

## Set it up

You need [Node.js 22 or later](https://nodejs.org), a [Cloudflare account](https://dash.cloudflare.com/sign-up) and a [Claude API key](https://platform.claude.com/settings/keys) with some credit. Set a monthly spend limit there too.

1. **Create the bot.** In Telegram, message [@BotFather](https://t.me/BotFather), send `/newbot`, and pick a name. Keep the token it gives you private.

2. **Install and sign in.**

   ```bash
   npm install
   npx wrangler login
   ```

3. **Create the database.** Copy the `database_id` it prints into `wrangler.toml`, then add the tables.

   ```bash
   npm run db:create
   npm run db:migrate
   ```

4. **Set your details in `wrangler.toml`.** `BOT_NAME` is what the bot calls itself. `CONTACT` is how testers reach you, such as an email address.

5. **Deploy.** It prints your address, like `https://assistant-bot.yourname.workers.dev`.

   ```bash
   npm run deploy
   ```

6. **Add the secrets.** Each command asks for a value.

   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN       # from BotFather
   npx wrangler secret put ANTHROPIC_API_KEY        # your Claude API key
   npx wrangler secret put INVITE_CODE              # a hard-to-guess word, letters and numbers only
   npx wrangler secret put TELEGRAM_WEBHOOK_SECRET  # paste the output of: openssl rand -hex 32
   npx wrangler secret put DATA_KEY                 # paste the output of: openssl rand -base64 32
   npx wrangler secret put ADMIN_TELEGRAM_ID        # your number from @userinfobot
   ```

   Save `DATA_KEY` in a password manager. If you lose or change it, saved messages, memories and reminders can't be read.

7. **Connect Telegram.** Enter the same bot token, webhook secret and invite code. It prints the invite link for your testers.

   ```bash
   npm run connect -- https://assistant-bot.yourname.workers.dev
   ```

Open the invite link yourself first, and set a reminder two minutes ahead to check that it arrives.

## Run the test

- Send `/stats` to the bot to see who is active, week-two use and AI cost. Only you can use it.
- Limits are in `wrangler.toml`: 22 people, 40 messages a day each, and $20 of AI use a month. Run `npm run deploy` after changing them. Reminders keep working when a limit is reached.
- Watch for errors with `npx wrangler tail`. If you see "Exceeded CPU Limit", the free Cloudflare plan is too small for the bot, and you need the paid Workers plan.

## Privacy

- Names, messages, memories and reminders are encrypted before they are saved. The key is kept apart from the database.
- Messages are deleted after 30 days. `/delete` removes everything about a person at once.
- Logs record errors, not what people write.
- Messages go to Anthropic to get an answer. The bot says so and asks for agreement before anyone can chat.

## Develop

```bash
npm test
npm run typecheck
```

The tests run the real Worker and a local database, with stand-ins for Telegram and Claude. They don't check how good the Taglish answers are.
