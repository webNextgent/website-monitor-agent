import os from 'node:os';
import { chromium } from 'playwright';
import { config } from './config.js';
import { getSettings } from './db.js';
import { claimNextCheck, completeCheck, failOrRetryCheck, maybeFinalizeRun } from './queue.js';
import { monitorWebsite } from './monitor.js';
import { sendInstantCriticalAlert, sendRunReport } from './reporting.js';

const workerBaseId = `${os.hostname()}-${process.pid}`;
let stopping = false;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function processLoop(browser, slot) {
  const workerId = `${workerBaseId}-slot-${slot}`;
  while (!stopping) {
    const claimed = await claimNextCheck(workerId).catch((error) => {
      console.error(`[${workerId}] claim failed:`, error);
      return null;
    });

    if (!claimed) {
      await sleep(1500);
      continue;
    }

    const { check, website } = claimed;
    console.log(`[${workerId}] checking ${website.url} (check ${check.id}, attempt ${check.attempts})`);

    try {
      const result = await monitorWebsite(browser, { website, runId: check.run_id });
      await completeCheck(check.id, result);

      const settings = await getSettings().catch(() => ({}));
      const instantAlerts = (settings.instant_alerts ?? String(config.instantAlertsDefault)) === 'true';
      if (instantAlerts && result.overallStatus === 'critical') {
        await sendInstantCriticalAlert({ website, result, checkId: check.id }).catch((error) => {
          console.error(`[${workerId}] instant alert failed:`, error);
        });
      }
    } catch (error) {
      console.error(`[${workerId}] check failed for ${website.url}:`, error);
      const retry = await failOrRetryCheck(check, error);
      if (retry.retried) continue;
    }

    const finalizedRun = await maybeFinalizeRun(check.run_id).catch((error) => {
      console.error(`[${workerId}] run finalization failed:`, error);
      return null;
    });
    if (finalizedRun) {
      console.log(`[${workerId}] run #${finalizedRun.id} completed.`);
      await sendRunReport(finalizedRun.id).catch((error) => {
        console.error(`[${workerId}] final report failed:`, error);
      });
    }
  }
}

async function main() {
  console.log(`Starting monitoring worker with concurrency ${config.workerConcurrency}.`);
  const browser = await chromium.launch({
    headless: true,
    args: ['--disable-dev-shm-usage', '--no-sandbox']
  });

  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping worker...');
    await browser.close().catch(() => {});
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  await Promise.all(Array.from({ length: config.workerConcurrency }, (_, index) => processLoop(browser, index + 1)));
}

main().catch((error) => {
  console.error('Worker fatal error:', error);
  process.exit(1);
});
