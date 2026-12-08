/* Призма — интерфейс приложения. Без фреймворков: всё строится через маленький помощник h(). */
import {
  State, Rating, MINUTE, DAY, DEFAULT_SETTINGS, normalizeSettings, parseSteps, stepsToText,
  createCard, createCardPair, resetCard, answerCard, previewAnswers, pickNext, todayCounts,
  foreignText, dayStart, addDays, formatDays,
} from './srs.js';
import { decodeText, parseWords, dupKey, toCsv } from './csv.js';
import { stateBuckets, forecast, activity, accuracy, streak } from './stats.js';
import * as db from './db.js';
import { createSync } from './sync.js';
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';

const APP_VERSION = '1.0.0';

/* ═════════════ утилиты ═════════════ */

const $ = (sel, root = document) => root.querySelector(sel);
const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'textContent', 'className', 'htmlFor']);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'html') el.innerHTML = v; // только для статичных иконок
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (PROPS.has(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (kid) => {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(add);
    else el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  };
  kids.forEach(add);
  return el;
}

const ICONS = {
  book: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  list: '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><circle cx="3.5" cy="6" r=".6"/><circle cx="3.5" cy="12" r=".6"/><circle cx="3.5" cy="18" r=".6"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  chart: '<line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/>',
  sliders: '<line x1="4" y1="21" x2="4" y2="14"/><line x1="4" y1="10" x2="4" y2="3"/><line x1="12" y1="21" x2="12" y2="12"/><line x1="12" y1="8" x2="12" y2="3"/><line x1="20" y1="21" x2="20" y2="16"/><line x1="20" y1="12" x2="20" y2="3"/><line x1="1" y1="14" x2="7" y2="14"/><line x1="9" y1="8" x2="15" y2="8"/><line x1="17" y1="16" x2="23" y2="16"/>',
  speaker: '<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M19 5a10 10 0 0 1 0 14"/>',
  undo: '<polyline points="1 4 1 10 7 10"/><path d="M3.5 15a9 9 0 1 0 2.1-9.4L1 10"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  cloud: '<path d="M18 10h-1.3A8 8 0 1 0 9 20h9a5 5 0 0 0 0-10z"/>',
  search: '<circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.6" y2="16.6"/>',
  swap: '<polyline points="17 1 21 5 17 9"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/><polyline points="7 23 3 19 7 15"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
};

const icon = (name) =>
  h('span', { class: 'ico', html: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>` });

const iconBtn = (name, onclick, label) => h('button', { class: 'icon-btn', type: 'button', onclick, 'aria-label': label, title: label }, icon(name));

const plural = (n, [one, few, many]) => {
  const m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return few;
  return many;
};
const cardsWord = (n) => `${n} ${plural(n, ['карточка', 'карточки', 'карточек'])}`;
const LANG_NAME = { de: 'Немецкий', en: 'Английский' };

function toast(message, kind = 'ok') {
  const t = h('div', { class: `toast ${kind}` }, message);
  $('#toasts').append(t);
  setTimeout(() => t.classList.add('out'), kind === 'err' ? 5000 : 2400);
  setTimeout(() => t.remove(), kind === 'err' ? 5400 : 2800);
}

function openModal(build) {
  const dlg = h('dialog', { class: 'modal glass' });
  const close = () => dlg.open && dlg.close();
  dlg.append(build(close));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) close();
  });
  document.body.append(dlg);
  dlg.showModal();
  return { close, dlg };
}

function askConfirm(text, okText = 'Удалить', danger = true) {
  return new Promise((resolve) => {
    let answer = false;
    const { dlg } = openModal((close) =>
      h('div', { class: 'modal-body' },
        h('p', { class: 'modal-text' }, text),
        h('div', { class: 'modal-actions' },
          h('button', { class: 'btn', type: 'button', onclick: close }, 'Отмена'),
          h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, type: 'button', onclick: () => { answer = true; close(); } }, okText))));
    dlg.addEventListener('close', () => resolve(answer));
  });
}

const ls = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* приватный режим */ } },
};

/* ═════════════ состояние ═════════════ */

const state = {
  cards: new Map(),
  settings: normalizeSettings(),
  view: 'study',
  filter: ls.get('prisma.filter', { deck: '', lang: '' }),
  today: { newDone: 0, reviewsDone: 0 },
  dayKey: 0,
  extraNew: 0,
  buried: new Set(),
  study: { card: null, kind: null, info: null, revealed: false, shownAt: 0, undo: null },
  waitTimer: null,
  words: { query: '', lang: '', status: '', deck: '', limit: 100 },
  addTab: 'manual',
  addLang: ls.get('prisma.addLang', 'de'),
  addReverse: ls.get('prisma.addReverse', false),
  imp: { text: '', name: '', encoding: '', parsed: null, lang: ls.get('prisma.addLang', 'de'), deck: '', dup: 'skip', reverse: false, result: null },
};

const liveCards = () => [...state.cards.values()].filter((c) => !c.deleted);
const decksList = () => [...new Set(liveCards().map((c) => c.deck || 'Основная'))].sort((a, b) => a.localeCompare(b, 'ru'));

async function loadAll() {
  state.cards = new Map((await db.getAll('cards')).map((c) => [c.id, c]));
  const st = await db.getMeta('settings');
  state.settings = normalizeSettings(st?.data);
  await refreshToday();
}

async function refreshToday() {
  const now = Date.now();
  const rh = state.settings.rolloverHour;
  const ds = dayStart(now, rh);
  state.today = todayCounts(await db.getLogsSince(ds), now, rh);
  if (state.dayKey !== ds) {
    state.dayKey = ds;
    state.buried = new Set();
    const saved = ls.get('prisma.extraNew', null);
    state.extraNew = saved && saved.day === ds ? saved.n : 0;
  }
}

async function saveCards(cards) {
  const now = Date.now();
  const stamped = cards.map((c) => ({ ...c, updated_at: Math.max(c.updated_at || 0, now) }));
  for (const c of stamped) state.cards.set(c.id, c);
  await db.putMany('cards', stamped, true);
  sync.schedule();
  return stamped;
}

async function saveSettings(patch) {
  state.settings = normalizeSettings({ ...state.settings, ...patch });
  await db.setMeta('settings', { data: state.settings, updated_at: Date.now(), dirty: 1 });
  sync.schedule();
}

/* ═════════════ синхронизация ═════════════ */

const getConfig = () => {
  const own = ls.get('prisma.cfg', null);
  return { url: own?.url || SUPABASE_URL, key: own?.key || SUPABASE_KEY };
};

const sync = createSync({
  store: { getMeta: db.getMeta, setMeta: db.setMeta, getDirty: db.getDirty, markClean: db.markClean, applyRemote: db.applyRemote, markAllDirty: db.markAllDirty },
  getConfig,
  storage: localStorage,
  onChange: async (ev) => {
    renderSyncBadge();
    if (ev.synced && (ev.synced.pulled > 0 || ev.synced.settingsChanged)) {
      await loadAll();
      afterExternalChange();
    }
    if (state.view === 'settings') refreshSyncPanel?.();
  },
});

let refreshSyncPanel = null;

function afterExternalChange() {
  const s = state.study;
  const fresh = s.card && state.cards.get(s.card.id);
  if (s.card && fresh && !fresh.deleted) s.card = fresh;
  else if (state.view === 'study') advance();
  if (['study', 'words', 'stats'].includes(state.view) && !document.querySelector('dialog[open]')) render();
  else renderNav();
}

function renderSyncBadge() {
  const el = $('#syncbadge');
  if (!el) return;
  const st = sync.status();
  let text = 'Без синхронизации';
  let cls = 'off';
  if (sync.isSignedIn()) {
    if (st.state === 'syncing') { text = 'Синхронизация…'; cls = 'busy'; }
    else if (st.state === 'error') { text = st.errorKind === 'network' ? 'Нет сети' : 'Ошибка синхронизации'; cls = 'err'; }
    else { text = st.last ? `Синхронизировано ${new Date(st.last).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : 'Вход выполнен'; cls = 'ok'; }
  }
  el.className = `syncbadge ${cls}`;
  el.replaceChildren(h('i', { class: 'dot' }), text);
  el.onclick = () => go('settings');
}

/* ═════════════ произношение ═════════════ */

function pickVoice(code) {
  const voices = window.speechSynthesis?.getVoices?.() || [];
  const norm = (v) => v.lang.replace('_', '-');
  return voices.find((v) => norm(v) === code) || voices.find((v) => norm(v).startsWith(code.slice(0, 2)));
}

function speak(text, lang) {
  if (!('speechSynthesis' in window) || !text) return;
  speechSynthesis.cancel();
  const code = lang === 'de' ? 'de-DE' : state.settings.enAccent;
  const u = new SpeechSynthesisUtterance(text);
  u.lang = code;
  const v = pickVoice(code);
  if (v) u.voice = v;
  u.rate = 0.9;
  speechSynthesis.speak(u);
}

const speakCard = (c) => speak(foreignText(c), c.lang);

/* ═════════════ повторение ═════════════ */

function advance() {
  const now = Date.now();
  const info = pickNext([...state.cards.values()], {
    settings: state.settings, now, today: state.today, extraNew: state.extraNew,
    deck: state.filter.deck, lang: state.filter.lang, buried: state.buried,
  });
  const s = state.study;
  Object.assign(s, { info, card: info.card, kind: info.kind, revealed: false, shownAt: now });
  clearTimeout(state.waitTimer);
  if (!info.card && info.nextLearnAt) {
    const wait = Math.max(1000, info.nextLearnAt - state.settings.learnAheadMinutes * MINUTE - now + 400);
    state.waitTimer = setTimeout(() => {
      if (state.view === 'study' && !state.study.card) { advance(); render(); }
    }, wait);
  }
  if (s.card && state.settings.autoSpeak && s.card.dir === 'fwd') speakCard(s.card);
}

function reveal() {
  const s = state.study;
  if (!s.card || s.revealed) return;
  s.revealed = true;
  render();
  if (state.settings.autoSpeak && s.card.dir === 'rev') speakCard(s.card);
}

async function rate(rating) {
  const s = state.study;
  const cur = s.card;
  if (!cur || !s.revealed) return;
  const now = Date.now();
  const { card, log } = answerCard(cur, rating, state.settings, now, { ms: Math.min(60000, now - s.shownAt) });
  s.undo = { before: cur, log };
  state.cards.set(card.id, card);
  if (cur.state === State.New) state.today.newDone++;
  else if (cur.state === State.Review) state.today.reviewsDone++;
  state.buried.add(card.pair || card.id);
  advance();
  render();
  await db.putMany('cards', [card], true);
  await db.putMany('logs', [log], true);
  sync.schedule();
}

async function undoLast() {
  const u = state.study.undo;
  if (!u) return;
  const now = Date.now();
  const restored = { ...u.before, updated_at: now };
  const log = { ...u.log, deleted: true, updated_at: now };
  state.cards.set(restored.id, restored);
  if (u.before.state === State.New) state.today.newDone = Math.max(0, state.today.newDone - 1);
  else if (u.before.state === State.Review) state.today.reviewsDone = Math.max(0, state.today.reviewsDone - 1);
  state.buried.delete(restored.pair || restored.id);
  state.study.undo = null;
  state.study.card = restored;
  state.study.kind = u.before.state === State.New ? 'new' : u.before.state === State.Review ? 'review' : 'learn';
  state.study.revealed = false;
  state.study.shownAt = now;
  state.study.info = pickNext([...state.cards.values()], { settings: state.settings, now, today: state.today, extraNew: state.extraNew, deck: state.filter.deck, lang: state.filter.lang, buried: state.buried });
  render();
  await db.putMany('cards', [restored], true);
  await db.putMany('logs', [log], true);
  sync.schedule();
}

function upcomingText() {
  const now = Date.now();
  let next = null;
  for (const c of state.cards.values()) {
    if (c.deleted || c.state !== State.Review) continue;
    if (state.filter.deck && c.deck !== state.filter.deck) continue;
    if (state.filter.lang && c.lang !== state.filter.lang) continue;
    if (c.due > now && (next === null || c.due < next)) next = c.due;
  }
  if (next === null) return '';
  const days = Math.round((next - dayStart(now, state.settings.rolloverHour)) / DAY);
  return days <= 1 ? 'Ближайшее повторение — завтра.' : `Ближайшее повторение — через ${formatDays(days)}.`;
}

/* ═════════════ экран «Учить» ═════════════ */

function isIosBrowser() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  return ios && !navigator.standalone && !matchMedia('(display-mode: standalone)').matches;
}

