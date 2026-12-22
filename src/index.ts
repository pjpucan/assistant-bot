import { handleUpdate } from "./bot";
import type { Env } from "./env";
import { runSchedule } from "./schedule";
import type { Update } from "./telegram";

export default {
  async fetch(request, env): Promise<Response> {
    const { pathname } = new URL(request.url);
    if (request.method !== "POST" || pathname !== "/telegram") {
      return new Response("Not found", { status: 404 });
    }
    // Telegram sends this header on every call; anyone else won't know it.
    if (request.headers.get("x-telegram-bot-api-secret-token") !== env.TELEGRAM_WEBHOOK_SECRET) {
      return new Response("Forbidden", { status: 403 });
    }
    // Finish before replying: work left for after the response is cut off at 30 seconds.
    await handleUpdate(env, await request.json<Update>(), Date.now());
    return new Response("ok");
  },

  async scheduled(controller, env): Promise<void> {
    await runSchedule(env, controller.scheduledTime);
  },
} satisfies ExportedHandler<Env>;
