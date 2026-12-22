import type { Env } from "./env";

export interface Button {
  text: string;
  data: string;
}

export interface TelegramUser {
  id: number;
  first_name: string;
  is_bot: boolean;
}

export interface Update {
  update_id: number;
  message?: {
    message_id: number;
    from?: TelegramUser;
    chat: { id: number; type: string };
    text?: string;
  };
  callback_query?: {
    id: string;
    from: TelegramUser;
    data?: string;
    message?: { message_id: number; chat: { id: number } };
  };
}

export class TelegramError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    description: string,
  ) {
    super(`Telegram ${method} failed (${code}): ${description}`);
  }
}

const MAX_LENGTH = 4096;

export function splitMessage(text: string): string[] {
  const parts: string[] = [];
  let rest = text;
  while (rest.length > MAX_LENGTH) {
    const newline = rest.lastIndexOf("\n", MAX_LENGTH);
    const cut = newline > MAX_LENGTH / 2 ? newline : MAX_LENGTH;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  parts.push(rest);
  return parts;
}

export class Telegram {
  constructor(private readonly env: Env) {}

  private async call(method: string, body: Record<string, unknown>): Promise<void> {
    const base = this.env.TELEGRAM_API_BASE ?? "https://api.telegram.org";
    const response = await fetch(`${base}/bot${this.env.TELEGRAM_BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const result = await response.json<{ ok: boolean; description?: string }>();
    if (!result.ok) {
      throw new TelegramError(method, response.status, result.description ?? "unknown error");
    }
  }

  async send(chatId: number, text: string, buttons?: Button[]): Promise<void> {
    const parts = splitMessage(text);
    for (const [i, part] of parts.entries()) {
      const isLast = i === parts.length - 1;
      await this.call("sendMessage", {
        chat_id: chatId,
        text: part,
        link_preview_options: { is_disabled: true },
        ...(buttons && isLast ? { reply_markup: keyboard(buttons) } : {}),
      });
    }
  }

  async typing(chatId: number): Promise<void> {
    await this.call("sendChatAction", { chat_id: chatId, action: "typing" });
  }

  async answerButton(callbackId: string, text?: string): Promise<void> {
    await this.call("answerCallbackQuery", { callback_query_id: callbackId, text });
  }

  async removeButtons(chatId: number, messageId: number): Promise<void> {
    await this.call("editMessageReplyMarkup", {
      chat_id: chatId,
      message_id: messageId,
      reply_markup: { inline_keyboard: [] },
    });
  }
}

function keyboard(buttons: Button[]) {
  return { inline_keyboard: [buttons.map((b) => ({ text: b.text, callback_data: b.data }))] };
}