function viewStudy() {
  const s = state.study;
  const root = h('section', { class: 'view study' });

  const deckSel = h('select', { 'aria-label': 'Колода', onchange: (e) => setFilter({ deck: e.target.value }) },
    h('option', { value: '' }, 'Все колоды'),
    decksList().map((d) => h('option', { value: d, selected: state.filter.deck === d }, d)));
  const langSel = h('select', { 'aria-label': 'Язык', onchange: (e) => setFilter({ lang: e.target.value }) },
    h('option', { value: '' }, 'Все языки'),
    h('option', { value: 'de', selected: state.filter.lang === 'de' }, 'Немецкий'),
    h('option', { value: 'en', selected: state.filter.lang === 'en' }, 'Английский'));
  root.append(h('div', { class: 'filters' }, deckSel, langSel));

  const counts = s.info?.counts || { new: 0, learn: 0, review: 0 };
  const chip = (kind, label, n) => h('span', { class: `chip kind-${kind} ${s.kind === kind ? 'on' : ''}` }, label, h('b', {}, n));
  root.append(h('div', { class: 'counts' }, chip('new', 'Новые', counts.new), chip('learn', 'Изучаются', counts.learn), chip('review', 'Повтор', counts.review)));

  if (isIosBrowser() && !ls.get('prisma.hintDismissed', false)) {
    root.append(h('div', { class: 'hint glass' },
      h('div', {}, h('b', {}, 'Установите на iPhone: '), 'нажмите «Поделиться» в Safari → «На экран «Домой»». Так приложение откроется без адресной строки и не потеряет данные.'),
      h('button', { class: 'btn btn-small', type: 'button', onclick: () => { ls.set('prisma.hintDismissed', true); render(); } }, 'Понятно')));
  }

  const c = s.card;
  if (!c) { root.append(emptyPanel(s.info)); return root; }

  const kindName = { new: 'Новая', learn: 'Изучение', review: 'Повторение' }[s.kind];
  const lang = c.dir === 'fwd' ? c.lang : 'ru';
  root.append(h('article', { class: `card glass ${s.revealed ? 'revealed' : ''}` },
    h('div', { class: 'card-top' },
      h('span', { class: `badge lang-${c.lang}` }, c.lang.toUpperCase()),
      h('span', { class: 'deck' }, c.deck || 'Основная'),
      c.dir === 'rev' && h('span', { class: 'deck' }, '· обратная'),
      h('span', { class: 'spacer' }),
      h('span', { class: 'kind' }, kindName),
      iconBtn('speaker', () => speakCard(c), 'Произнести (S)'),
      iconBtn('edit', () => editCard(c), 'Править (E)')),
    h('div', { class: 'q', lang }, c.front),
    s.revealed && [
      h('div', { class: 'ray-line' }),
      h('div', { class: 'a', lang: c.dir === 'fwd' ? 'ru' : c.lang }, c.back),
      c.example && h('div', { class: 'ex', lang: c.lang }, c.example),
    ]));

  if (!s.revealed) {
    root.append(h('div', { class: 'actions' }, h('button', { class: 'btn btn-primary btn-wide', type: 'button', onclick: reveal }, 'Показать ответ', h('kbd', {}, 'Пробел'))));
  } else {
    const names = { 1: 'Снова', 2: 'Трудно', 3: 'Хорошо', 4: 'Легко' };
    const cls = { 1: 'again', 2: 'hard', 3: 'good', 4: 'easy' };
    root.append(h('div', { class: 'rates' },
      previewAnswers(c, state.settings, Date.now()).map((p) =>
        h('button', { class: `rate ${cls[p.rating]}`, type: 'button', onclick: () => rate(p.rating) },
          h('span', { class: 'rate-label' }, names[p.rating]),
          h('span', { class: 'rate-int' }, p.label),
          h('kbd', {}, p.rating)))));
  }
  if (s.undo) root.append(h('button', { class: 'btn btn-ghost btn-small undo', type: 'button', onclick: undoLast }, icon('undo'), 'Отменить последний ответ'));
  return root;
}

