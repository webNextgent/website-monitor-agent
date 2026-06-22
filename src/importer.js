import path from 'node:path';
import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

function parseCsvLine(line) {
  const cells = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      cells.push(current.trim());
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current.trim());
  return cells;
}

export async function rowsFromUpload(file) {
  if (!file) return [];
  const extension = path.extname(file.originalname).toLowerCase();
  if (extension === '.xlsx') {
    const files = unzipSync(new Uint8Array(file.buffer));
    const decoder = new TextDecoder('utf-8');
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });
    const decodeFile = (name) => files[name] ? decoder.decode(files[name]) : '';

    const sharedStrings = [];
    const sharedXml = decodeFile('xl/sharedStrings.xml');
    if (sharedXml) {
      const sharedDoc = parser.parse(sharedXml);
      const items = sharedDoc?.sst?.si ? (Array.isArray(sharedDoc.sst.si) ? sharedDoc.sst.si : [sharedDoc.sst.si]) : [];
      for (const item of items) {
        if (typeof item?.t === 'string' || typeof item?.t === 'number') sharedStrings.push(String(item.t));
        else {
          const runs = item?.r ? (Array.isArray(item.r) ? item.r : [item.r]) : [];
          sharedStrings.push(runs.map((run) => String(run?.t ?? '')).join(''));
        }
      }
    }

    let sheetPath = 'xl/worksheets/sheet1.xml';
    const workbookXml = decodeFile('xl/workbook.xml');
    const relsXml = decodeFile('xl/_rels/workbook.xml.rels');
    if (workbookXml && relsXml) {
      const workbookDoc = parser.parse(workbookXml);
      const relsDoc = parser.parse(relsXml);
      const firstSheet = Array.isArray(workbookDoc?.workbook?.sheets?.sheet)
        ? workbookDoc.workbook.sheets.sheet[0]
        : workbookDoc?.workbook?.sheets?.sheet;
      const relId = firstSheet?.['@_r:id'];
      const relationships = relsDoc?.Relationships?.Relationship
        ? (Array.isArray(relsDoc.Relationships.Relationship) ? relsDoc.Relationships.Relationship : [relsDoc.Relationships.Relationship])
        : [];
      const relation = relationships.find((rel) => rel?.['@_Id'] === relId);
      if (relation?.['@_Target']) {
        const target = String(relation['@_Target']).replace(/^\//, '').replace(/^xl\//, '');
        sheetPath = `xl/${target}`.replace(/\/+/g, '/');
      }
    }

    const sheetXml = decodeFile(sheetPath);
    if (!sheetXml) throw new Error('Could not read the first worksheet from the XLSX file.');
    const sheetDoc = parser.parse(sheetXml);
    const rawRows = sheetDoc?.worksheet?.sheetData?.row
      ? (Array.isArray(sheetDoc.worksheet.sheetData.row) ? sheetDoc.worksheet.sheetData.row : [sheetDoc.worksheet.sheetData.row])
      : [];

    const columnIndex = (reference) => {
      const letters = String(reference || '').match(/^[A-Z]+/i)?.[0]?.toUpperCase() || 'A';
      let index = 0;
      for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
      return index - 1;
    };
    const valueFromCell = (cell) => {
      const type = cell?.['@_t'];
      if (type === 'inlineStr') return String(cell?.is?.t ?? '');
      const raw = cell?.v ?? '';
      if (type === 's') return sharedStrings[Number(raw)] ?? '';
      return String(raw);
    };
    const matrix = rawRows.map((row) => {
      const cells = row?.c ? (Array.isArray(row.c) ? row.c : [row.c]) : [];
      const values = [];
      for (const cell of cells) values[columnIndex(cell?.['@_r'])] = valueFromCell(cell).trim();
      return values;
    }).filter((row) => row.some((value) => String(value || '').trim()));

    if (matrix.length === 0) return [];
    const headers = matrix[0].map((value) => String(value || '').toLowerCase().trim());
    const nameIndex = headers.findIndex((value) => ['website name', 'name', 'website_name'].includes(value));
    const urlIndex = headers.findIndex((value) => ['website url', 'url', 'website_url'].includes(value));
    return matrix.slice(1).map((values) => ({
      name: nameIndex >= 0 ? values[nameIndex] || '' : values[0] || '',
      url: urlIndex >= 0 ? values[urlIndex] || '' : values[1] || values[0] || ''
    }));
  }

  if (extension === '.csv' || file.mimetype.includes('csv') || file.mimetype.startsWith('text/')) {
    const lines = file.buffer.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
    if (lines.length === 0) return [];
    const header = parseCsvLine(lines[0]).map((value) => value.toLowerCase());
    const nameIndex = header.findIndex((value) => ['website name', 'name', 'website_name'].includes(value));
    const urlIndex = header.findIndex((value) => ['website url', 'url', 'website_url'].includes(value));
    return lines.slice(1).map((line) => {
      const values = parseCsvLine(line);
      return {
        name: nameIndex >= 0 ? values[nameIndex] : values[0] || '',
        url: urlIndex >= 0 ? values[urlIndex] : values[1] || values[0] || ''
      };
    });
  }

  throw new Error('Only CSV and XLSX files are supported.');
}
