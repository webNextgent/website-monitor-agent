import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import multer from 'multer';
import { config } from './config.js';
import { query, getSettings, setSetting } from './db.js';
import { enqueueRun, getRunDetails } from './queue.js';
import { startScheduler } from './scheduler.js';
import { rowsFromUpload } from './importer.js';
import {
  normalizeWebsiteUrl,
  websiteNameFromUrl,
  parseBulkText,
  validateImportRows,
  toCsv,
  statusLabel
} from './utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024, files: 1 }
});

app.set('view engine', 'ejs');
app.set('views', path.resolve(__dirname, '../views'));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));
app.use('/assets', express.static(path.resolve(__dirname, '../public')));
app.use('/screenshots', express.static(config.screenshotDir));

app.get('/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    res.json({ ok: true, time: new Date().toISOString() });
  } catch (error) {
    res.status(503).json({ ok: false, error: error.message });
  }
});

function secureEqual(a, b) {
  const aBuffer = Buffer.from(String(a));
  const bBuffer = Buffer.from(String(b));
  if (aBuffer.length !== bBuffer.length) return false;
  return crypto.timingSafeEqual(aBuffer, bBuffer);
}

function basicAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Basic ')) {
    const decoded = Buffer.from(auth.slice(6), 'base64').toString('utf8');
    const divider = decoded.indexOf(':');
    const user = divider >= 0 ? decoded.slice(0, divider) : decoded;
    const password = divider >= 0 ? decoded.slice(divider + 1) : '';
    if (secureEqual(user, config.adminUser) && secureEqual(password, config.adminPassword)) return next();
  }
  res.set('WWW-Authenticate', 'Basic realm="Website Monitor Dashboard", charset="UTF-8"');
  return res.status(401).send('Authentication required.');
}

app.use(basicAuth);

app.use((req, res, next) => {
  res.locals.message = req.query.message || '';
  res.locals.error = req.query.error || '';
  res.locals.statusLabel = statusLabel;
  res.locals.maxWebsites = config.maxWebsites;
  next();
});

function redirectWith(res, target, type, message) {
  const separator = target.includes('?') ? '&' : '?';
  res.redirect(`${target}${separator}${type}=${encodeURIComponent(message)}`);
}


app.get('/', async (req, res, next) => {
  try {
    const page = Math.max(1, Number.parseInt(req.query.page || '1', 10));
    const pageSize = 50;
    const search = String(req.query.search || '').trim();
    const offset = (page - 1) * pageSize;
    const where = search ? 'WHERE w.name ILIKE $1 OR w.url ILIKE $1' : '';
    const params = search ? [`%${search}%`, pageSize, offset] : [pageSize, offset];
    const limitParam = search ? '$2' : '$1';
    const offsetParam = search ? '$3' : '$2';

    const [countResult, websitesResult, latestRunResult] = await Promise.all([
      query(`SELECT COUNT(*)::int AS count FROM websites w ${where}`, search ? [`%${search}%`] : []),
      query(
        `SELECT w.*,
           c.status AS last_status,
           c.finished_at AS last_checked_at,
           c.desktop_contact_status,
           c.desktop_news_status,
           c.mobile_contact_status,
           c.mobile_news_status
         FROM websites w
         LEFT JOIN LATERAL (
           SELECT * FROM checks c
           WHERE c.website_id=w.id AND c.status IN ('healthy','warning','critical')
           ORDER BY c.finished_at DESC NULLS LAST LIMIT 1
         ) c ON TRUE
         ${where}
         ORDER BY w.created_at DESC
         LIMIT ${limitParam} OFFSET ${offsetParam}`,
        params
      ),
      query('SELECT * FROM runs ORDER BY started_at DESC LIMIT 1')
    ]);

    const totalResult = await query('SELECT COUNT(*)::int AS count, COUNT(*) FILTER (WHERE active)::int AS active FROM websites');
    const total = countResult.rows[0].count;
    res.render('index', {
      title: 'Websites',
      websites: websitesResult.rows,
      totalWebsites: totalResult.rows[0].count,
      activeWebsites: totalResult.rows[0].active,
      latestRun: latestRunResult.rows[0] || null,
      page,
      pages: Math.max(1, Math.ceil(total / pageSize)),
      search
    });
  } catch (error) {
    next(error);
  }
});

app.post('/websites', async (req, res) => {
  try {
    const countResult = await query('SELECT COUNT(*)::int AS count FROM websites');
    if (countResult.rows[0].count >= config.maxWebsites) {
      return redirectWith(res, '/', 'error', `Website limit reached. Maximum ${config.maxWebsites} websites are allowed.`);
    }
    const url = normalizeWebsiteUrl(req.body.url);
    const name = String(req.body.name || '').trim() || websiteNameFromUrl(url);
    await query('INSERT INTO websites(name, url, active) VALUES($1, $2, $3)', [name, url, req.body.active !== 'false']);
    return redirectWith(res, '/', 'message', 'Website added successfully.');
  } catch (error) {
    return redirectWith(res, '/', 'error', error.code === '23505' ? 'This website is already added.' : error.message);
  }
});

