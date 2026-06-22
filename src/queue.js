import os from 'node:os';
import { query, withTransaction } from './db.js';
import { config } from './config.js';

export async function enqueueRun({ runType = 'manual', websiteIds = null, localRunDate = null } = {}) {
  return withTransaction(async (client) => {
    const running = await client.query("SELECT id FROM runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1 FOR UPDATE");
    if (running.rowCount > 0 && runType === 'daily') {
      return { created: false, reason: 'A monitoring run is already in progress.', runId: running.rows[0].id };
    }

    let websiteResult;
    if (Array.isArray(websiteIds) && websiteIds.length > 0) {
      websiteResult = await client.query(
        `SELECT w.id FROM websites w
         WHERE w.active = TRUE
           AND w.id = ANY($1::bigint[])
           AND NOT EXISTS (
             SELECT 1 FROM checks c
             JOIN runs r ON r.id = c.run_id
             WHERE c.website_id = w.id
               AND r.status = 'running'
               AND c.status IN ('pending','processing')
           )
         ORDER BY w.id
         LIMIT $2`,
        [websiteIds, config.maxWebsites]
      );
    } else {
      websiteResult = await client.query(
        `SELECT w.id FROM websites w
         WHERE w.active = TRUE
           AND NOT EXISTS (
             SELECT 1 FROM checks c
             JOIN runs r ON r.id = c.run_id
             WHERE c.website_id = w.id
               AND r.status = 'running'
               AND c.status IN ('pending','processing')
           )
         ORDER BY w.id LIMIT $1`,
        [config.maxWebsites]
      );
    }

    const ids = websiteResult.rows.map((row) => row.id);
    if (ids.length === 0) {
      return { created: false, reason: 'No active websites are available.' };
    }

    const runResult = await client.query(
      `INSERT INTO runs(run_type, status, total, local_run_date)
       VALUES($1, 'running', $2, $3)
       RETURNING id`,
      [runType, ids.length, localRunDate]
    );
    const runId = runResult.rows[0].id;

    await client.query(
      `INSERT INTO checks(run_id, website_id, status, scheduled_at)
       SELECT $1, UNNEST($2::bigint[]), 'pending', NOW()`,
      [runId, ids]
    );

    return { created: true, runId, total: ids.length };
  });
}

export async function claimNextCheck(workerId = `${os.hostname()}-${process.pid}`) {
  return withTransaction(async (client) => {
    const result = await client.query(
      `WITH candidate AS (
         SELECT c.id
         FROM checks c
         JOIN runs r ON r.id = c.run_id
         WHERE r.status = 'running'
           AND c.scheduled_at <= NOW()
           AND (
             c.status = 'pending'
             OR (c.status = 'processing' AND c.locked_at < NOW() - INTERVAL '20 minutes')
           )
         ORDER BY c.scheduled_at ASC, c.id ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE checks c
       SET status = 'processing',
           attempts = attempts + 1,
           started_at = COALESCE(started_at, NOW()),
           locked_at = NOW(),
           locked_by = $1
       FROM candidate
       WHERE c.id = candidate.id
       RETURNING c.*`,
      [workerId]
    );

    if (result.rowCount === 0) return null;
    const check = result.rows[0];
    const website = await client.query('SELECT * FROM websites WHERE id = $1', [check.website_id]);
    if (website.rowCount === 0) {
      await client.query(
        `UPDATE checks SET status='critical', finished_at=NOW(), error_summary='Website record no longer exists.' WHERE id=$1`,
        [check.id]
      );
      return null;
    }
    return { check, website: website.rows[0] };
  });
}

