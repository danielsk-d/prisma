import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeText, normalizeLang, parseDelimited, detectDelimiter, parseWords, dupKey, toCsv } from '../js/csv.js';

const cp1251 = (s) =>
  Uint8Array.from([...s].map((ch) => {
    const c = ch.charCodeAt(0);
    if (c >= 0x430 && c <= 0x44f) return c - 0x430 + 0xe0;
    if (c === 0x451) return 0xb8;
    return c;
  }));

test('decodeText: UTF-8 с BOM, без BOM, UTF-16 и windows-1251', () => {
  const utf8 = new TextEncoder().encode('Привет;мир');
  assert.deepEqual(decodeText(utf8), { text: 'Привет;мир', encoding: 'UTF-8' });
  const withBom = Uint8Array.from([0xef, 0xbb, 0xbf, ...utf8]);
  assert.deepEqual(decodeText(withBom), { text: 'Привет;мир', encoding: 'UTF-8' });
  const utf16 = Uint8Array.from([0xff, 0xfe, ...Buffer.from('слово;перевод', 'utf16le')]);
  assert.deepEqual(decodeText(utf16), { text: 'слово;перевод', encoding: 'UTF-16' });
  assert.deepEqual(decodeText(cp1251('слово;перевод')), { text: 'слово;перевод', encoding: 'windows-1251' });
  assert.deepEqual(decodeText(new TextEncoder().encode('Haus;dom')), { text: 'Haus;dom', encoding: 'UTF-8' });
});

test('normalizeLang', () => {
  for (const v of ['de', 'DE', ' Deutsch ', 'немецкий', 'German', 'нем']) assert.equal(normalizeLang(v), 'de', v);
  for (const v of ['en', 'English', 'английский', 'англ.', 'EN-GB']) assert.equal(normalizeLang(v), 'en', v);
  for (const v of ['', null, undefined, 'fr', 'klingon']) assert.equal(normalizeLang(v), null, String(v));
});

test('parseDelimited: кавычки, экранированные кавычки, переносы строк, CRLF', () => {
  const r = parseDelimited('a;"b;c";d\r\n"x ""y"" z";2;3\r\n\r\n"line1\nline2";x\nlast;row', ';');
  assert.deepEqual(r.map((x) => x.cells), [
    ['a', 'b;c', 'd'],
    ['x "y" z', '2', '3'],
    ['line1\nline2', 'x'],
    ['last', 'row'],
  ]);
  assert.deepEqual(r.map((x) => x.line), [1, 2, 4, 6]);
});

test('parseDelimited: limit оставляет хвост в последнем столбце', () => {
  const r = parseDelimited('der Tisch - стол - мебель', ' - ', 2);
  assert.deepEqual(r[0].cells, ['der Tisch', 'стол - мебель']);
});

test('detectDelimiter', () => {
  assert.equal(detectDelimiter('a;b\nc;d').delimiter, ';');
  assert.equal(detectDelimiter('a\tb\nc\td').delimiter, '\t');
  assert.equal(detectDelimiter('a,b\nc,d').delimiter, ',');
  assert.equal(detectDelimiter('a|b\nc|d').delimiter, '|');
  assert.equal(detectDelimiter('Haus;дом, жилище\nTisch;стол').delimiter, ';');
  assert.deepEqual(detectDelimiter('der Tisch - стол\ndas Haus - дом'), { delimiter: ' - ', textual: true });
  assert.equal(detectDelimiter('#comment\n\nHaus\tдом').delimiter, '\t');
});

test('parseWords: русский заголовок, язык и колода из файла', () => {
  const text = 'слово;перевод;язык;пример;колода\ndas Haus;дом;de;Das Haus ist groß.;A1\nthe house;дом;English;;Home\n';
  const r = parseWords(text);
  assert.equal(r.hasHeader, true);
  assert.equal(r.delimiter, ';');
  assert.deepEqual(r.rows.map(({ front, back, lang, example, deck }) => ({ front, back, lang, example, deck })), [
    { front: 'das Haus', back: 'дом', lang: 'de', example: 'Das Haus ist groß.', deck: 'A1' },
    { front: 'the house', back: 'дом', lang: 'en', example: '', deck: 'Home' },
  ]);
  assert.equal(r.rows[0].line, 2);
});

test('parseWords: английский заголовок, запятая, порядок столбцов любой', () => {
  const r = parseWords('translation,word,deck\nдом,house,Basics\n');
  assert.equal(r.hasHeader, true);
  assert.deepEqual([r.rows[0].front, r.rows[0].back, r.rows[0].deck], ['house', 'дом', 'Basics']);
});

