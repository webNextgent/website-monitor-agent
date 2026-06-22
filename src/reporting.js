import nodemailer from 'nodemailer';
import { config } from './config.js';
import { getRunDetails, markRunNotificationSent } from './queue.js';
import { statusLabel, toCsv } from './utils.js';

function telegramConfigured() {
  return Boolean(config.telegramBotToken && config.telegramChatId);
}

function emailConfigured() {
  return Boolean(config.smtp.host && config.smtp.to && config.smtp.from);
}

async function sendTelegramMessage(text) {
  if (!telegramConfigured()) return false;
  const response = await fetch(`https://api.telegram.org/bot${config.telegramBotToken}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: config.telegramChatId,
      text: text.slice(0, 4090),
      disable_web_page_preview: true
    })
  });
  if (!response.ok) throw new Error(`Telegram sendMessage failed: ${response.status} ${await response.text()}`);
  return true;
}

async function sendTelegramDocument(filename, content, caption) {
  if (!telegramConfigured()) return false;
  const form = new FormData();
  form.append('chat_id', config.telegramChatId);
  form.append('caption', caption.slice(0, 1000));
  form.append('document', new Blob([content], { type: 'text/csv;charset=utf-8' }), filename);

  const response = await fetch(`https://api.telegram.org/bot${config.telegramBotToken}/sendDocument`, {
    method: 'POST',
    body: form
  });
  if (!response.ok) throw new Error(`Telegram sendDocument failed: ${response.status} ${await response.text()}`);
  return true;
}

function getTransporter() {
  return nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined
  });
}

function runCsv(checks) {
  return toCsv(checks.map((check) => ({
    website: check.website_name,
    url: check.website_url,
    status: check.status,
    homepage_http: check.homepage_status_code ?? '',
    load_time_ms: check.load_time_ms ?? '',
    desktop_contact: statusLabel(check.desktop_contact_status),
    desktop_news: statusLabel(check.desktop_news_status),
    mobile_contact: statusLabel(check.mobile_contact_status),
    mobile_news: statusLabel(check.mobile_news_status),
    errors: check.error_summary || ''
  })), [
    { key: 'website', label: 'Website' },
    { key: 'url', label: 'URL' },
    { key: 'status', label: 'Overall Status' },
    { key: 'homepage_http', label: 'Homepage HTTP' },
    { key: 'load_time_ms', label: 'Load Time (ms)' },
    { key: 'desktop_contact', label: 'Desktop Contact' },
    { key: 'desktop_news', label: 'Desktop News' },
    { key: 'mobile_contact', label: 'Mobile Contact' },
    { key: 'mobile_news', label: 'Mobile News' },
    { key: 'errors', label: 'Issues' }
  ]);
}

function countMenu(checks, field, status) {
  return checks.filter((check) => check[field] === status).length;
}

function summaryText(run, checks) {
  const missingDesktopContact = countMenu(checks, 'desktop_contact_status', 'missing');
  const missingDesktopNews = countMenu(checks, 'desktop_news_status', 'missing');
  const missingMobileContact = countMenu(checks, 'mobile_contact_status', 'missing');
  const missingMobileNews = countMenu(checks, 'mobile_news_status', 'missing');
  const linkErrors = checks.reduce((sum, check) => sum + [
    check.desktop_contact_status,
    check.desktop_news_status,
    check.mobile_contact_status,
    check.mobile_news_status
  ].filter((value) => value === 'error').length, 0);

  const criticalNames = checks.filter((check) => check.status === 'critical').slice(0, 15).map((check) => `• ${check.website_name}`).join('\n');

  return [
    `Daily Website Monitoring Report`,
    `Run #${run.id}`,
    `Checked: ${run.completed}/${run.total}`,
    `Healthy: ${run.healthy}`,
    `Warning: ${run.warning}`,
    `Critical: ${run.critical}`,
    '',
    `Desktop Contact not added: ${missingDesktopContact}`,
    `Desktop News not added: ${missingDesktopNews}`,
    `Mobile Contact not added: ${missingMobileContact}`,
    `Mobile News not added: ${missingMobileNews}`,
    `Menu link errors: ${linkErrors}`,
    criticalNames ? `\nCritical websites:\n${criticalNames}` : '',
    '',
    `Full details: ${config.publicBaseUrl}/runs/${run.id}`
  ].filter(Boolean).join('\n');
}