function setFilter(patch) {
  state.filter = { ...state.filter, ...patch };
  ls.set('prisma.filter', state.filter);
  advance();
  render();
}

const SAMPLE = `слово;перевод;язык;пример;колода
das Haus;дом;de;Das Haus ist groß.;Пример: немецкий
die Katze;кошка;de;Die Katze schläft.;Пример: немецкий
lernen;учить;de;Ich lerne Deutsch.;Пример: немецкий
Wie geht's?;Как дела?;de;;Пример: немецкий
to figure out;разобраться, понять;en;I can't figure out this problem.;Пример: английский
by the way;кстати;en;;Пример: английский
reliable;надёжный;en;This car is very reliable.;Пример: английский
Could you repeat that, please?;Не могли бы вы повторить?;en;;Пример: английский`;

function emptyPanel(info) {
  const total = liveCards().length;
  const box = h('div', { class: 'empty glass' });
  if (!total) {
    box.append(
      h('h2', {}, 'Пока нет слов'),
      h('p', { class: 'muted' }, 'Добавьте слова вручную или загрузите файл CSV — это можно делать в любое время.'),
      h('div', { class: 'row-btns' },
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go('add') }, 'Добавить слова'),
        h('button', { class: 'btn', type: 'button', onclick: () => importText(SAMPLE, 'Пример') }, 'Загрузить пример')));
    return box;
  }
  const done = state.today.newDone + state.today.reviewsDone;
  box.append(
    h('div', { class: 'big-check' }, icon('check')),
    h('h2', {}, done ? 'На сегодня всё' : 'Сейчас повторять нечего'),
    h('p', { class: 'muted' }, done ? `Сегодня: ${state.today.reviewsDone} повторений и ${state.today.newDone} новых.` : 'Загляните позже или добавьте новые слова.'));
  if (info?.nextLearnAt) {
    const mins = Math.max(1, Math.round((info.nextLearnAt - Date.now()) / MINUTE));
    box.append(h('p', { class: 'muted' }, `Следующая карточка через ~${mins} мин — она появится сама.`));
  }
  const up = upcomingText();
  if (up) box.append(h('p', { class: 'muted' }, up));
  if (info?.reviewLeft > 0) box.append(h('p', { class: 'muted' }, `Дневной лимит повторений исчерпан (осталось ${info.reviewLeft}). Изменить: Ещё → Повторение.`));
  const btns = h('div', { class: 'row-btns' });
  if (info?.newLeft > 0) {
    btns.append(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => {
      state.extraNew += 10;
      ls.set('prisma.extraNew', { day: state.dayKey, n: state.extraNew });
      advance(); render();
    } }, `Ещё 10 новых (доступно ${info.newLeft})`));
  }
  btns.append(h('button', { class: 'btn', type: 'button', onclick: () => go('add') }, 'Добавить слова'));
  box.append(btns);
  return box;
}

/* ═════════════ правка карточки ═════════════ */

const twinsOf = (c) => liveCards().filter((x) => x.pair === c.pair && x.id !== c.id);

function applyContent(c, { word, trans, example, deck, lang }) {
  return { ...c, front: c.dir === 'rev' ? trans : word, back: c.dir === 'rev' ? word : trans, example, deck, lang };
}

function stateText(c) {
  const now = Date.now();
  if (c.state === State.New) return 'Новая';
  if (c.state === State.Learning || c.state === State.Relearning) return 'Изучается';
  if (c.due <= now) return 'Пора повторить';
  const days = Math.round((c.due - dayStart(now, state.settings.rolloverHour)) / DAY);
  return days <= 1 ? 'Повторение завтра' : `Повторение через ${formatDays(days)}`;
}

