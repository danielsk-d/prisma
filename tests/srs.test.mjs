import test from 'node:test';
import assert from 'node:assert/strict';
import {
  State, Rating, MINUTE, DAY, DEFAULT_SETTINGS,
  parseSteps, stepsToText, normalizeSettings, dayStart, addDays,
  createCard, createCardPair, foreignText, resetCard,
  answerCard, reviewIntervals, previewAnswers, describeDue, formatDays, formatMinutes,
  pickNext, todayCounts,
} from '../js/srs.js';

process.env.TZ = 'Europe/Moscow';

const T = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();
const NOW = T(2026, 12, 6, 12, 0);

const reviewCard = (over = {}) => ({
  ...createCard({ front: 'Haus', back: 'дом', now: NOW }),
  state: State.Review, interval: 10, ease: 2.5, due: dayStart(NOW), reps: 5, ...over,
});

test('parseSteps понимает минуты, часы, дни и секунды', () => {
  assert.deepEqual(parseSteps('1 10'), [1, 10]);
  assert.deepEqual(parseSteps('1м 10м 1ч'), [1, 10, 60]);
  assert.deepEqual(parseSteps('5, 15'), [5, 15]);
  assert.deepEqual(parseSteps('30с'), [0.5]);
  assert.deepEqual(parseSteps('1д'), [1440]);
  assert.deepEqual(parseSteps('1,5м abc 0'), [1.5]);
  assert.deepEqual(parseSteps(''), []);
});

test('stepsToText и parseSteps — обратимы', () => {
  for (const steps of [[1, 10], [1, 5, 15], [0.5, 60, 1440], [1.5]]) {
    assert.deepEqual(parseSteps(stepsToText(steps)), steps);
  }
});

test('normalizeSettings: подставляет значения по умолчанию и ограничивает', () => {
  const s = normalizeSettings({ learningSteps: '2 20', relearnSteps: '', startingEase: 99, newPerDay: -5, newOrder: 'xx' });
  assert.deepEqual(s.learningSteps, [2, 20]);
  assert.deepEqual(s.relearnSteps, []);
  assert.equal(s.startingEase, 5);
  assert.equal(s.newPerDay, 0);
  assert.equal(s.newOrder, 'added');
  assert.deepEqual(normalizeSettings(null).learningSteps, DEFAULT_SETTINGS.learningSteps);
  assert.deepEqual(normalizeSettings({ learningSteps: [] }).learningSteps, [1, 10], 'шаги изучения не бывают пустыми');
});

test('dayStart: новый день начинается в 04:00', () => {
  assert.equal(dayStart(T(2026, 12, 6, 2, 0)), T(2026, 12, 5, 4, 0));
  assert.equal(dayStart(T(2026, 12, 6, 5, 0)), T(2026, 12, 6, 4, 0));
  assert.equal(dayStart(T(2026, 12, 6, 4, 0)), T(2026, 12, 6, 4, 0));
  assert.equal(addDays(T(2026, 12, 31, 4, 0), 1), T(2027, 1, 1, 4, 0));
});

test('новая карточка: Хорошо → шаг 10 мин → затем в повторение на 1 день', () => {
  const c0 = createCard({ front: 'Haus', back: 'дом', now: NOW });
  const { card: c1 } = answerCard(c0, Rating.Good, DEFAULT_SETTINGS, NOW);
  assert.equal(c1.state, State.Learning);
  assert.equal(c1.step, 1);
  assert.equal(c1.due, NOW + 10 * MINUTE);

  const t2 = NOW + 10 * MINUTE;
  const { card: c2 } = answerCard(c1, Rating.Good, DEFAULT_SETTINGS, t2);
  assert.equal(c2.state, State.Review);
  assert.equal(c2.interval, 1);
  assert.equal(c2.due, T(2026, 12, 7, 4, 0));
  assert.equal(c2.reps, 2);
});

test('новая карточка: Снова → 1 мин, Трудно → 5,5 мин, Легко → сразу 4 дня', () => {
  const c0 = createCard({ front: 'Haus', back: 'дом', now: NOW });
  assert.equal(answerCard(c0, Rating.Again, DEFAULT_SETTINGS, NOW).card.due, NOW + MINUTE);
  assert.equal(answerCard(c0, Rating.Hard, DEFAULT_SETTINGS, NOW).card.due, NOW + 5.5 * MINUTE);
  const easy = answerCard(c0, Rating.Easy, DEFAULT_SETTINGS, NOW).card;
  assert.equal(easy.state, State.Review);
  assert.equal(easy.interval, 4);
  assert.equal(easy.due, T(2026, 12, 10, 4, 0));
});

