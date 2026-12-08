/* Призма — разбор файлов со словами (CSV / TXT / TSV / текст из Anki) и экспорт в CSV. */

/* ───────────── кодировка ───────────── */

/** Байты файла → текст. Понимает BOM (UTF-8/UTF-16), UTF-8 без BOM и windows-1251 (так часто сохраняет Excel). */
export function decodeText(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    return { text: new TextDecoder('windows-1251').decode(bytes), encoding: 'windows-1251' };
  }
}

/* ───────────── язык ───────────── */

const LANGS = {
  de: ['de', 'deu', 'ger', 'german', 'deutsch', 'немецкий', 'нем', 'нем.', 'немецкий язык', '🇩🇪'],
  en: ['en', 'eng', 'english', 'английский', 'англ', 'англ.', 'анг', 'английский язык', 'en-us', 'en-gb', '🇬🇧', '🇺🇸'],
};

export function normalizeLang(value) {
  const v = String(value ?? '').trim().toLowerCase();
  if (!v) return null;
  for (const [code, names] of Object.entries(LANGS)) if (names.includes(v)) return code;
  return null;
}

/* ───────────── разбор таблицы ───────────── */

const clean = (s) => String(s ?? '').replace(/ /g, ' ').replace(/[​﻿]/g, '').trim();

/**
 * Делит текст на записи. Понимает кавычки ("" внутри — это кавычка), переводы строк внутри кавычек, \r\n.
 * limit — максимум столбцов: всё после (limit-1)-го разделителя остаётся в последнем столбце.
 * Возвращает [{ cells:string[], line:number }], line — номер строки файла, где запись началась.
 */
export function parseDelimited(text, delimiter, limit = Infinity) {
  const records = [];
  let cells = [];
  let cell = '';
  let inQuotes = false;
  let line = 1;
  let startLine = 1;
  let wasQuoted = false;
  const dl = delimiter.length;

  const endCell = () => {
    cells.push(cell);
    cell = '';
    wasQuoted = false;
  };
  const endRecord = () => {
    endCell();
    if (cells.some((c) => c.trim() !== '')) records.push({ cells, line: startLine });
    cells = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else inQuotes = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === '' && !wasQuoted) {
      inQuotes = true;
      wasQuoted = true;
    } else if (cells.length < limit - 1 && text.startsWith(delimiter, i)) {
      endCell();
      i += dl - 1;
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      endRecord();
      line++;
      startLine = line;
    } else {
      cell += ch;
    }
  }
  if (cell !== '' || cells.length) endRecord();
  return records;
}

const PRIMARY_DELIMS = ['\t', ';', '|', ','];
const TEXT_DELIMS = [' - ', ' – ', ' — ', ' = ', ' : '];