function editCard(card) {
  const c = state.cards.get(card.id) || card;
  const word = h('input', { type: 'text', value: foreignText(c), autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false' });
  const trans = h('input', { type: 'text', value: c.dir === 'rev' ? c.front : c.back });
  const ex = h('input', { type: 'text', value: c.example || '' });
  const deck = h('input', { type: 'text', value: c.deck || 'Основная', list: 'decks-edit' });
  const langSel = h('select', {}, h('option', { value: 'de', selected: c.lang === 'de' }, 'Немецкий'), h('option', { value: 'en', selected: c.lang === 'en' }, 'Английский'));

  openModal((close) => h('form', { class: 'modal-body', onsubmit: async (e) => {
    e.preventDefault();
    if (!word.value.trim() || !trans.value.trim()) { toast('Слово и перевод не должны быть пустыми', 'warn'); return; }
    const content = { word: word.value.trim(), trans: trans.value.trim(), example: ex.value.trim(), deck: deck.value.trim() || 'Основная', lang: langSel.value };
    const saved = await saveCards([c, ...twinsOf(c)].map((x) => applyContent(x, content)));
    if (state.study.card && saved.some((x) => x.id === state.study.card.id)) state.study.card = state.cards.get(state.study.card.id);
    close(); render(); toast('Сохранено');
  } },
    h('h2', {}, 'Карточка'),
    h('label', {}, 'Слово / фраза', word),
    h('label', {}, 'Перевод', trans),
    h('label', {}, 'Пример', ex),
    h('div', { class: 'two' }, h('label', {}, 'Колода', deck), h('label', {}, 'Язык', langSel)),
    h('datalist', { id: 'decks-edit' }, decksList().map((d) => h('option', { value: d }))),
    h('p', { class: 'muted small' }, `${stateText(c)} · интервал ${c.interval} д · повторов ${c.reps} · ошибок ${c.lapses}${c.dir === 'rev' ? ' · обратная карточка' : ''}`),
    h('div', { class: 'modal-actions' },
      h('button', { class: 'btn btn-danger', type: 'button', onclick: async () => {
        const tw = twinsOf(c);
        if (!(await askConfirm(tw.length ? 'Удалить карточку вместе с обратной?' : 'Удалить карточку?'))) return;
        const now = Date.now();
        await saveCards([c, ...tw].map((x) => ({ ...x, deleted: true, updated_at: now })));
        if (state.study.card?.id === c.id || tw.some((x) => x.id === state.study.card?.id)) advance();
        close(); render(); toast('Удалено');
      } }, 'Удалить'),
      h('button', { class: 'btn', type: 'button', onclick: async () => {
        if (!(await askConfirm('Сбросить прогресс? Карточка снова станет новой.', 'Сбросить', false))) return;
        await saveCards([resetCard(c, Date.now())]);
        if (state.study.card?.id === c.id) advance();
        close(); render(); toast('Прогресс сброшен');
      } }, 'Сбросить прогресс'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Закрыть'),
      h('button', { class: 'btn btn-primary', type: 'submit' }, 'Сохранить'))));
}

/* ═════════════ экран «Слова» ═════════════ */

function viewWords() {
  const w = state.words;
  const root = h('section', { class: 'view words' });
  const q = h('input', { type: 'search', placeholder: 'Поиск: слово, перевод, пример', value: w.query, autocomplete: 'off', oninput: (e) => { w.query = e.target.value; w.limit = 100; update(); } });
  const mkSel = (key, label, opts) => h('select', { 'aria-label': label, onchange: (e) => { w[key] = e.target.value; w.limit = 100; update(); } },
    opts.map(([v, t]) => h('option', { value: v, selected: w[key] === v }, t)));
  root.append(
    h('div', { class: 'search glass' }, icon('search'), q),
    h('div', { class: 'filters wrap' },
      mkSel('lang', 'Язык', [['', 'Все языки'], ['de', 'Немецкий'], ['en', 'Английский']]),
      mkSel('status', 'Статус', [['', 'Любой статус'], ['new', 'Новые'], ['learning', 'Изучаются'], ['review', 'Повторение'], ['due', 'Пора повторить']]),
      mkSel('deck', 'Колода', [['', 'Все колоды'], ...decksList().map((d) => [d, d])])));
  const info = h('div', { class: 'muted small count-line' });
  const list = h('div', { class: 'list' });
  root.append(info, list);

  function update() {
    const now = Date.now();
    const needle = w.query.trim().toLowerCase();
    let items = liveCards().filter((c) => {
      if (w.lang && c.lang !== w.lang) return false;
      if (w.deck && (c.deck || 'Основная') !== w.deck) return false;
      if (w.status === 'new' && c.state !== State.New) return false;
      if (w.status === 'learning' && c.state !== State.Learning && c.state !== State.Relearning) return false;
      if (w.status === 'review' && c.state !== State.Review) return false;
      if (w.status === 'due' && !(c.state !== State.New && c.due <= now)) return false;
      if (needle && !`${c.front} ${c.back} ${c.example || ''}`.toLowerCase().includes(needle)) return false;
      return true;
    });
    items.sort((a, b) => b.created_at - a.created_at || (a.dir === 'fwd' ? -1 : 1));
    info.textContent = `${cardsWord(items.length)} из ${liveCards().length}`;
    list.replaceChildren(
      ...items.slice(0, w.limit).map((c) => h('button', { class: 'row glass', type: 'button', onclick: () => editCard(c) },
        h('div', { class: 'row-main' },
          h('div', { class: 'row-front' }, c.front),
          h('div', { class: 'row-back' }, c.back)),
        h('div', { class: 'row-meta' },
          h('span', { class: `badge lang-${c.lang}` }, c.lang.toUpperCase()),
          c.dir === 'rev' && h('span', { class: 'rev', title: 'Обратная карточка' }, icon('swap')),
          h('span', { class: `st st-${c.state}` }, stateText(c))))),
      items.length > w.limit && h('button', { class: 'btn', type: 'button', onclick: () => { w.limit += 200; update(); } }, `Показать ещё (${items.length - w.limit})`),
      !items.length && h('div', { class: 'empty glass' }, h('p', { class: 'muted' }, liveCards().length ? 'Ничего не найдено.' : 'Слов пока нет — добавьте их на вкладке «Добавить».')));
  }
  update();
  return root;
}

/* ═════════════ экран «Добавить» ═════════════ */

function dupIndex() {
  const map = new Map();
  for (const c of liveCards()) if (c.dir === 'fwd') map.set(dupKey(c.lang, c.front), c);
  return map;
}

function viewAdd() {
  const root = h('section', { class: 'view add' });
  const seg = h('div', { class: 'seg tabs', role: 'tablist' },
    ['manual', 'file'].map((id) => h('button', { type: 'button', class: state.addTab === id ? 'on' : '', onclick: () => { state.addTab = id; render(); } }, id === 'manual' ? 'Вручную' : 'Из файла')));
  root.append(seg, state.addTab === 'manual' ? addManual() : addImport());
  return root;
}

function langSeg(value, onChange) {
  return h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Язык' },
    [['de', 'Немецкий'], ['en', 'Английский']].map(([v, t]) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(value === v), class: value === v ? 'on' : '', onclick: (e) => {
      e.currentTarget.parentElement.querySelectorAll('button').forEach((b) => { b.classList.remove('on'); b.setAttribute('aria-checked', 'false'); });
      e.currentTarget.classList.add('on'); e.currentTarget.setAttribute('aria-checked', 'true');
      onChange(v);
    } }, t)));
}

