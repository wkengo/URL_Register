'use strict';

const LEDGER_HEADERS = ['大分類', '中分類', '種別', 'タイトル', 'コメント', 'URL'];
const VIDEO_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com', 'vimeo.com', 'dailymotion.com', 'dai.ly',
  'nicovideo.jp', 'nico.ms', 'twitch.tv', 'tiktok.com', 'bilibili.com', 'b23.tv', 'microsoftstream.com', 'stream.microsoft.com'];
const VIDEO_EXTENSIONS = ['mp4', 'webm', 'mov', 'm4v', 'wmv', 'avi', 'mkv'];
const MATERIAL_EXTENSIONS = ['pdf', 'ppt', 'pptx', 'pptm', 'doc', 'docx', 'docm', 'xls', 'xlsx', 'xlsm', 'csv', 'txt', 'zip'];
const clean = value => String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

function findHeaders(rows) {
  for (let index = 0; index < Math.min(30, rows.length); index++) {
    const headings = [...rows[index].cells];
    const found = LEDGER_HEADERS.map(name => headings
      .filter(([, cell]) => cell.value.normalize('NFKC').toLowerCase() === name.toLowerCase()));
    if (found.every(matches => matches.length === 1)) {
      const optionalColumn = name => {
        const matches = headings.filter(([, cell]) => cell.value.normalize('NFKC') === name);
        if (matches.length > 1) throw Error('台帳の「' + name + '」見出しが複数あります。');
        return matches[0]?.[0];
      };
      return {index, columns: found.map(matches => matches[0][0]), sourceColumn: optionalColumn('ソース元'),
        ratingColumn: optionalColumn('おすすめ度'), searchWordsColumn: optionalColumn('検索ワード')};
    }
  }
  return null;
}

function webURL(value) {
  if (!/^https?:\/\/[^\s]/i.test(value) || /[\r\n\t]/.test(value)) return '';
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href : '';
  } catch {
    return '';
  }
}

function classifyLink(value) {
  if (!value) return '';
  const normalized = value.toLowerCase();
  const host = normalized.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#:]/, 1)[0];
  const extension = normalized.split(/[?#]/, 1)[0].match(/\.([a-z0-9]+)$/)?.[1];
  if (VIDEO_HOSTS.some(domain => host === domain || host.endsWith('.' + domain)) || VIDEO_EXTENSIONS.includes(extension)) return '動画';
  return MATERIAL_EXTENSIONS.includes(extension) ? '資料' : 'Webページ';
}

function readLedgerRows(rows, header) {
  const result = [];
  for (const row of rows.slice(header.index + 1)) {
    const cells = header.columns.map(column => row.cells.get(column));
    const sourceCell = row.cells.get(header.sourceColumn);
    const ratingCell = row.cells.get(header.ratingColumn);
    const searchWordsCell = row.cells.get(header.searchWordsColumn);
    const hasData = cells.some((cell, index) => cell?.value && (index !== 2 || !cell.error));
    if (!sourceCell?.value && !sourceCell?.error && !ratingCell?.value && !ratingCell?.error && !hasData) continue;
    const [category, middle, savedType, title, comment, displayURL] = cells.map(cell => cell?.value || '');
    const url = displayURL;
    const typeCell = cells[2];
    if (sourceCell?.error || ratingCell?.error || cells.slice(0, 5).some((cell, index) => cell?.error && index !== 2)) {
      throw Error('台帳 ' + row.number + '行目に数式エラーがあります。');
    }
    if (!title) throw Error('台帳 ' + row.number + '行目の「タイトル」が空欄です。');
    const type = typeCell?.error ? classifyLink(url) : savedType;
    const rating = ratingCell?.value.normalize('NFKC') || '';
    if (rating && !/^[123]$/.test(rating)) {
      throw Error('台帳 ' + row.number + '行目の「おすすめ度」は、空欄・1・2・3のいずれかにしてください。');
    }
    result.push({category, middle, type, title, comment, url, href: webURL(url), source: sourceCell?.value || '',
      rating, searchWords: searchWordsCell?.error ? '' : searchWordsCell?.value || '', index: result.length});
  }
  return result;
}

function usableEmailAddress(value) {
  return /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9.-]+\.[A-Z0-9-]+$/i.test(value) ? value : '';
}

function readCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let insideQuotes = false;
  let closedQuote = false;

  function endField() {
    row.push(field);
    field = '';
    closedQuote = false;
  }

  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    if (insideQuotes) {
      if (character !== '"') {
        field += character;
      } else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else {
        insideQuotes = false;
        closedQuote = true;
      }
    } else if (character === ',') {
      endField();
    } else if (character === '\r' || character === '\n') {
      endField();
      rows.push(row);
      row = [];
      if (character === '\r' && text[index + 1] === '\n') index++;
    } else if (character === '"' && !field && !closedQuote) {
      insideQuotes = true;
    } else if (closedQuote || character === '"') {
      throw Error('CSVの引用符が不正です。');
    } else {
      field += character;
    }
  }
  if (insideQuotes) throw Error('CSVの引用符が閉じていません。');
  if (field || row.length || closedQuote) {
    endField();
    rows.push(row);
  }
  return rows;
}

function parseLedgerCsv(text) {
  const errors = new Set(['#REF!', '#N/A', '#VALUE!', '#DIV/0!', '#NAME?', '#NUM!', '#NULL!', '#ERROR!']);
  const rows = readCsv(text).map((values, index) => ({
    number: index + 1,
    cells: new Map(values.map((raw, column) => {
      const value = clean(raw);
      return [column, {value, error: errors.has(value)}];
    }))
  }));
  const header = findHeaders(rows);
  if (!header) {
    throw Error('「台帳」タブのCSVに「' + LEDGER_HEADERS.join('／') + '」の見出しが見つかりません。');
  }
  const address = usableEmailAddress(clean(LEDGER_CONFIG.contactEmail));
  return {rows: readLedgerRows(rows, header), admin: {address, issue: ''}};
}

async function loadGoogleSheets() {
  let url;
  try {
    url = new URL(LEDGER_CONFIG.csvUrl);
    if (url.origin !== 'https://docs.google.com'
        || !/^\/spreadsheets\/d\/e\/[^/]+\/pub$/.test(url.pathname)
        || url.searchParams.get('gid') !== '0'
        || url.searchParams.get('single') !== 'true'
        || url.searchParams.get('output') !== 'csv') throw Error();
  } catch {
    throw Error('assets/config.js に「台帳」タブの公開CSVのURLを設定してください。');
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    url.searchParams.set('_', Date.now());
    const response = await fetch(url, {
      cache: 'no-store', credentials: 'omit', signal: controller.signal
    });
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
      throw Error('「台帳」タブがCSV形式でウェブに公開されているか確認してください（HTTP ' + response.status + '）。');
    }
    return parseLedgerCsv(await response.text());
  } catch (error) {
    if (error instanceof TypeError) throw Error('Googleの公開CSVに接続できません。URLと公開設定を確認してください。');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
