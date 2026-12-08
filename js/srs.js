/* Призма — планировщик интервальных повторений (логика в духе Anki v2 / SM-2).
 *
 * Только чистые функции: без DOM и без хранилища, поэтому всё тестируется в Node.
 * Времена — миллисекунды Unix. Интервалы повторения — целые дни, шаги изучения — минуты.
 *
 * Состояния карточки:
 *   0 New        — ещё не показывалась
 *   1 Learning   — идёт по шагам изучения (минуты: 1, 10 …)
 *   2 Review     — повторение через дни
 *   3 Relearning — забыта на повторении, снова идёт по шагам (минуты)
 */

export const State = Object.freeze({ New: 0, Learning: 1, Review: 2, Relearning: 3 });
export const Rating = Object.freeze({ Again: 1, Hard: 2, Good: 3, Easy: 4 });

export const MINUTE = 60_000;
export const DAY = 86_400_000;
export const MIN_EASE = 1.3;

export const DEFAULT_SETTINGS = Object.freeze({
  learningSteps: [1, 10], // минуты
  relearnSteps: [10], // минуты (пусто = сразу в повторение)
  graduatingInterval: 1, // дни, после «Хорошо» на последнем шаге
  easyInterval: 4, // дни, после «Легко» на новой карточке
  startingEase: 2.5,
  easyBonus: 1.3,
  hardInterval: 1.2,
  intervalModifier: 1,
  lapseNewInterval: 0, // доля старого интервала после «Снова» (0 = минимум)
  minInterval: 1,
  maxInterval: 36500,
  newPerDay: 20,
  reviewsPerDay: 200,
  newOrder: 'added', // 'added' | 'random'
  learnAheadMinutes: 20,
  rolloverHour: 4, // «новый день» начинается в 04:00
  autoSpeak: false,
  enAccent: 'en-US',
});

/* ───────────── настройки ───────────── */

const STEP_UNITS = { сек: 1 / 60, sec: 1 / 60, с: 1 / 60, s: 1 / 60, мин: 1, min: 1, м: 1, m: 1, ч: 60, h: 60, д: 1440, d: 1440 };

/** "1 10", "1м 10м 1ч", "30с", "1д" → массив минут. Некорректные куски пропускаются. */
export function parseSteps(text) {
  const out = [];
  // Запятая — разделитель только перед пробелом ("5, 15"); в "1,5м" это десятичная запятая.
  for (const tok of String(text ?? '').split(/;|,\s+|\s+/)) {
    if (!tok) continue;
    const m = tok.toLowerCase().match(/^(\d+(?:[.,]\d+)?)(сек|sec|мин|min|с|s|м|m|ч|h|д|d)?$/);
    if (!m) continue;
    const minutes = parseFloat(m[1].replace(',', '.')) * (m[2] ? STEP_UNITS[m[2]] : 1);
    if (minutes > 0) out.push(minutes);
  }
  return out;
}

const fmt = (n) => String(Math.round(n * 10) / 10).replace('.', ',');

/** Шаги → текст, который parseSteps разберёт обратно: [1,10,60] → "1м 10м 1ч". */
export function stepsToText(steps) {
  return (steps || [])
    .map((m) => {
      if (m < 1) return `${Math.round(m * 60)}с`;
      if (m >= 1440 && m % 1440 === 0) return `${m / 1440}д`;
      if (m >= 60 && m % 60 === 0) return `${m / 60}ч`;
      return `${fmt(m)}м`;
    })
    .join(' ');
}

function cleanSteps(v, fallback, allowEmpty) {
  const arr = typeof v === 'string' ? parseSteps(v) : Array.isArray(v) ? v.map(Number) : null;
  if (!arr) return [...fallback];
  const steps = arr.filter((n) => Number.isFinite(n) && n > 0).slice(0, 10);
  if (!steps.length) return allowEmpty ? [] : [...fallback];
  return steps;
}