function addManual() {
  let lang = state.addLang;
  const front = h('input', { type: 'text', placeholder: lang === 'de' ? 'например: das Haus' : 'например: to figure out', autocapitalize: 'off', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'next' });
  const back = h('input', { type: 'text', placeholder: 'перевод', enterkeyhint: 'next' });
  const ex = h('input', { type: 'text', placeholder: 'пример (необязательно)', enterkeyhint: 'done' });
  const deck = h('input', { type: 'text', value: ls.get('prisma.addDeck', 'Основная'), list: 'decks-add', autocomplete: 'off' });
  const rev = h('input', { type: 'checkbox', checked: state.addReverse, onchange: (e) => { state.addReverse = e.target.checked; ls.set('prisma.addReverse', state.addReverse); } });
  const dupNote = h('div', { class: 'dup-note small' });
  const recent = h('div', { class: 'recent' });

  const checkDup = () => {
    const d = front.value.trim() ? dupIndex().get(dupKey(lang, front.value)) : null;
    dupNote.textContent = d ? `Уже есть: ${d.front} — ${d.back}` : '';
    dupNote.classList.toggle('on', !!d);
  };
  front.addEventListener('input', checkDup);
  front.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); back.focus(); } });
  back.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); ex.focus(); } });

  const form = h('form', { class: 'form glass', onsubmit: async (e) => {
    e.preventDefault();
    const f = front.value.trim(), b = back.value.trim();
    if (!f || !b) { toast('Заполните слово и перевод', 'warn'); (f ? back : front).focus(); return; }
    const dup = dupIndex().get(dupKey(lang, f));
    if (dup && !(await askConfirm(`Такое слово уже есть: «${dup.front} — ${dup.back}». Добавить ещё раз?`, 'Добавить', false))) return;
    const opts = { front: f, back: b, lang, example: ex.value.trim(), deck: deck.value.trim() || 'Основная', now: Date.now() };
    const cards = rev.checked ? createCardPair(opts) : [createCard(opts)];
    await saveCards(cards);
    ls.set('prisma.addDeck', opts.deck);
    recent.prepend(h('div', { class: 'recent-item' }, icon('check'), h('span', {}, `${f} — ${b}`)));
    while (recent.children.length > 5) recent.lastChild.remove();
    front.value = ''; back.value = ''; ex.value = ''; dupNote.textContent = ''; dupNote.classList.remove('on');
    front.focus();
    if (!state.study.card) advance();
    renderNav();
  } },
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Язык'), langSeg(lang, (v) => { lang = v; state.addLang = v; ls.set('prisma.addLang', v); front.placeholder = v === 'de' ? 'например: das Haus' : 'например: to figure out'; checkDup(); })),
    h('label', {}, 'Слово или фраза', front, dupNote),
    h('label', {}, 'Перевод', back),
    h('label', {}, 'Пример', ex),
    h('label', {}, 'Колода', deck),
    h('datalist', { id: 'decks-add' }, decksList().map((d) => h('option', { value: d }))),
    h('label', { class: 'check' }, rev, h('span', {}, 'Создать обратную карточку (перевод → слово)')),
    h('button', { class: 'btn btn-primary btn-wide', type: 'submit' }, 'Добавить'));
  return h('div', {}, form, recent);
}

/* ── импорт ── */

function addImport() {
  const im = state.imp;
  const root = h('div', { class: 'import' });
  const fileInput = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values', class: 'visually-hidden', onchange: async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const { text, encoding } = decodeText(await file.arrayBuffer());
    im.text = text; im.name = file.name.replace(/\.[^.]+$/, ''); im.encoding = encoding; im.result = null;
    if (!im.deck) im.deck = im.name;
    reparse(); render();
  } });
  const drop = h('div', { class: 'drop glass', tabindex: '0', role: 'button', onclick: () => fileInput.click(), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } } },
    icon('plus'),
    h('div', {}, h('b', {}, 'Выбрать файл'), h('div', { class: 'muted small' }, 'CSV, TXT или TSV — слово;перевод;язык;пример;колода')),
    fileInput);
  ['dragover', 'dragenter'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
  drop.addEventListener('drop', async (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    const { text, encoding } = decodeText(await file.arrayBuffer());
    im.text = text; im.name = file.name.replace(/\.[^.]+$/, ''); im.encoding = encoding; im.result = null;
    if (!im.deck) im.deck = im.name;
    reparse(); render();
  });

  const paste = h('textarea', { rows: '4', placeholder: 'Или вставьте текст: по одному слову в строке, например\nder Tisch;стол\ndas Haus - дом', value: im.text, spellcheck: 'false', oninput: (e) => {
    im.text = e.target.value; im.encoding = ''; im.result = null;
    clearTimeout(paste._t);
    paste._t = setTimeout(() => { reparse(); renderPreview(); }, 350);
  } });
  root.append(drop, h('label', {}, 'Текст', paste));

  const opts = h('div', { class: 'form glass' });
  const preview = h('div', { class: 'preview' });

  const deckInput = h('input', { type: 'text', value: im.deck, placeholder: 'Основная', list: 'decks-imp', onchange: (e) => { im.deck = e.target.value.trim(); reparse(); renderPreview(); } });
  opts.append(
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Язык по умолчанию (если в файле нет столбца «язык»)'), langSeg(im.lang, (v) => { im.lang = v; reparse(); renderPreview(); })),
    h('label', {}, 'Колода по умолчанию', deckInput),
    h('datalist', { id: 'decks-imp' }, decksList().map((d) => h('option', { value: d }))),
    h('label', {}, 'Если такое слово уже есть',
      h('select', { onchange: (e) => { im.dup = e.target.value; renderPreview(); } },
        [['skip', 'Пропустить'], ['update', 'Обновить перевод, пример и колоду (прогресс сохранится)'], ['add', 'Добавить ещё раз']].map(([v, t]) => h('option', { value: v, selected: im.dup === v }, t)))),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: im.reverse, onchange: (e) => { im.reverse = e.target.checked; renderPreview(); } }), h('span', {}, 'Создать обратные карточки (перевод → слово)')));
  root.append(opts, preview);

  function reparse() {
    im.parsed = im.text.trim() ? parseWords(im.text, { defaultLang: im.lang, defaultDeck: im.deck || 'Основная' }) : null;
  }

  function renderPreview() {
    const p = im.parsed;
    if (im.result) {
      preview.replaceChildren(h('div', { class: 'result glass' }, icon('check'), h('div', {}, h('b', {}, 'Готово'), h('div', { class: 'muted' }, im.result)),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => go('study') }, 'Начать учить')));
      return;
    }
    if (!p) { preview.replaceChildren(); return; }
    const dups = dupIndex();
    const seen = new Set();
    let dupCount = 0;
    for (const r of p.rows) {
      const k = dupKey(r.lang, r.front);
      if (dups.has(k) || seen.has(k)) dupCount++;
      seen.add(k);
    }
    const delimName = { '\t': 'табуляция', ';': ';', ',': ',', '|': '|' }[p.delimiter] || `«${p.delimiter.trim() || p.delimiter}»`;
    const willAdd = im.dup === 'add' ? p.rows.length : p.rows.length - (im.dup === 'skip' ? dupCount : 0);
    const meta = [`Найдено строк: ${p.rows.length}`, `разделитель: ${delimName}`, im.encoding && `кодировка: ${im.encoding}`, p.hasHeader && 'заголовок найден'].filter(Boolean).join(' · ');

    const table = h('table', { class: 'ptable' },
      h('thead', {}, h('tr', {}, ['Слово', 'Перевод', 'Яз.', 'Пример', 'Колода'].map((t) => h('th', {}, t)))),
      h('tbody', {}, p.rows.slice(0, 8).map((r) => h('tr', { class: dups.has(dupKey(r.lang, r.front)) ? 'dup' : '' },
        h('td', {}, r.front), h('td', {}, r.back), h('td', {}, r.lang.toUpperCase()), h('td', {}, r.example), h('td', {}, r.deck)))));

    preview.replaceChildren(
      h('div', { class: 'glass pv' },
        h('div', { class: 'pv-meta' }, meta),
        p.rows.length ? h('div', { class: 'tablewrap' }, table) : h('p', { class: 'muted' }, 'Не удалось найти слова. Проверьте формат: слово;перевод в каждой строке.'),
        p.rows.length > 8 && h('div', { class: 'muted small' }, `…и ещё ${p.rows.length - 8}`),
        dupCount > 0 && h('div', { class: 'note' }, `Уже есть в базе или повторяются в файле: ${dupCount}`),
        p.warnings.length > 0 && h('details', { class: 'note' }, h('summary', {}, `Предупреждения: ${p.warnings.length}`), p.warnings.slice(0, 20).map((w) => h('div', { class: 'small' }, `строка ${w.line}: ${w.reason}`))),
        p.errors.length > 0 && h('details', { class: 'note err' }, h('summary', {}, `Пропущено строк с ошибками: ${p.errors.length}`), p.errors.slice(0, 30).map((w) => h('div', { class: 'small' }, `строка ${w.line}: ${w.reason}`))),
        h('button', { class: 'btn btn-primary btn-wide', type: 'button', disabled: !p.rows.length || (!willAdd && im.dup !== 'update'), onclick: runImport },
          im.dup === 'update' ? `Импортировать (${p.rows.length})` : `Импортировать ${willAdd}`)));
  }

  async function runImport() {
    const p = im.parsed;
    if (!p?.rows.length) return;
    const dups = dupIndex();
    const twins = new Map();
    for (const c of liveCards()) if (c.dir === 'rev') twins.set(c.pair, c);
    const now = Date.now();
    const out = [];
    let seq = 0, added = 0, skipped = 0, updated = 0;
    for (const r of p.rows) {
      const k = dupKey(r.lang, r.front);
      const ex = dups.get(k);
      if (ex && im.dup === 'skip') { skipped++; continue; }
      if (ex && im.dup === 'update') {
        out.push({ ...ex, back: r.back, example: r.example || ex.example, deck: r.deck });
        const tw = twins.get(ex.pair);
        if (tw) out.push({ ...tw, front: r.back, example: r.example || tw.example, back: ex.front, deck: r.deck });
        updated++;
        continue;
      }
      const o = { front: r.front, back: r.back, lang: r.lang, example: r.example, deck: r.deck, now, seq };
      const cards = im.reverse ? createCardPair(o) : [createCard(o)];
      seq += cards.length;
      out.push(...cards);
      dups.set(k, cards[0]);
      added++;
    }
    await saveCards(out);
    const parts = [`добавлено слов: ${added}`];
    if (updated) parts.push(`обновлено: ${updated}`);
    if (skipped) parts.push(`пропущено дубликатов: ${skipped}`);
    im.result = parts.join(', ');
    im.text = ''; im.parsed = null;
    advance();
    render();
  }

  reparse();
  renderPreview();
  return root;
}