function htmlEscape(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function emailHtml(run, checks) {
  const rows = checks.map((check) => `
    <tr>
      <td>${htmlEscape(check.website_name)}</td>
      <td>${htmlEscape(check.status)}</td>
      <td>${htmlEscape(statusLabel(check.desktop_contact_status))}</td>
      <td>${htmlEscape(statusLabel(check.desktop_news_status))}</td>
      <td>${htmlEscape(statusLabel(check.mobile_contact_status))}</td>
      <td>${htmlEscape(statusLabel(check.mobile_news_status))}</td>
      <td>${htmlEscape(check.error_summary || '')}</td>
    </tr>`).join('');

  return `<!doctype html><html><body style="font-family:Arial,sans-serif;color:#1f2937">
    <h2>Website Monitoring Report, Run #${run.id}</h2>
    <p><strong>Checked:</strong> ${run.completed}/${run.total} &nbsp; <strong>Healthy:</strong> ${run.healthy} &nbsp; <strong>Warning:</strong> ${run.warning} &nbsp; <strong>Critical:</strong> ${run.critical}</p>
    <p><a href="${htmlEscape(config.publicBaseUrl)}/runs/${run.id}">Open full report in dashboard</a></p>
    <table border="1" cellspacing="0" cellpadding="7" style="border-collapse:collapse;font-size:13px;width:100%">
      <thead><tr><th>Website</th><th>Status</th><th>Desktop Contact</th><th>Desktop News</th><th>Mobile Contact</th><th>Mobile News</th><th>Issues</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </body></html>`;
}

export async function sendRunReport(runId) {
  const details = await getRunDetails(runId);
  if (!details) return;
  const { run, checks } = details;
  if (run.notification_sent) return;

  const csv = runCsv(checks);
  const filename = `website-monitor-run-${run.id}.csv`;
  const tasks = [];

  if (telegramConfigured()) {
    tasks.push(sendTelegramMessage(summaryText(run, checks)));
    tasks.push(sendTelegramDocument(filename, csv, `Detailed report for run #${run.id}`));
  }

  if (emailConfigured()) {
    const transporter = getTransporter();
    tasks.push(transporter.sendMail({
      from: config.smtp.from,
      to: config.smtp.to,
      subject: `Website Monitoring Report: ${run.critical} critical, ${run.warning} warning`,
      html: emailHtml(run, checks),
      attachments: [{ filename, content: csv, contentType: 'text/csv' }]
    }));
  }

  if (tasks.length > 0) await Promise.allSettled(tasks);
  await markRunNotificationSent(runId);
}

export async function sendInstantCriticalAlert({ website, result, checkId }) {
  const text = [
    'CRITICAL WEBSITE ALERT',
    website.name,
    website.url,
    `Check ID: ${checkId}`,
    `Homepage HTTP: ${result.homepage?.statusCode ?? 'No response'}`,
    ...(result.issues || []).slice(0, 8).map((issue) => `• ${issue}`),
    `Details: ${config.publicBaseUrl}/websites/${website.id}`
  ].join('\n');

  const tasks = [];
  if (telegramConfigured()) tasks.push(sendTelegramMessage(text));
  if (emailConfigured()) {
    const transporter = getTransporter();
    tasks.push(transporter.sendMail({
      from: config.smtp.from,
      to: config.smtp.to,
      subject: `CRITICAL: ${website.name}`,
      text
    }));
  }
  if (tasks.length > 0) await Promise.allSettled(tasks);
}