app.post('/websites/:id/update', async (req, res) => {
  try {
    const url = normalizeWebsiteUrl(req.body.url);
    const name = String(req.body.name || '').trim() || websiteNameFromUrl(url);
    await query('UPDATE websites SET name=$2, url=$3, updated_at=NOW() WHERE id=$1', [req.params.id, name, url]);
    return redirectWith(res, `/websites/${req.params.id}`, 'message', 'Website updated.');
  } catch (error) {
    return redirectWith(res, `/websites/${req.params.id}`, 'error', error.code === '23505' ? 'This URL already exists.' : error.message);
  }
});

app.post('/websites/:id/toggle', async (req, res) => {
  await query('UPDATE websites SET active=NOT active, updated_at=NOW() WHERE id=$1', [req.params.id]);
  redirectWith(res, req.get('referer') || '/', 'message', 'Website status updated.');
});

app.post('/websites/:id/delete', async (req, res) => {
  await query('DELETE FROM websites WHERE id=$1', [req.params.id]);
  redirectWith(res, '/', 'message', 'Website deleted.');
});

app.post('/websites/:id/check', async (req, res) => {
  const result = await enqueueRun({ runType: 'manual', websiteIds: [req.params.id] });
  if (!result.created) return redirectWith(res, req.get('referer') || '/', 'error', result.reason);
  return redirectWith(res, `/runs/${result.runId}`, 'message', 'Manual check queued.');
});

app.post('/websites/bulk-action', async (req, res) => {
  const ids = Array.isArray(req.body.ids) ? req.body.ids : req.body.ids ? [req.body.ids] : [];
  const action = req.body.action;
  if (ids.length === 0) return redirectWith(res, '/', 'error', 'Select at least one website.');

  if (action === 'activate') await query('UPDATE websites SET active=TRUE, updated_at=NOW() WHERE id=ANY($1::bigint[])', [ids]);
  else if (action === 'pause') await query('UPDATE websites SET active=FALSE, updated_at=NOW() WHERE id=ANY($1::bigint[])', [ids]);
  else if (action === 'delete') await query('DELETE FROM websites WHERE id=ANY($1::bigint[])', [ids]);
  else if (action === 'check') {
    const result = await enqueueRun({ runType: 'manual', websiteIds: ids });
    if (!result.created) return redirectWith(res, '/', 'error', result.reason);
    return redirectWith(res, `/runs/${result.runId}`, 'message', 'Bulk manual check queued.');
  } else return redirectWith(res, '/', 'error', 'Unknown bulk action.');

  return redirectWith(res, '/', 'message', 'Bulk action completed.');
});

app.get('/bulk', async (_req, res) => {
  const countResult = await query('SELECT COUNT(*)::int AS count FROM websites');
  res.render('bulk', { title: 'Bulk Import', currentCount: countResult.rows[0].count });
});

app.post('/bulk/preview', upload.single('file'), async (req, res) => {
  try {
    const uploadedRows = await rowsFromUpload(req.file);
    const textRows = parseBulkText(req.body.urls || '');
    const rows = [...uploadedRows, ...textRows];
    if (rows.length === 0) throw new Error('Upload a file or paste at least one website URL.');
    if (rows.length > config.maxWebsites) throw new Error(`A single import can contain at most ${config.maxWebsites} rows.`);

    const existing = await query('SELECT url FROM websites');
    const validated = validateImportRows(rows, new Set(existing.rows.map((row) => row.url)));
    const currentCount = existing.rowCount;
    let remaining = Math.max(0, config.maxWebsites - currentCount);
    for (const row of validated) {
      if (row.valid && remaining > 0) remaining -= 1;
      else if (row.valid) {
        row.valid = false;
        row.reason = `Maximum ${config.maxWebsites} website limit would be exceeded.`;
      }
    }
    const payload = Buffer.from(JSON.stringify(validated.filter((row) => row.valid).map(({ name, url }) => ({ name, url })))).toString('base64url');
    res.render('bulk-preview', {
      title: 'Import Preview',
      rows: validated,
      validCount: validated.filter((row) => row.valid).length,
      invalidCount: validated.filter((row) => !row.valid).length,
      payload
    });
  } catch (error) {
    redirectWith(res, '/bulk', 'error', error.message);
  }
});