async function importText(text, deckName) {
  const p = parseWords(text, { defaultLang: 'de', defaultDeck: deckName });
  const dups = dupIndex();
  const now = Date.now();
  const cards = [];
  p.rows.forEach((r, i) => {
    if (dups.has(dupKey(r.lang, r.front))) return;
    cards.push(createCard({ front: r.front, back: r.back, lang: r.lang, example: r.example, deck: r.deck, now, seq: i }));
  });
  await saveCards(cards);
  advance();
  render();
  toast(`Добавлено: ${cardsWord(cards.length)}`);
}

/* ═════════════ экран «Статистика» ═════════════ */

function bars(items, { cls = '' } = {}) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return h('div', { class: `bars ${cls}` }, items.map((i) =>
    h('div', { class: 'bar-col', title: `${i.title}: ${i.value}` },
      h('span', { class: 'bar-val' }, i.value || ''),
      h('div', { class: 'bar-track' }, h('div', { class: `bar ${i.cls || ''}`, style: { height: `${i.value ? Math.max(4, (i.value / max) * 100) : 0}%` } })),
      h('span', { class: 'bar-label' }, i.label))));
}

function viewStats() {
  const root = h('section', { class: 'view stats' });
  const now = Date.now();
  const rh = state.settings.rolloverHour;
  const cards = liveCards();
  const b = stateBuckets(cards);
  const tiles = h('div', { class: 'tiles' });
  const slot = h('div', {});
  root.append(tiles, slot);

  const dayLabel = (ts) => new Date(ts).getDate();
  const fc = forecast(cards, now, 14, rh);

  const dist = h('div', { class: 'dist-bar' },
    [['new', b.new, 'Новые'], ['learning', b.learning, 'Изучаются'], ['young', b.young, 'Молодые (<21 дня)'], ['mature', b.mature, 'Зрелые (≥21 дня)']].map(([k, n]) =>
      n ? h('div', { class: `seg-${k}`, style: { flex: String(n) }, title: `${k}: ${n}` }) : null));
  const legend = h('div', { class: 'legend' },
    [['new', b.new, 'Новые'], ['learning', b.learning, 'Изучаются'], ['young', b.young, 'Молодые (<21 дня)'], ['mature', b.mature, 'Зрелые (≥21 дня)']].map(([k, n, t]) =>
      h('span', {}, h('i', { class: `sw seg-${k}` }), `${t}: `, h('b', {}, n))));

  tiles.append(
    tile('Всего карточек', b.total),
    tile('Сегодня', state.today.newDone + state.today.reviewsDone, `${state.today.newDone} нов. · ${state.today.reviewsDone} повт.`));

  slot.append(
    h('div', { class: 'panel glass' }, h('h3', {}, 'Состав колоды'), b.total ? [dist, legend] : h('p', { class: 'muted' }, 'Пока пусто.')),
    h('div', { class: 'panel glass' }, h('h3', {}, 'Нагрузка на 14 дней'), h('div', { class: 'muted small' }, 'Сколько карточек придётся повторить (сегодня — вместе с просроченными)'),
      bars(fc.map((d, i) => ({ value: d.count, label: dayLabel(d.day), title: i === 0 ? 'сегодня' : new Date(d.day).toLocaleDateString('ru-RU'), cls: i === 0 ? 'today' : '' })))));

  const logsPanel = h('div', { class: 'panel glass' }, h('h3', {}, 'Повторения за 14 дней'), h('p', { class: 'muted' }, 'Загрузка…'));
  slot.append(logsPanel);
  db.getLogsSince(addDays(dayStart(now, rh), -120)).then((logs) => {
    if (state.view !== 'stats') return;
    const act = activity(logs, now, 14, rh);
    const acc = accuracy(logs, now, 7, rh);
    const st = streak(logs, now, rh);
    logsPanel.replaceChildren(h('h3', {}, 'Повторения за 14 дней'),
      bars(act.map((d) => ({ value: d.count, label: dayLabel(d.day), title: new Date(d.day).toLocaleDateString('ru-RU'), cls: 'act' }))));
    tiles.append(tile('Точность за 7 дней', acc === null ? '—' : `${Math.round(acc * 100)}%`, 'ответы не «Снова»'), tile('Серия', st, plural(st, ['день', 'дня', 'дней']) + ' подряд'));
  });
  return root;
}

const tile = (label, value, sub) => h('div', { class: 'tile glass' }, h('div', { class: 'tile-label' }, label), h('div', { class: 'tile-value' }, value), sub && h('div', { class: 'tile-sub' }, sub));

/* ═════════════ экран «Ещё» (настройки) ═════════════ */

function field(label, input, hint) {
  return h('label', { class: 'setting' }, h('span', { class: 'setting-label' }, label), input, hint && h('span', { class: 'muted small' }, hint));
}

function stepsField(key, label, hint) {
  const input = h('input', { type: 'text', value: stepsToText(state.settings[key]), autocomplete: 'off', onchange: async (e) => {
    const steps = parseSteps(e.target.value);
    if (!steps.length && key === 'learningSteps') { toast('Нужен хотя бы один шаг, например: 1 10', 'warn'); e.target.value = stepsToText(state.settings[key]); return; }
    await saveSettings({ [key]: steps });
    e.target.value = stepsToText(state.settings[key]);
    toast('Сохранено');
  } });
  return field(label, input, hint);
}

