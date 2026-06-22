import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeWebsiteUrl, websiteNameFromUrl, parseBulkText, validateImportRows } from '../src/utils.js';

test('normalizes website URLs and removes root trailing slash', () => {
  assert.equal(normalizeWebsiteUrl('Example.COM/'), 'https://example.com');
  assert.equal(normalizeWebsiteUrl('http://Example.com/news/'), 'http://example.com/news');
});

test('creates a readable name from a domain', () => {
  assert.equal(websiteNameFromUrl('https://india-daily-buzz.com'), 'India Daily Buzz');
});

test('parses line-by-line and name-pipe-url formats', () => {
  assert.deepEqual(parseBulkText('https://a.com\nSite B | https://b.com'), [
    { name: '', url: 'https://a.com' },
    { name: 'Site B', url: 'https://b.com' }
  ]);
});

test('detects duplicates and existing URLs', () => {
  const rows = validateImportRows([
    { name: 'A', url: 'https://a.com/' },
    { name: 'A again', url: 'https://a.com' },
    { name: 'Existing', url: 'https://existing.com' }
  ], new Set(['https://existing.com']));
  assert.equal(rows[0].valid, true);
  assert.equal(rows[1].reason, 'Duplicate in import');
  assert.equal(rows[2].reason, 'Already added');
});