export async function completeCheck(checkId, result) {
  const payload = {
    status: result.overallStatus,
    homepageStatusCode: result.homepage?.statusCode ?? null,
    loadTimeMs: result.homepage?.loadTimeMs ?? null,
    sslValid: result.homepage?.sslValid ?? null,
    desktopContactStatus: result.desktop?.contact?.status ?? 'skipped',
    desktopNewsStatus: result.desktop?.news?.status ?? 'skipped',
    mobileContactStatus: result.mobile?.contact?.status ?? 'skipped',
    mobileNewsStatus: result.mobile?.news?.status ?? 'skipped',
    desktopContactUrl: result.desktop?.contact?.url ?? null,
    desktopNewsUrl: result.desktop?.news?.url ?? null,
    mobileContactUrl: result.mobile?.contact?.url ?? null,
    mobileNewsUrl: result.mobile?.news?.url ?? null,
    errorSummary: (result.issues || []).join('\n'),
    screenshotPaths: result.screenshots || []
  };

  await query(
    `UPDATE checks
     SET status=$2,
         finished_at=NOW(),
         locked_at=NULL,
         locked_by=NULL,
         homepage_status_code=$3,
         load_time_ms=$4,
         ssl_valid=$5,
         desktop_contact_status=$6,
         desktop_news_status=$7,
         mobile_contact_status=$8,
         mobile_news_status=$9,
         desktop_contact_url=$10,
         desktop_news_url=$11,
         mobile_contact_url=$12,
         mobile_news_url=$13,
         error_summary=$14,
         screenshot_paths=$15::jsonb,
         raw_result=$16::jsonb
     WHERE id=$1`,
    [
      checkId,
      payload.status,
      payload.homepageStatusCode,
      payload.loadTimeMs,
      payload.sslValid,
      payload.desktopContactStatus,
      payload.desktopNewsStatus,
      payload.mobileContactStatus,
      payload.mobileNewsStatus,
      payload.desktopContactUrl,
      payload.desktopNewsUrl,
      payload.mobileContactUrl,
      payload.mobileNewsUrl,
      payload.errorSummary,
      JSON.stringify(payload.screenshotPaths),
      JSON.stringify(result)
    ]
  );
}

export async function failOrRetryCheck(check, error) {
  const message = String(error?.stack || error?.message || error || 'Unknown monitoring error').slice(0, 8000);
  if (check.attempts < config.maxRetries) {
    await query(
      `UPDATE checks
       SET status='pending',
           scheduled_at=NOW() + ($2 || ' seconds')::interval,
           locked_at=NULL,
           locked_by=NULL,
           error_summary=$3
       WHERE id=$1`,
      [check.id, config.retryDelaySeconds, `Retry scheduled: ${message}`]
    );
    return { retried: true };
  }

  await query(
    `UPDATE checks
     SET status='critical',
         finished_at=NOW(),
         locked_at=NULL,
         locked_by=NULL,
         error_summary=$2,
         raw_result=$3::jsonb
     WHERE id=$1`,
    [check.id, message, JSON.stringify({ fatalError: message })]
  );
  return { retried: false };
}

export async function maybeFinalizeRun(runId) {
  return withTransaction(async (client) => {
    const runResult = await client.query('SELECT * FROM runs WHERE id=$1 FOR UPDATE', [runId]);
    if (runResult.rowCount === 0) return null;
    const run = runResult.rows[0];
    if (run.status !== 'running') return null;

    const statsResult = await client.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE status IN ('healthy','warning','critical'))::int AS completed,
         COUNT(*) FILTER (WHERE status='healthy')::int AS healthy,
         COUNT(*) FILTER (WHERE status='warning')::int AS warning,
         COUNT(*) FILTER (WHERE status='critical')::int AS critical,
         COUNT(*) FILTER (WHERE status IN ('pending','processing'))::int AS remaining
       FROM checks WHERE run_id=$1`,
      [runId]
    );
    const stats = statsResult.rows[0];

    await client.query(
      `UPDATE runs SET completed=$2, healthy=$3, warning=$4, critical=$5 WHERE id=$1`,
      [runId, stats.completed, stats.healthy, stats.warning, stats.critical]
    );

    if (stats.remaining > 0) return null;

    const finalized = await client.query(
      `UPDATE runs
       SET status='completed', completed=$2, healthy=$3, warning=$4, critical=$5, finished_at=NOW()
       WHERE id=$1
       RETURNING *`,
      [runId, stats.completed, stats.healthy, stats.warning, stats.critical]
    );
    return finalized.rows[0];
  });
}

export async function markRunNotificationSent(runId) {
  await query('UPDATE runs SET notification_sent=TRUE WHERE id=$1', [runId]);
}

export async function getRunDetails(runId) {
  const runResult = await query('SELECT * FROM runs WHERE id=$1', [runId]);
  if (runResult.rowCount === 0) return null;
  const checksResult = await query(
    `SELECT c.*, w.name AS website_name, w.url AS website_url
     FROM checks c JOIN websites w ON w.id=c.website_id
     WHERE c.run_id=$1 ORDER BY
       CASE c.status WHEN 'critical' THEN 1 WHEN 'warning' THEN 2 WHEN 'healthy' THEN 3 ELSE 4 END,
       w.name`,
    [runId]
  );
  return { run: runResult.rows[0], checks: checksResult.rows };
}