function numField(key, label, { step = 1, min = 0, max = 9999, hint } = {}) {
  const input = h('input', { type: 'number', inputmode: 'decimal', step: String(step), min: String(min), max: String(max), value: String(state.settings[key]), onchange: async (e) => {
    await saveSettings({ [key]: e.target.value });
    e.target.value = String(state.settings[key]);
    toast('Сохранено');
  } });
  return field(label, input, hint);
}

function download(name, content, mime) {
  const blob = new Blob([content], { type: mime });
  const file = new File([blob], name, { type: mime });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    navigator.share({ files: [file], title: name }).catch((e) => { if (e.name !== 'AbortError') toast('Не удалось поделиться файлом', 'err'); });
    return;
  }
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

const stamp = () => new Date().toISOString().slice(0, 10);

async function exportJson() {
  const strip = ({ dirty, ...x }) => x;
  const logs = await db.getAll('logs');
  const backup = { app: 'prisma', version: 1, exportedAt: new Date().toISOString(), settings: state.settings, cards: [...state.cards.values()].map(strip), logs: logs.map(strip) };
  download(`prisma-backup-${stamp()}.json`, JSON.stringify(backup), 'application/json');
}

async function importJson(file) {
  let backup;
  try { backup = JSON.parse(await file.text()); } catch { toast('Это не файл резервной копии Призмы', 'err'); return; }
  if (backup?.app !== 'prisma' || !Array.isArray(backup.cards)) { toast('Это не файл резервной копии Призмы', 'err'); return; }
  const changed = await db.mergeBackup(backup);
  await loadAll();
  advance();
  sync.schedule();
  render();
  toast(`Резервная копия объединена: изменено карточек — ${changed}`);
}

function viewSettings() {
  const root = h('section', { class: 'view settings' });
  const S = state.settings;

  root.append(h('div', { class: 'panel glass' }, h('h3', {}, 'Повторение'),
    stepsField('learningSteps', 'Шаги изучения', 'Через пробел: «1 10» — минуты; можно «1м 10м 1ч 1д». Например: 1 5 15'),
    stepsField('relearnSteps', 'Шаги после ошибки', 'Когда забыли слово на повторении. Пусто — сразу вернуть в повторения'),
    h('div', { class: 'two' }, numField('newPerDay', 'Новых в день', { max: 9999 }), numField('reviewsPerDay', 'Повторений в день', { max: 9999 })),
    h('div', { class: 'two' }, numField('graduatingInterval', 'Первый интервал, дней', { min: 1, max: 365 }), numField('easyInterval', 'Интервал после «Легко», дней', { min: 1, max: 365 })),
    field('Порядок новых карточек', h('select', { onchange: async (e) => { await saveSettings({ newOrder: e.target.value }); advance(); toast('Сохранено'); } },
      h('option', { value: 'added', selected: S.newOrder === 'added' }, 'В порядке добавления'),
      h('option', { value: 'random', selected: S.newOrder === 'random' }, 'В случайном порядке'))),
    h('details', { class: 'adv' }, h('summary', {}, 'Дополнительно'),
      h('div', { class: 'two' }, numField('startingEase', 'Начальная лёгкость', { step: 0.05, min: 1.3, max: 5 }), numField('easyBonus', 'Бонус «Легко»', { step: 0.05, min: 1, max: 3 })),
      h('div', { class: 'two' }, numField('hardInterval', 'Множитель «Трудно»', { step: 0.05, min: 1, max: 2 }), numField('intervalModifier', 'Общий множитель интервалов', { step: 0.05, min: 0.3, max: 3 })),
      h('div', { class: 'two' }, numField('lapseNewInterval', 'Сохранять после ошибки (0–1)', { step: 0.1, min: 0, max: 1 }), numField('maxInterval', 'Макс. интервал, дней', { min: 1, max: 36500 })),
      h('div', { class: 'two' }, numField('learnAheadMinutes', 'Показывать заранее, мин', { min: 0, max: 600 }), numField('rolloverHour', 'Новый день начинается в, ч', { min: 0, max: 12 })),
      h('button', { class: 'btn btn-small', type: 'button', onclick: async () => {
        if (!(await askConfirm('Вернуть настройки повторения по умолчанию?', 'Вернуть', false))) return;
        await saveSettings({ ...DEFAULT_SETTINGS });
        advance(); render(); toast('Настройки сброшены');
      } }, 'Сбросить к значениям по умолчанию'))));

  root.append(h('div', { class: 'panel glass' }, h('h3', {}, 'Произношение'),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: S.autoSpeak, onchange: (e) => saveSettings({ autoSpeak: e.target.checked }) }), h('span', {}, 'Произносить слово автоматически')),
    field('Английский', h('select', { onchange: (e) => saveSettings({ enAccent: e.target.value }) },
      h('option', { value: 'en-US', selected: S.enAccent === 'en-US' }, 'Американский'),
      h('option', { value: 'en-GB', selected: S.enAccent === 'en-GB' }, 'Британский')),
      'Голоса берутся из системы (Настройки → Универсальный доступ → Речь на iPhone; Системные настройки на Mac)')));

  root.append(syncPanel());

  const jsonInput = h('input', { type: 'file', accept: '.json,application/json', class: 'visually-hidden', onchange: (e) => { if (e.target.files[0]) importJson(e.target.files[0]); e.target.value = ''; } });
  root.append(h('div', { class: 'panel glass' }, h('h3', {}, 'Данные'),
    h('p', { class: 'muted small' }, 'Резервная копия — файл со всеми карточками и историей. Его можно открыть на другом устройстве (AirDrop, «Файлы», почта): карточки объединятся, ничего не задвоится.'),
    h('div', { class: 'row-btns' },
      h('button', { class: 'btn', type: 'button', onclick: exportJson }, 'Сохранить копию (JSON)'),
      h('button', { class: 'btn', type: 'button', onclick: () => jsonInput.click() }, 'Загрузить копию'),
      h('button', { class: 'btn', type: 'button', onclick: () => download(`prisma-words-${stamp()}.csv`, toCsv(liveCards().sort((a, b) => a.created_at - b.created_at)), 'text/csv;charset=utf-8') }, 'Слова в CSV'),
      jsonInput),
    h('div', { class: 'danger-zone' },
      h('button', { class: 'btn btn-danger btn-small', type: 'button', onclick: async () => {
        const n = liveCards().length;
        if (!n) { toast('Карточек нет'); return; }
        if (!(await askConfirm(`Удалить все карточки (${n})? Они пропадут и из облака, если подключена синхронизация. Сначала сохраните копию.`, 'Удалить всё'))) return;
        const now = Date.now();
        await saveCards(liveCards().map((c) => ({ ...c, deleted: true, updated_at: now })));
        advance(); render(); toast('Все карточки удалены');
      } }, 'Удалить все карточки'))));

  root.append(h('div', { class: 'panel glass about' }, h('h3', {}, 'О приложении'),
    h('p', { class: 'muted small' }, `Призма ${APP_VERSION}. Горячие клавиши на Mac: Пробел — показать ответ / «Хорошо», 1–4 — оценка, Z — отменить, E — править, S — произнести.`)));
  return root;
}

