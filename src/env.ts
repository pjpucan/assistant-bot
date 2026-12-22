export interface Env {
  DB: D1Database;
  BOT_NAME: string;
  MODEL: string;
  MAX_USERS: string;
  DAILY_MESSAGE_LIMIT: string;
  MONTHLY_BUDGET_USD: string;
  CONTACT: string;
  TELEGRAM_BOT_TOKEN: string;
  TELEGRAM_WEBHOOK_SECRET: string;
  ANTHROPIC_API_KEY: string;
  DATA_KEY: string;
  INVITE_CODE: string;
  ADMIN_TELEGRAM_ID: string;
  /** Only set by the tests, to point at local stand-ins. */
  TELEGRAM_API_BASE?: string;
  ANTHROPIC_BASE_URL?: string;
}