test('«Снова» в изучении возвращает на первый шаг', () => {
  const c0 = createCard({ front: 'a', back: 'b', now: NOW });
  const c1 = answerCard(c0, Rating.Good, DEFAULT_SETTINGS, NOW).card;
  const c2 = answerCard(c1, Rating.Again, DEFAULT_SETTINGS, NOW + 1000).card;
  assert.equal(c2.state, State.Learning);
  assert.equal(c2.step, 0);
  assert.equal(c2.due, NOW + 1000 + MINUTE);
});

test('свои шаги изучения: 1, 5, 15 минут', () => {
  const s = { learningSteps: [1, 5, 15] };
  let c = createCard({ front: 'a', back: 'b', now: NOW });
  c = answerCard(c, Rating.Good, s, NOW).card;
  assert.equal(c.due, NOW + 5 * MINUTE);
  c = answerCard(c, Rating.Good, s, NOW + 5 * MINUTE).card;
  assert.equal(c.due, NOW + 5 * MINUTE + 15 * MINUTE);
  c = answerCard(c, Rating.Good, s, NOW + 20 * MINUTE).card;
  assert.equal(c.state, State.Review);
});

test('повторение вовремя: Трудно ×1,2 · Хорошо ×ease · Легко ×ease×1,3; ease меняется', () => {
  const c = reviewCard();
  const hard = answerCard(c, Rating.Hard, DEFAULT_SETTINGS, NOW).card;
  const good = answerCard(c, Rating.Good, DEFAULT_SETTINGS, NOW).card;
  const easy = answerCard(c, Rating.Easy, DEFAULT_SETTINGS, NOW).card;
  assert.equal(hard.interval, 12);
  assert.equal(hard.ease, 2.35);
  assert.equal(good.interval, 25);
  assert.equal(good.ease, 2.5);
  assert.equal(good.due, T(2026, 12, 31, 4, 0));
  assert.equal(easy.interval, 33);
  assert.equal(easy.ease, 2.65);
  assert.equal(good.state, State.Review);
});

test('просроченная карточка получает бонус к интервалу', () => {
  const c = reviewCard({ due: T(2026, 12, 2, 4, 0) }); // опоздали на 4 дня
  const iv = reviewIntervals(c, normalizeSettings(), NOW);
  assert.deepEqual(iv, { hard: 13, good: 30, easy: 46 });
});

test('интервалы всегда растут: Трудно < Хорошо < Легко', () => {
  const c = reviewCard({ interval: 1, ease: 1.3 });
  const iv = reviewIntervals(c, normalizeSettings(), NOW);
  assert.deepEqual(iv, { hard: 2, good: 3, easy: 4 });
});

test('максимальный интервал ограничивает рост', () => {
  const c = reviewCard({ interval: 20 });
  const good = answerCard(c, Rating.Good, { maxInterval: 30 }, NOW).card;
  assert.equal(good.interval, 30);
});

test('забыли на повторении: ease −0,2, lapses +1, повторное изучение, затем возврат', () => {
  const c = reviewCard();
  const lapsed = answerCard(c, Rating.Again, DEFAULT_SETTINGS, NOW).card;
  assert.equal(lapsed.state, State.Relearning);
  assert.equal(lapsed.lapses, 1);
  assert.equal(lapsed.ease, 2.3);
  assert.equal(lapsed.interval, 1);
  assert.equal(lapsed.due, NOW + 10 * MINUTE);

  const back = answerCard(lapsed, Rating.Good, DEFAULT_SETTINGS, NOW + 10 * MINUTE).card;
  assert.equal(back.state, State.Review);
  assert.equal(back.interval, 1);
  assert.equal(back.due, T(2026, 12, 7, 4, 0));
});

test('после «Снова» можно сохранить часть интервала и ease не падает ниже 1,3', () => {
  const lapsed = answerCard(reviewCard(), Rating.Again, { lapseNewInterval: 0.5 }, NOW).card;
  assert.equal(lapsed.interval, 5);
  const low = answerCard(reviewCard({ ease: 1.3 }), Rating.Again, DEFAULT_SETTINGS, NOW).card;
  assert.equal(low.ease, 1.3);
});

test('без шагов повторного изучения «Снова» сразу переносит на дни', () => {
  const lapsed = answerCard(reviewCard(), Rating.Again, { relearnSteps: '' }, NOW).card;
  assert.equal(lapsed.state, State.Review);
  assert.equal(lapsed.due, T(2026, 12, 7, 4, 0));
});