function syncPanel() {
  const box = h('div', { class: 'panel glass' });
  const draw = () => {
    const cfg = getConfig();
    const own = ls.get('prisma.cfg', null);
    const st = sync.status();
    const user = sync.user();
    const urlIn = h('input', { type: 'url', value: cfg.url, placeholder: 'https://xxxx.supabase.co', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const keyIn = h('input', { type: 'text', value: cfg.key, placeholder: 'sb_publishable_… или eyJ…', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const email = h('input', { type: 'email', placeholder: 'email', autocomplete: 'username', autocapitalize: 'off' });
    const pass = h('input', { type: 'password', placeholder: 'пароль (от 6 символов)', autocomplete: 'current-password' });
    const msg = h('div', { class: 'small sync-msg' });
    const fail = (e) => { msg.textContent = e.message; msg.className = 'small sync-msg err'; };

    const saveCfg = () => { ls.set('prisma.cfg', { url: urlIn.value.trim(), key: keyIn.value.trim() }); toast('Адрес и ключ сохранены'); };

    box.replaceChildren(
      h('h3', {}, 'Синхронизация между устройствами'),
      h('p', { class: 'muted small' }, 'Через бесплатный Supabase. Без неё приложение работает полностью, но данные остаются на этом устройстве.'),
      h('details', { class: 'adv', open: !cfg.url || !cfg.key },
        h('summary', {}, cfg.url && cfg.key ? 'Адрес сервера и ключ' : 'Сначала укажите адрес сервера и ключ'),
        h('label', {}, 'Project URL', urlIn),
        h('label', {}, 'Publishable (anon) key', keyIn),
        h('button', { class: 'btn btn-small', type: 'button', onclick: saveCfg }, 'Сохранить')));
    if (user) {
      const pending = h('span', {}, '…');
      sync.pendingCount().then((n) => { pending.textContent = n ? `Ждут отправки: ${n}` : 'Всё отправлено'; });
      box.append(
        h('div', { class: 'acct' }, icon('cloud'), h('div', {}, h('b', {}, user.email), h('div', { class: 'muted small' }, st.last ? `Последняя синхронизация: ${new Date(st.last).toLocaleString('ru-RU')}` : 'Ещё не синхронизировали', ' · ', pending))),
        st.state === 'error' && h('div', { class: 'small sync-msg err' }, st.error),
        h('div', { class: 'row-btns' },
          h('button', { class: 'btn btn-primary', type: 'button', onclick: async () => { const r = await sync.syncNow(); if (r.ok) toast('Синхронизировано'); else toast(r.error?.message || 'Ошибка', 'err'); } }, 'Синхронизировать сейчас'),
          h('button', { class: 'btn', type: 'button', onclick: () => { sync.signOut(); draw(); renderSyncBadge(); } }, 'Выйти')));
    } else {
      const run = async (fn, okMsg) => {
        if (!email.value.trim() || !pass.value) { fail(new Error('Введите email и пароль')); return; }
        try {
          if (own?.url !== urlIn.value.trim() || own?.key !== keyIn.value.trim()) { if (urlIn.value.trim() && keyIn.value.trim()) ls.set('prisma.cfg', { url: urlIn.value.trim(), key: keyIn.value.trim() }); }
          const r = await fn(email.value, pass.value);
          if (r === 'confirm_email') { msg.textContent = 'Аккаунт создан. Подтвердите email по письму от Supabase, затем нажмите «Войти». (Чтобы не подтверждать почту, отключите Confirm email в Supabase — см. README.)'; msg.className = 'small sync-msg'; return; }
          toast(okMsg);
          draw(); renderSyncBadge();
          sync.syncNow();
        } catch (e) { fail(e); }
      };
      box.append(
        h('form', { class: 'form', onsubmit: (e) => { e.preventDefault(); run(sync.signIn, 'Вход выполнен'); } },
          email, pass, msg,
          h('div', { class: 'row-btns' },
            h('button', { class: 'btn btn-primary', type: 'submit' }, 'Войти'),
            h('button', { class: 'btn', type: 'button', onclick: () => run(sync.signUp, 'Аккаунт создан') }, 'Создать аккаунт'))));
    }
  };
  refreshSyncPanel = draw;
  draw();
  return box;
}

/* ═════════════ каркас, навигация, запуск ═════════════ */

const VIEWS = { study: viewStudy, words: viewWords, add: viewAdd, stats: viewStats, settings: viewSettings };
const NAV = [['study', 'Учить', 'book'], ['words', 'Слова', 'list'], ['add', 'Добавить', 'plus'], ['stats', 'Статистика', 'chart'], ['settings', 'Ещё', 'sliders']];

function renderNav() {
  const dueCount = (() => {
    const c = pickNext([...state.cards.values()], { settings: state.settings, today: state.today, extraNew: state.extraNew, buried: state.buried }).counts;
    return c.new + c.learn + c.review;
  })();
  $('#nav').replaceChildren(...NAV.map(([id, label, ic]) =>
    h('button', { type: 'button', class: state.view === id ? 'on' : '', 'aria-current': state.view === id ? 'page' : null, onclick: () => go(id) },
      icon(ic), h('span', {}, label), id === 'study' && dueCount > 0 && h('i', { class: 'badge-n' }, dueCount > 99 ? '99+' : dueCount))));
}

function render() {
  const node = VIEWS[state.view]();
  $('#view').replaceChildren(node);
  renderNav();
}

function go(view) {
  if (state.view === view && view !== 'study') return;
  state.view = view;
  if (view === 'study') advance();
  render();
  window.scrollTo(0, 0);
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  if (state.view !== 'study' || !state.study.card) return;
  const s = state.study;
  if (e.key === ' ' || e.key === 'Enter') {
    if (tag === 'BUTTON' && e.key === 'Enter') return;
    e.preventDefault();
    if (!s.revealed) reveal(); else rate(Rating.Good);
  } else if (['1', '2', '3', '4'].includes(e.key)) rate(Number(e.key));
  else if (e.key === 'z' || e.key === 'я') undoLast();
  else if (e.key === 'e' || e.key === 'у') editCard(s.card);
  else if (e.key === 's' || e.key === 'ы') speakCard(s.card);
});

document.addEventListener('visibilitychange', async () => {
  if (document.hidden) return;
  const before = state.dayKey;
  await refreshToday();
  if (state.dayKey !== before && state.view === 'study') advance();
  if (['study', 'stats'].includes(state.view) && !document.querySelector('dialog[open]')) render();
  sync.schedule(400);
});
window.addEventListener('online', () => sync.schedule(500));
setInterval(() => { if (!document.hidden) sync.schedule(100); }, 120000);

async function boot() {
  try {
    await db.openDb();
  } catch (e) {
    $('#view').replaceChildren(h('div', { class: 'empty glass' }, h('h2', {}, 'Не удалось открыть хранилище'), h('p', { class: 'muted' }, 'Браузер не даёт сохранять данные (возможно, включён приватный режим). Откройте приложение в обычном окне Safari или Chrome.')));
    return;
  }
  await loadAll();
  advance();
  render();
  renderSyncBadge();
  navigator.storage?.persist?.().catch(() => {});
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  if (sync.isSignedIn()) sync.schedule(800);
  window.__prisma = { state, sync, db }; // для отладки в консоли
}

boot();