/** Подбирает разделитель по первым строкам. Возвращает { delimiter, textual } (textual — «слово - перевод»). */
export function detectDelimiter(text) {
  const lines = text
    .split(/\r\n|\n|\r/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .slice(0, 20);
  if (!lines.length) return { delimiter: ';', textual: false };
  for (const d of PRIMARY_DELIMS) {
    const hit = lines.filter((l) => l.includes(d)).length;
    if (hit / lines.length >= 0.7) return { delimiter: d, textual: false };
  }
  for (const d of TEXT_DELIMS) {
    const hit = lines.filter((l) => l.includes(d)).length;
    if (hit / lines.length >= 0.7) return { delimiter: d, textual: true };
  }
  return { delimiter: ';', textual: false };
}

const HEADER_NAMES = {
  front: ['word', 'слово', 'front', 'term', 'термин', 'вопрос', 'фраза', 'слово/фраза', 'слово или фраза', 'source', 'оригинал'],
  back: ['translation', 'перевод', 'back', 'answer', 'ответ', 'meaning', 'значение', 'target'],
  lang: ['lang', 'language', 'язык', 'яз'],
  example: ['example', 'пример', 'sentence', 'предложение', 'context', 'контекст', 'example sentence'],
  deck: ['deck', 'колода', 'категория', 'тема', 'category', 'topic', 'группа'],
};

function detectHeader(cells) {
  const map = {};
  cells.forEach((c, i) => {
    const name = c.trim().toLowerCase();
    for (const [field, names] of Object.entries(HEADER_NAMES)) {
      if (names.includes(name) && map[field] === undefined) map[field] = i;
    }
  });
  return map.front !== undefined && map.back !== undefined ? map : null;
}

/**
 * Разбирает текст файла со словами.
 * Столбцы: слово; перевод; язык; пример; колода (язык, пример и колода — по желанию).
 * Первая строка может быть заголовком (слово;перевод;…). Строки, начинающиеся с #, пропускаются.
 *
 * opts: { defaultLang, defaultDeck }
 * Возвращает { rows:[{front,back,lang,example,deck,line}], errors:[{line,reason}], warnings:[{line,reason}],
 *              delimiter, hasHeader, total }
 */
export function parseWords(text, { defaultLang = 'de', defaultDeck = 'Основная' } = {}) {
  const src = String(text ?? '').replace(/^﻿/, '');
  const { delimiter, textual } = detectDelimiter(src);
  // Строки-комментарии (например, «#separator:tab» из экспорта Anki) пропускаем.
  const records = parseDelimited(src, delimiter, textual ? 2 : Infinity).filter((r) => !r.cells[0].trimStart().startsWith('#'));

  const result = { rows: [], errors: [], warnings: [], delimiter, hasHeader: false, total: 0 };
  if (!records.length) return result;

  let map = detectHeader(records[0].cells);
  let dataRecords = records;
  if (map) {
    result.hasHeader = true;
    dataRecords = records.slice(1);
  } else {
    // Без заголовка: слово, перевод, затем либо язык, либо пример (смотрим на содержимое 3-го столбца).
    const third = dataRecords.map((r) => clean(r.cells[2])).filter(Boolean);
    const thirdIsLang = third.length > 0 && third.filter((v) => normalizeLang(v)).length / third.length >= 0.8;
    map = thirdIsLang ? { front: 0, back: 1, lang: 2, example: 3, deck: 4 } : { front: 0, back: 1, example: 2, deck: 3 };
  }

  for (const rec of dataRecords) {
    result.total++;
    const get = (field) => (map[field] === undefined ? '' : clean(rec.cells[map[field]]));
    const front = get('front');
    const back = get('back');
    if (!front && !back) {
      result.errors.push({ line: rec.line, reason: 'пустая строка' });
      continue;
    }
    if (!front) {
      result.errors.push({ line: rec.line, reason: 'нет слова' });
      continue;
    }
    if (!back) {
      result.errors.push({ line: rec.line, reason: `нет перевода для «${front}»` });
      continue;
    }
    const langRaw = get('lang');
    let lang = defaultLang;
    if (langRaw) {
      const l = normalizeLang(langRaw);
      if (l) lang = l;
      else result.warnings.push({ line: rec.line, reason: `язык «${langRaw}» не распознан — взят язык по умолчанию` });
    }
    result.rows.push({ front, back, lang, example: get('example'), deck: get('deck') || defaultDeck, line: rec.line });
  }
  return result;
}

/* ───────────── ключ дубликатов ───────────── */

/** Нормализованный ключ «слова»: язык + регистр + пробелы. */
export function dupKey(lang, front) {
  return `${lang}\u0001${String(front).trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

/* ───────────── экспорт ───────────── */

const q = (v) => {
  const s = String(v ?? '');
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** Карточки → CSV (разделитель «;», с BOM — Excel открывает без «кракозябр»). Обратные карточки не дублируются. */
export function toCsv(cards) {
  const lines = ['слово;перевод;язык;пример;колода'];
  for (const c of cards) {
    if (c.deleted || c.dir === 'rev') continue;
    lines.push([c.front, c.back, c.lang, c.example || '', c.deck || ''].map(q).join(';'));
  }
  return '﻿' + lines.join('\r\n') + '\r\n';
}
