import 'dotenv/config';
import path from 'node:path';

function intEnv(name, fallback) {
  const value = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(value) ? value : fallback;
}

function boolEnv(name, fallback) {
  const raw = process.env[name];
  if (raw == null || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
}

export const config = {
  port: intEnv('PORT', 3000),
  adminUser: process.env.ADMIN_USER || 'admin',
  adminPassword: process.env.ADMIN_PASSWORD || 'change-me',
  publicBaseUrl: process.env.PUBLIC_BASE_URL || 'http://localhost:3000',
  databaseUrl: process.env.DATABASE_URL || 'postgresql://monitor:monitor_password@localhost:5432/website_monitor',
  maxWebsites: intEnv('MAX_WEBSITES', 500),
  workerConcurrency: Math.max(1, intEnv('WORKER_CONCURRENCY', 4)),
  checkTimeoutMs: intEnv('CHECK_TIMEOUT_MS', 30000),
  navigationTimeoutMs: intEnv('NAVIGATION_TIMEOUT_MS', 30000),
  maxRetries: Math.max(1, intEnv('MAX_RETRIES', 2)),
  retryDelaySeconds: Math.max(10, intEnv('RETRY_DELAY_SECONDS', 120)),
  slowPageMs: intEnv('SLOW_PAGE_MS', 7000),
  screenshotOnIssue: boolEnv('SCREENSHOT_ON_ISSUE', true),
  screenshotDir: process.env.SCREENSHOT_DIR || path.resolve(process.cwd(), 'data/screenshots'),
  defaultDailyTime: process.env.DEFAULT_DAILY_TIME || '02:00',
  defaultTimezone: process.env.DEFAULT_TIMEZONE || 'Asia/Dhaka',
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
  smtp: {
    host: process.env.SMTP_HOST || '',
    port: intEnv('SMTP_PORT', 587),
    secure: boolEnv('SMTP_SECURE', false),
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.EMAIL_FROM || '',
    to: process.env.EMAIL_TO || ''
  },
  instantAlertsDefault: boolEnv('INSTANT_ALERTS', true)
};