app.post('/bulk/commit', async (req, res) => {
  try {
    const rows = JSON.parse(Buffer.from(req.body.payload || '', 'base64url').toString('utf8'));
    if (!Array.isArray(rows) || rows.length === 0) throw new Error('No valid rows are available to import.');

    const countResult = await query('SELECT COUNT(*)::int AS count FROM websites');
    const remaining = config.maxWebsites - countResult.rows[0].count;
    if (rows.length > remaining) throw new Error(`Only ${Math.max(0, remaining)} website slots are available.`);

    let added = 0;
    for (const row of rows) {
      try {
        const inserted = await query('INSERT INTO websites(name, url, active) VALUES($1,$2,TRUE) ON CONFLICT(url) DO NOTHING', [row.name, row.url]);
        added += inserted.rowCount;
      } catch {
        // Continue importing other valid rows.
      }
    }
    redirectWith(res, '/', 'message', `${added} websites imported.`);
  } catch (error) {
    redirectWith(res, '/bulk', 'error', error.message);
  }
});

app.get('/bulk/template.csv', (_req, res) => {
  const csv = 'Website Name,Website URL\nIndia Daily Buzz,https://example.com\nAnother Website,https://example.org\n';
  res.type('text/csv').attachment('website-import-template.csv').send(csv);
});

app.post('/runs/manual', async (_req, res) => {
  const result = await enqueueRun({ runType: 'manual' });
  if (!result.created) return redirectWith(res, '/', 'error', result.reason);
  return redirectWith(res, `/runs/${result.runId}`, 'message', `Run queued for ${result.total} websites.`);
});

app.get('/runs', async (req, res) => {
  const page = Math.max(1, Number.parseInt(req.query.page || '1', 10));
  const pageSize = 50;
  const [rows, count] = await Promise.all([
    query('SELECT * FROM runs ORDER BY started_at DESC LIMIT $1 OFFSET $2', [pageSize, (page - 1) * pageSize]),
    query('SELECT COUNT(*)::int AS count FROM runs')
  ]);
  res.render('runs', {
    title: 'Monitoring Runs',
    runs: rows.rows,
    page,
    pages: Math.max(1, Math.ceil(count.rows[0].count / pageSize))
  });
});

app.get('/runs/:id', async (req, res) => {
  const details = await getRunDetails(req.params.id);
  if (!details) return res.status(404).send('Run not found.');
  res.render('run-detail', { title: `Run #${req.params.id}`, ...details });
});

app.get('/runs/:id/export.csv', async (req, res) => {
  const details = await getRunDetails(req.params.id);
  if (!details) return res.status(404).send('Run not found.');
  const csv = toCsv(details.checks.map((check) => ({
    name: check.website_name,
    url: check.website_url,
    status: check.status,
    homepage: check.homepage_status_code ?? '',
    desktop_contact: statusLabel(check.desktop_contact_status),
    desktop_news: statusLabel(check.desktop_news_status),
    mobile_contact: statusLabel(check.mobile_contact_status),
    mobile_news: statusLabel(check.mobile_news_status),
    issues: check.error_summary || ''
  })), [
    { key: 'name', label: 'Website' }, { key: 'url', label: 'URL' }, { key: 'status', label: 'Status' },
    { key: 'homepage', label: 'Homepage HTTP' }, { key: 'desktop_contact', label: 'Desktop Contact' },
    { key: 'desktop_news', label: 'Desktop News' }, { key: 'mobile_contact', label: 'Mobile Contact' },
    { key: 'mobile_news', label: 'Mobile News' }, { key: 'issues', label: 'Issues' }
  ]);
  res.type('text/csv').attachment(`website-monitor-run-${req.params.id}.csv`).send(csv);
});

app.get('/websites/:id', async (req, res) => {
  const websiteResult = await query('SELECT * FROM websites WHERE id=$1', [req.params.id]);
  if (websiteResult.rowCount === 0) return res.status(404).send('Website not found.');
  const checksResult = await query(
    `SELECT c.*, r.run_type FROM checks c JOIN runs r ON r.id=c.run_id
     WHERE c.website_id=$1 ORDER BY c.started_at DESC NULLS LAST LIMIT 100`,
    [req.params.id]
  );
  res.render('website-detail', { title: websiteResult.rows[0].name, website: websiteResult.rows[0], checks: checksResult.rows });
});

app.get('/settings', async (_req, res) => {
  res.render('settings', { title: 'Settings', settings: await getSettings() });
});

app.post('/settings', async (req, res) => {
  try {
    const dailyTime = String(req.body.daily_time || '').trim();
    const timezone = String(req.body.timezone || '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime)) throw new Error('Daily time must use HH:MM format.');
    if (!timezone) throw new Error('Timezone is required.');
    await setSetting('daily_time', dailyTime);
    await setSetting('timezone', timezone);
    await setSetting('instant_alerts', req.body.instant_alerts === 'on' ? 'true' : 'false');
    redirectWith(res, '/settings', 'message', 'Settings saved.');
  } catch (error) {
    redirectWith(res, '/settings', 'error', error.message);
  }
});

app.use((error, req, res, _next) => {
  console.error(error);
  res.status(500).render('error', { title: 'Error', error });
});

app.listen(config.port, () => {
  console.log(`Website Monitor dashboard running on port ${config.port}.`);
  startScheduler();
});