test('parseWords: без заголовка — только слово и перевод, подставляются значения по умолчанию', () => {
  const r = parseWords('Haus;дом\nTisch;стол', { defaultLang: 'en', defaultDeck: 'Мои слова' });
  assert.equal(r.hasHeader, false);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows.map((x) => [x.lang, x.deck]), [['en', 'Мои слова'], ['en', 'Мои слова']]);
});

test('parseWords: третий столбец — язык, если там коды языков, иначе пример', () => {
  const withLang = parseWords('Haus;дом;de\nhouse;дом;en');
  assert.deepEqual(withLang.rows.map((r) => r.lang), ['de', 'en']);
  assert.deepEqual(withLang.rows.map((r) => r.example), ['', '']);

  const withExample = parseWords('Haus;дом;Das Haus ist alt.;A1\nTisch;стол;Der Tisch ist neu.;A1', { defaultLang: 'de' });
  assert.deepEqual(withExample.rows.map((r) => r.example), ['Das Haus ist alt.', 'Der Tisch ist neu.']);
  assert.deepEqual(withExample.rows.map((r) => r.deck), ['A1', 'A1']);
  assert.deepEqual(withExample.rows.map((r) => r.lang), ['de', 'de']);
});

test('parseWords: ошибки и предупреждения с номерами строк', () => {
  const r = parseWords('слово;перевод;язык\nHaus;дом;de\nTisch;;de\n;стол;de\nHund;собака;klingon\n');
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.errors.map((e) => e.line), [3, 4]);
  assert.match(r.errors[0].reason, /нет перевода/);
  assert.match(r.errors[1].reason, /нет слова/);
  assert.equal(r.warnings.length, 1);
  assert.equal(r.warnings[0].line, 5);
  assert.equal(r.rows[1].lang, 'de');
});

test('parseWords: экспорт Anki (табуляция, строки #)', () => {
  const r = parseWords('#separator:tab\n#html:false\nHaus\tдом\nTisch\tстол\n');
  assert.equal(r.delimiter, '\t');
  assert.deepEqual(r.rows.map((x) => [x.front, x.back]), [['Haus', 'дом'], ['Tisch', 'стол']]);
  assert.equal(r.errors.length, 0);
});

test('parseWords: формат «слово - перевод»', () => {
  const r = parseWords('der Tisch - стол\ndas Haus - дом - жилище\n');
  assert.equal(r.delimiter, ' - ');
  assert.deepEqual(r.rows.map((x) => [x.front, x.back]), [['der Tisch', 'стол'], ['das Haus', 'дом - жилище']]);
});

test('parseWords: пустой файл, BOM, пробелы и неразрывные пробелы', () => {
  assert.deepEqual(parseWords('').rows, []);
  assert.deepEqual(parseWords('   \n\n').rows, []);
  const r = parseWords('﻿слово;перевод\n  Haus  ; дом \n');
  assert.equal(r.hasHeader, true);
  assert.deepEqual([r.rows[0].front, r.rows[0].back], ['Haus', 'дом']);
});

test('parseWords: 5000 строк разбираются быстро', () => {
  const lines = Array.from({ length: 5000 }, (_, i) => `слово${i};перевод${i};de`);
  const t0 = Date.now();
  const r = parseWords(lines.join('\n'));
  assert.equal(r.rows.length, 5000);
  assert.ok(Date.now() - t0 < 1500);
});

test('dupKey не различает регистр и лишние пробелы, но различает язык', () => {
  assert.equal(dupKey('de', ' Das  Haus '), dupKey('de', 'das haus'));
  assert.notEqual(dupKey('de', 'Rat'), dupKey('en', 'Rat'));
});

test('toCsv → parseWords: данные не теряются (кавычки, «;», обратные и удалённые карточки пропускаются)', () => {
  const cards = [
    { front: 'das Haus', back: 'дом; жильё', lang: 'de', example: 'Er sagte: "Hallo"', deck: 'A1', dir: 'fwd' },
    { front: 'дом; жильё', back: 'das Haus', lang: 'de', example: '', deck: 'A1', dir: 'rev' },
    { front: 'x', back: 'y', lang: 'en', example: '', deck: 'B', dir: 'fwd', deleted: true },
    { front: 'to run', back: 'бежать', lang: 'en', example: '', deck: 'B', dir: 'fwd' },
  ];
  const csv = toCsv(cards);
  assert.ok(csv.startsWith('﻿'));
  const r = parseWords(csv);
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows.map(({ front, back, lang, example, deck }) => ({ front, back, lang, example, deck })), [
    { front: 'das Haus', back: 'дом; жильё', lang: 'de', example: 'Er sagte: "Hallo"', deck: 'A1' },
    { front: 'to run', back: 'бежать', lang: 'en', example: '', deck: 'B' },
  ]);
});