test('десять «Снова» подряд: ease упирается в 1,3, карточка не ломается', () => {
  let c = reviewCard();
  let t = NOW;
  for (let i = 0; i < 10; i++) {
    c = answerCard(c, Rating.Again, DEFAULT_SETTINGS, t).card;
    t += MINUTE;
  }
  assert.equal(c.ease, 2.3, 'ease снижается только за провал на повторении, а не на шагах');
  assert.equal(c.state, State.Relearning);
  assert.equal(c.lapses, 1, 'повторное «Снова» в повторном изучении не считается новым провалом');
  assert.ok(Number.isFinite(c.due));
});

test('answerCard не меняет исходную карточку и пишет журнал', () => {
  const c = reviewCard();
  const snapshot = structuredClone(c);
  const { card, log } = answerCard(c, Rating.Good, DEFAULT_SETTINGS, NOW, { ms: 4321 });
  assert.deepEqual(c, snapshot);
  assert.notEqual(card, c);
  assert.equal(log.card_id, c.id);
  assert.equal(log.rating, Rating.Good);
  assert.equal(log.state_before, State.Review);
  assert.equal(log.interval_before, 10);
  assert.equal(log.ms, 4321);
  assert.equal(card.updated_at, NOW);
});

test('подписи на кнопках', () => {
  const fresh = createCard({ front: 'a', back: 'b', now: NOW });
  assert.deepEqual(previewAnswers(fresh, DEFAULT_SETTINGS, NOW).map((p) => p.label), ['1м', '5,5м', '10м', '4д']);

  const step1 = answerCard(fresh, Rating.Good, DEFAULT_SETTINGS, NOW).card;
  assert.deepEqual(previewAnswers(step1, DEFAULT_SETTINGS, NOW).map((p) => p.label), ['1м', '10м', '1д', '4д']);

  assert.deepEqual(previewAnswers(reviewCard(), DEFAULT_SETTINGS, NOW).map((p) => p.label), ['10м', '12д', '25д', '1,1мес']);

  assert.equal(formatMinutes(0.4), '<1м');
  assert.equal(formatMinutes(90), '1,5ч');
  assert.equal(formatDays(45), '1,5мес');
  assert.equal(formatDays(400), '1,1г');
  assert.equal(describeDue({ state: State.Review, interval: 7 }, NOW), '7д');
});

test('пара карточек: прямая и обратная связаны', () => {
  const [fwd, rev] = createCardPair({ front: 'das Haus', back: 'дом', lang: 'de', now: NOW, seq: 10 });
  assert.equal(fwd.dir, 'fwd');
  assert.equal(rev.dir, 'rev');
  assert.equal(rev.front, 'дом');
  assert.equal(rev.back, 'das Haus');
  assert.equal(rev.pair, fwd.id);
  assert.equal(fwd.pair, fwd.id);
  assert.notEqual(fwd.id, rev.id);
  assert.ok(fwd.created_at < rev.created_at);
  assert.equal(foreignText(fwd), 'das Haus');
  assert.equal(foreignText(rev), 'das Haus');
});

test('resetCard возвращает карточку в «новые»', () => {
  const r = resetCard(reviewCard({ lapses: 3 }), NOW + 5);
  assert.equal(r.state, State.New);
  assert.equal(r.interval, 0);
  assert.equal(r.lapses, 0);
  assert.equal(r.updated_at, NOW + 5);
});

/* ───────── очередь ───────── */

const mk = (id, over = {}) => ({ ...createCard({ front: id, back: id, id, now: NOW }), ...over });

test('очередь: сначала изучаемые, потом повторения, потом новые', () => {
  const cards = [
    mk('new2', { created_at: 2 }),
    mk('new1', { created_at: 1 }),
    mk('rev', { state: State.Review, interval: 3, due: dayStart(NOW) - DAY }),
    mk('learn', { state: State.Learning, step: 1, due: NOW - 1000 }),
  ];
  const opts = { settings: DEFAULT_SETTINGS, now: NOW };
  let r = pickNext(cards, opts);
  assert.equal(r.card.id, 'learn');
  assert.equal(r.kind, 'learn');
  assert.deepEqual(r.counts, { new: 2, learn: 1, review: 1 });
  r = pickNext(cards.filter((c) => c.id !== 'learn'), opts);
  assert.equal(r.card.id, 'rev');
  assert.equal(r.kind, 'review');
  r = pickNext(cards.filter((c) => c.id.startsWith('new')), opts);
  assert.equal(r.card.id, 'new1');
  assert.equal(r.kind, 'new');
});

