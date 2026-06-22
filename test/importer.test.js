import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { rowsFromUpload } from '../src/importer.js';

test('reads CSV website rows', async () => {
  const buffer = Buffer.from('Website Name,Website URL\nSite A,https://a.com\n"Site, B",https://b.com\n');
  const rows = await rowsFromUpload({ originalname: 'sites.csv', mimetype: 'text/csv', buffer });
  assert.deepEqual(rows, [
    { name: 'Site A', url: 'https://a.com' },
    { name: 'Site, B', url: 'https://b.com' }
  ]);
});

test('reads XLSX website rows', async () => {
  const filePath = path.resolve('test/fixtures/sites.xlsx');
  const buffer = await fs.readFile(filePath);
  const rows = await rowsFromUpload({ originalname: 'sites.xlsx', mimetype: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer });
  assert.deepEqual(rows, [
    { name: 'Site A', url: 'https://a.com' },
    { name: 'Site B', url: 'https://b.com' }
  ]);
});
