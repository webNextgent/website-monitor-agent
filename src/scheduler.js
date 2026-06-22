import { DateTime } from 'luxon';
import { config } from './config.js';
import { getSettings, setSetting } from './db.js';
import { enqueueRun } from './queue.js';

let running = false;

function validTime(value) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value));
}

export async function schedulerTick() {
  if (running) return;
  running = true;
  try {
    const settings = await getSettings();
    const timezone = settings.timezone || config.defaultTimezone;
    const dailyTime = validTime(settings.daily_time) ? settings.daily_time : config.defaultDailyTime;
    const now = DateTime.now().setZone(timezone);
    if (!now.isValid) throw new Error(`Invalid scheduler timezone: ${timezone}`);

    const localDate = now.toISODate();
    const currentTime = now.toFormat('HH:mm');
    const lastDate = settings.last_daily_local_date || '';

    if (currentTime >= dailyTime && lastDate !== localDate) {
      const result = await enqueueRun({ runType: 'daily', localRunDate: localDate });
      if (result.created) {
        await setSetting('last_daily_local_date', localDate);
        console.log(`Scheduled daily run #${result.runId} with ${result.total} websites.`);
      } else {
        console.log(`Daily scheduler skipped: ${result.reason}`);
      }
    }
  } catch (error) {
    console.error('Scheduler tick failed:', error);
  } finally {
    running = false;
  }
}

export function startScheduler() {
  schedulerTick();
  const timer = setInterval(schedulerTick, 30_000);
  timer.unref();
  return timer;
}