test('очередь: дневной лимит новых и кнопка «ещё новые»', () => {
  const cards = [mk('a', { created_at: 1 }), mk('b', { created_at: 2 }), mk('c', { created_at: 3 })];
  const base = { settings: { newPerDay: 2 }, now: NOW };
  assert.equal(pickNext(cards, { ...base, today: { newDone: 0, reviewsDone: 0 } }).counts.new, 2);
  const done = pickNext(cards, { ...base, today: { newDone: 2, reviewsDone: 0 } });
  assert.equal(done.card, null);
  assert.equal(done.newLeft, 3);
  const extra = pickNext(cards, { ...base, today: { newDone: 2, reviewsDone: 0 }, extraNew: 1 });
  assert.equal(extra.card.id, 'a');
});

test('очередь: лимит повторений', () => {
  const cards = [mk('r1', { state: State.Review, interval: 2, due: dayStart(NOW) }), mk('r2', { state: State.Review, interval: 2, due: dayStart(NOW) })];
  const r = pickNext(cards, { settings: { reviewsPerDay: 1 }, now: NOW, today: { newDone: 0, reviewsDone: 1 } });
  assert.equal(r.card, null);
  assert.equal(r.reviewLeft, 2);
});

test('очередь: карточка, которая ещё не наступила, не показывается', () => {
  const cards = [mk('future', { state: State.Review, interval: 5, due: addDays(dayStart(NOW), 2) })];
  assert.equal(pickNext(cards, { settings: DEFAULT_SETTINGS, now: NOW }).card, null);
});

test('очередь: изучаемая «с опережением» (до 20 мин) показывается, если больше нечего', () => {
  const soon = mk('soon', { state: State.Learning, step: 0, due: NOW + 10 * MINUTE });
  const r = pickNext([soon], { settings: DEFAULT_SETTINGS, now: NOW });
  assert.equal(r.card.id, 'soon');

  const later = mk('later', { state: State.Learning, step: 0, due: NOW + 30 * MINUTE });
  const w = pickNext([later], { settings: DEFAULT_SETTINGS, now: NOW });
  assert.equal(w.card, null);
  assert.equal(w.nextLearnAt, NOW + 30 * MINUTE);

  const tomorrow = mk('tomorrow', { state: State.Learning, step: 0, due: NOW + 2 * DAY });
  const t = pickNext([tomorrow], { settings: DEFAULT_SETTINGS, now: NOW });
  assert.equal(t.card, null);
  assert.equal(t.nextLearnAt, null);
});

test('очередь: «закопанная» парная карточка и фильтры колоды/языка', () => {
  const a = mk('a', { pair: 'p', deck: 'A1', lang: 'de', state: State.Review, interval: 2, due: dayStart(NOW) });
  const b = mk('b', { pair: 'q', deck: 'B1', lang: 'en', state: State.Review, interval: 2, due: dayStart(NOW) });
  const buried = new Set(['p']);
  assert.equal(pickNext([a, b], { settings: DEFAULT_SETTINGS, now: NOW, buried }).card.id, 'b');
  assert.equal(pickNext([a, b], { settings: DEFAULT_SETTINGS, now: NOW, deck: 'A1' }).card.id, 'a');
  assert.equal(pickNext([a, b], { settings: DEFAULT_SETTINGS, now: NOW, lang: 'en' }).card.id, 'b');
  assert.equal(pickNext([a, b], { settings: DEFAULT_SETTINGS, now: NOW, deck: 'A1', buried }).card, null);
});

test('очередь: удалённые карточки пропускаются; случайный порядок стабилен в течение дня', () => {
  const del = mk('del', { deleted: true });
  assert.equal(pickNext([del], { settings: DEFAULT_SETTINGS, now: NOW }).card, null);
  const many = Array.from({ length: 30 }, (_, i) => mk(`n${i}`, { created_at: i }));
  const s = { newOrder: 'random', newPerDay: 100 };
  const first = pickNext(many, { settings: s, now: NOW }).card.id;
  assert.equal(pickNext(many, { settings: s, now: NOW + 5 * MINUTE }).card.id, first);
});

test('todayCounts считает новые и повторения за сегодня, без удалённых', () => {
  const ds = dayStart(NOW);
  const logs = [
    { ts: ds + 1000, state_before: State.New },
    { ts: ds + 2000, state_before: State.New },
    { ts: ds + 3000, state_before: State.Review },
    { ts: ds + 4000, state_before: State.Review },
    { ts: ds + 5000, state_before: State.Review },
    { ts: ds + 6000, state_before: State.Learning },
    { ts: ds + 7000, state_before: State.Review, deleted: true },
    { ts: ds - 1000, state_before: State.Review },
  ];
  assert.deepEqual(todayCounts(logs, NOW), { newDone: 2, reviewsDone: 3 });
});