const clamp = (v, lo, hi, d) => {
  if (v === undefined || v === null || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};

export function normalizeSettings(input) {
  const d = DEFAULT_SETTINGS;
  const s = input || {};
  return {
    learningSteps: cleanSteps(s.learningSteps, d.learningSteps, false),
    relearnSteps: cleanSteps(s.relearnSteps, d.relearnSteps, true),
    graduatingInterval: Math.round(clamp(s.graduatingInterval, 1, 365, d.graduatingInterval)),
    easyInterval: Math.round(clamp(s.easyInterval, 1, 365, d.easyInterval)),
    startingEase: clamp(s.startingEase, 1.3, 5, d.startingEase),
    easyBonus: clamp(s.easyBonus, 1, 3, d.easyBonus),
    hardInterval: clamp(s.hardInterval, 1, 2, d.hardInterval),
    intervalModifier: clamp(s.intervalModifier, 0.3, 3, d.intervalModifier),
    lapseNewInterval: clamp(s.lapseNewInterval, 0, 1, d.lapseNewInterval),
    minInterval: Math.round(clamp(s.minInterval, 1, 365, d.minInterval)),
    maxInterval: Math.round(clamp(s.maxInterval, 1, 36500, d.maxInterval)),
    newPerDay: Math.round(clamp(s.newPerDay, 0, 9999, d.newPerDay)),
    reviewsPerDay: Math.round(clamp(s.reviewsPerDay, 0, 9999, d.reviewsPerDay)),
    newOrder: s.newOrder === 'random' ? 'random' : 'added',
    learnAheadMinutes: clamp(s.learnAheadMinutes, 0, 600, d.learnAheadMinutes),
    rolloverHour: Math.round(clamp(s.rolloverHour, 0, 12, d.rolloverHour)),
    autoSpeak: s.autoSpeak === undefined ? d.autoSpeak : !!s.autoSpeak,
    enAccent: s.enAccent === 'en-GB' ? 'en-GB' : 'en-US',
  };
}

/* ───────────── время ───────────── */

/** Начало «дня обучения»: ближайшая прошедшая отметка rolloverHour (по местному времени). */
export function dayStart(now, rolloverHour = 4) {
  const d = new Date(now);
  if (d.getHours() < rolloverHour) d.setDate(d.getDate() - 1);
  d.setHours(rolloverHour, 0, 0, 0);
  return d.getTime();
}

export function addDays(ts, n) {
  const d = new Date(ts);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

const dueFromDays = (now, days, rolloverHour) => addDays(dayStart(now, rolloverHour), days);
const daysLate = (card, now, rolloverHour) => Math.max(0, Math.round((dayStart(now, rolloverHour) - card.due) / DAY));

/* ───────────── карточки ───────────── */

export function uuid() {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  if (c?.getRandomValues) c.getRandomValues(b);
  else for (let i = 0; i < 16; i++) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const x = [...b].map((v) => v.toString(16).padStart(2, '0')).join('');
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
}

/**
 * Новая карточка. front — что показываем первым, back — ответ.
 * dir: 'fwd' (слово → перевод) или 'rev' (перевод → слово).
 * pair связывает прямую и обратную карточки одного слова.
 */
export function createCard({ front, back, lang = 'de', example = '', deck = 'Основная', dir = 'fwd', pair, id, now = Date.now(), seq = 0 }) {
  const cid = id || uuid();
  return {
    id: cid,
    pair: pair || cid,
    lang,
    front,
    back,
    example,
    deck,
    dir,
    state: State.New,
    due: now + seq,
    interval: 0,
    ease: DEFAULT_SETTINGS.startingEase,
    step: 0,
    reps: 0,
    lapses: 0,
    created_at: now + seq,
    updated_at: now,
    deleted: false,
  };
}

/** Пара карточек: слово → перевод и перевод → слово. */
export function createCardPair(opts) {
  const fwd = createCard({ ...opts, dir: 'fwd' });
  const rev = createCard({ ...opts, front: opts.back, back: opts.front, dir: 'rev', pair: fwd.id, id: undefined, seq: (opts.seq || 0) + 1 });
  return [fwd, rev];
}

/** Иностранное слово карточки (то, что произносим). */
export const foreignText = (card) => (card.dir === 'rev' ? card.back : card.front);

/** Сброс прогресса (карточка снова «новая»). */
export function resetCard(card, now = Date.now()) {
  return { ...card, state: State.New, due: card.created_at, interval: 0, ease: DEFAULT_SETTINGS.startingEase, step: 0, reps: 0, lapses: 0, updated_at: now };
}

/* ───────────── ответ на карточку ───────────── */

/** Реакция на оценку на шагах изучения. steps не пустой. */
function stepOutcome(rating, idx, steps) {
  if (rating === Rating.Again) return { step: 0, delay: steps[0] };
  if (rating === Rating.Easy) return { graduate: true, easy: true };
  if (rating === Rating.Hard) {
    if (idx === 0 && steps.length >= 2) return { step: 0, delay: (steps[0] + steps[1]) / 2 };
    if (steps.length === 1) return { step: 0, delay: steps[0] * 1.5 };
    return { step: idx, delay: steps[idx] };
  }
  if (idx + 1 >= steps.length) return { graduate: true, easy: false };
  return { step: idx + 1, delay: steps[idx + 1] };
}

const constrain = (ivl, s, prev) => Math.min(s.maxInterval, Math.max(Math.round(ivl * s.intervalModifier), prev + 1, s.minInterval));

/** Интервалы (дни) для «Трудно / Хорошо / Легко» на повторении — как в Anki, с учётом просрочки. */
export function reviewIntervals(card, s, now) {
  const late = daysLate(card, now, s.rolloverHour);
  const ivl = card.interval;
  const hard = constrain((ivl + Math.floor(late / 4)) * s.hardInterval, s, ivl);
  const good = constrain((ivl + Math.floor(late / 2)) * card.ease, s, hard);
  const easy = constrain((ivl + late) * card.ease * s.easyBonus, s, good);
  return { hard, good, easy };
}

const round2 = (x) => Math.round(x * 100) / 100;

/**
 * Применяет оценку. Возвращает { card, log } — новая карточка и запись в журнал.
 * Исходная карточка не изменяется.
 */
export function answerCard(card, rating, settings, now = Date.now(), { ms = 0 } = {}) {
  const s = normalizeSettings(settings);
  const rh = s.rolloverHour;
  const c = { ...card, reps: (card.reps || 0) + 1 };

  const graduateFromLearning = (easy) => {
    c.state = State.Review;
    c.step = 0;
    c.interval = easy ? s.easyInterval : s.graduatingInterval;
    c.due = dueFromDays(now, c.interval, rh);
  };

  if (card.state === State.New || card.state === State.Learning) {
    if (card.state === State.New) c.ease = s.startingEase;
    const steps = s.learningSteps;
    const idx = card.state === State.New ? 0 : Math.min(card.step || 0, steps.length - 1);
    const r = stepOutcome(rating, idx, steps);
    if (r.graduate) graduateFromLearning(r.easy);
    else {
      c.state = State.Learning;
      c.step = r.step;
      c.due = now + r.delay * MINUTE;
    }
  } else if (card.state === State.Review) {
    if (rating === Rating.Again) {
      c.lapses = (card.lapses || 0) + 1;
      c.ease = round2(Math.max(MIN_EASE, card.ease - 0.2));
      c.interval = Math.max(s.minInterval, Math.round(card.interval * s.lapseNewInterval));
      if (s.relearnSteps.length) {
        c.state = State.Relearning;
        c.step = 0;
        c.due = now + s.relearnSteps[0] * MINUTE;
      } else {
        c.step = 0;
        c.due = dueFromDays(now, c.interval, rh);
      }
    } else {
      const iv = reviewIntervals(card, s, now);
      if (rating === Rating.Hard) {
        c.interval = iv.hard;
        c.ease = round2(Math.max(MIN_EASE, card.ease - 0.15));
      } else if (rating === Rating.Good) {
        c.interval = iv.good;
      } else {
        c.interval = iv.easy;
        c.ease = round2(card.ease + 0.15);
      }
      c.due = dueFromDays(now, c.interval, rh);
    }
  } else {
    // Relearning
    const steps = s.relearnSteps;
    const backToReview = (easy) => {
      c.state = State.Review;
      c.step = 0;
      if (easy) c.interval = Math.min(s.maxInterval, card.interval + 1);
      c.due = dueFromDays(now, c.interval, rh);
    };
    if (!steps.length) backToReview(rating === Rating.Easy);
    else {
      const idx = Math.min(card.step || 0, steps.length - 1);
      const r = stepOutcome(rating, idx, steps);
      if (r.graduate) backToReview(r.easy);
      else {
        c.step = r.step;
        c.due = now + r.delay * MINUTE;
      }
    }
  }

  c.updated_at = now;
  const log = {
    id: uuid(),
    card_id: card.id,
    ts: now,
    rating,
    state_before: card.state,
    interval_before: card.interval,
    ease_before: card.ease,
    ms: Math.max(0, Math.round(ms)),
    updated_at: now,
    deleted: false,
  };
  return { card: c, log };
}

/* ───────────── подписи на кнопках ───────────── */

export function formatDays(d) {
  if (d < 30) return `${fmt(d)}д`;
  if (d < 365) return `${fmt(d / 30.4375)}мес`;
  return `${fmt(d / 365.25)}г`;
}

export function formatMinutes(min) {
  if (min < 1) return '<1м';
  if (min < 60) return `${fmt(min)}м`;
  if (min < 1440) return `${fmt(min / 60)}ч`;
  return formatDays(min / 1440);
}

/** Подпись «через сколько снова» для уже посчитанной карточки. */
export function describeDue(card, now) {
  return card.state === State.Review ? formatDays(card.interval) : formatMinutes(Math.max(0, (card.due - now) / MINUTE));
}

/** Что будет после каждой из четырёх оценок: [{rating, label, card}] */
export function previewAnswers(card, settings, now = Date.now()) {
  return [Rating.Again, Rating.Hard, Rating.Good, Rating.Easy].map((rating) => {
    const { card: next } = answerCard(card, rating, settings, now);
    return { rating, label: describeDue(next, now), card: next };
  });
}

/* ───────────── очередь ───────────── */

function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function minBy(arr, cmp) {
  let best = null;
  for (const x of arr) if (best === null || cmp(x, best) < 0) best = x;
  return best;
}

/**
 * Выбирает следующую карточку.
 * opts: { settings, now, today:{newDone,reviewsDone}, extraNew, deck, lang, buried:Set }
 * Порядок: изучаемые, у которых время пришло → повторения → новые → изучаемые «с опережением».
 */
export function pickNext(cards, opts = {}) {
  const s = normalizeSettings(opts.settings);
  const now = opts.now ?? Date.now();
  const today = opts.today || { newDone: 0, reviewsDone: 0 };
  const buried = opts.buried || new Set();
  const ds = dayStart(now, s.rolloverHour);
  const dayEnd = addDays(ds, 1);
  const ahead = now + s.learnAheadMinutes * MINUTE;

  const learnNow = [];
  const learnAhead = [];
  const reviews = [];
  const news = [];
  let learnToday = 0;
  let nextLearnAt = null;

  for (const c of cards) {
    if (c.deleted) continue;
    if (opts.deck && c.deck !== opts.deck) continue;
    if (opts.lang && c.lang !== opts.lang) continue;
    if (c.state === State.Learning || c.state === State.Relearning) {
      if (c.due < dayEnd) {
        learnToday++;
        if (c.due <= now) learnNow.push(c);
        else if (c.due <= ahead) learnAhead.push(c);
        else if (nextLearnAt === null || c.due < nextLearnAt) nextLearnAt = c.due;
      }
    } else if (buried.has(c.pair || c.id)) {
      continue;
    } else if (c.state === State.Review) {
      if (c.due <= now) reviews.push(c);
    } else {
      news.push(c);
    }
  }

  const reviewSlots = Math.max(0, s.reviewsPerDay - today.reviewsDone);
  const newSlots = Math.max(0, s.newPerDay + (opts.extraNew || 0) - today.newDone);
  const counts = {
    new: Math.min(news.length, newSlots),
    learn: learnToday,
    review: Math.min(reviews.length, reviewSlots),
  };

  const byDue = (a, b) => a.due - b.due || a.created_at - b.created_at;
  const byNew = s.newOrder === 'random' ? (a, b) => hashStr(a.id + ds) - hashStr(b.id + ds) : (a, b) => a.created_at - b.created_at;

  let card = null;
  let kind = null;
  if (learnNow.length) {
    card = minBy(learnNow, byDue);
    kind = 'learn';
  } else if (counts.review > 0) {
    card = minBy(reviews, byDue);
    kind = 'review';
  } else if (counts.new > 0) {
    card = minBy(news, byNew);
    kind = 'new';
  } else if (learnAhead.length) {
    card = minBy(learnAhead, byDue);
    kind = 'learn';
  }

  return { card, kind, counts, nextLearnAt, newLeft: news.length - counts.new, reviewLeft: reviews.length - counts.review };
}

/** Сколько новых и повторений уже сделано сегодня — по журналу. */
export function todayCounts(logs, now, rolloverHour = 4) {
  const ds = dayStart(now, rolloverHour);
  let newDone = 0;
  let reviewsDone = 0;
  for (const l of logs) {
    if (l.deleted || l.ts < ds) continue;
    if (l.state_before === State.New) newDone++;
    else if (l.state_before === State.Review) reviewsDone++;
  }
  return { newDone, reviewsDone };
}
