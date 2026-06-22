import path from 'node:path';

export function normalizeWebsiteUrl(input) {
  let raw = String(input ?? '').trim();
  if (!raw) throw new Error('Website URL is required.');
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;

  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error('Only HTTP and HTTPS URLs are supported.');
  }

  url.hostname = url.hostname.toLowerCase();
  url.hash = '';
  if (url.pathname === '/') url.pathname = '';
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url.toString().replace(/\/$/, '');
}

export function websiteNameFromUrl(input) {
  const url = new URL(normalizeWebsiteUrl(input));
  const base = url.hostname.replace(/^www\./, '').split('.')[0] || url.hostname;
  return base
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export function parseBulkText(text) {
  const rows = [];
  const lines = String(text ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    const parts = line.split('|').map((part) => part.trim()).filter(Boolean);
    if (parts.length >= 2) {
      rows.push({ name: parts[0], url: parts[1] });
    } else {
      rows.push({ name: '', url: parts[0] });
    }
  }
  return rows;
}

export function validateImportRows(rows, existingUrls = new Set()) {
  const seen = new Set();
  return rows.map((row, index) => {
    const sourceName = String(row.name ?? row['Website Name'] ?? row.website_name ?? '').trim();
    const sourceUrl = String(row.url ?? row['Website URL'] ?? row.website_url ?? '').trim();
    try {
      const url = normalizeWebsiteUrl(sourceUrl);
      const name = sourceName || websiteNameFromUrl(url);
      if (existingUrls.has(url)) {
        return { rowNumber: index + 1, name, url, valid: false, reason: 'Already added' };
      }
      if (seen.has(url)) {
        return { rowNumber: index + 1, name, url, valid: false, reason: 'Duplicate in import' };
      }
      seen.add(url);
      return { rowNumber: index + 1, name, url, valid: true, reason: '' };
    } catch (error) {
      return {
        rowNumber: index + 1,
        name: sourceName,
        url: sourceUrl,
        valid: false,
        reason: error.message || 'Invalid URL'
      };
    }
  });
}

export function escapeCsv(value) {
  const text = String(value ?? '');
  if (/[",\n]/.test(text)) return `"${text.replaceAll('"', '""')}"`;
  return text;
}

export function toCsv(rows, headers) {
  const lines = [headers.map((header) => escapeCsv(header.label)).join(',')];
  for (const row of rows) {
    lines.push(headers.map((header) => escapeCsv(row[header.key])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

export function safeScreenshotName(value) {
  return String(value).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'website';
}

export function screenshotPublicPath(filePath) {
  const normalized = filePath.split(path.sep).join('/');
  const marker = '/data/screenshots/';
  const index = normalized.indexOf(marker);
  return index >= 0 ? `/screenshots/${normalized.slice(index + marker.length)}` : normalized;
}

export function statusLabel(status) {
  return {
    working: 'Added and working',
    missing: 'Not added',
    error: 'Added but link has error',
    menu_unavailable: 'Menu could not be opened',
    skipped: 'Not tested'
  }[status] || status || 'Not tested';
}
