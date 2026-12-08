import test from 'node:test';
import assert from 'node:assert/strict';
import { State, DAY, dayStart, addDays } from '../js/srs.js';
import { stateBuckets, forecast, activity, accuracy, streak } from '../js/stats.js';

process.env.TZ = 'Europe/Moscow';

const NOW = new Date(2026, 11, 6, 12, 0).getTime();
const DS = dayStart(NOW);
const card = (over) => ({ state: State.Review, interval: 5, due: DS, deleted: false, ...over });

test('stateBuckets: новые, изучаются, молодые, зрелые; удалённые не считаются', () => {
  const b = stateBuckets([
    card({ state: State.New }),
    card({ state: State.Learning }),
    card({ state: State.Relearning }),
    card({ interval: 20 }),
    card({ interval: 21 }),
    card({ interval: 100 }),
    card({ deleted: true }),
  ]);
  assert.deepEqual(b, { new: 1, learning: 2, young: 1, mature: 2, total: 6 });
});

test('forecast: просроченные и изучаемые — в день 0, остальные по дням, новые не считаются', () => {
  const f = forecast([
    card({ due: addDays(DS, -3) }),
    card({ due: DS }),
    card({ due: addDays(DS, 2) }),
    card({ due: addDays(DS, 2) }),
    card({ due: addDays(DS, 20) }),
    card({ state: State.Learning, due: NOW + 60_000 }),
    card({ state: State.New, due: 0 }),
    card({ deleted: true, due: DS }),
  ], NOW, 14);
  assert.equal(f.length, 14);
  assert.equal(f[0].count, 3);
  assert.equal(f[2].count, 2);
  assert.equal(f.reduce((x, d) => x + d.count, 0), 5);
});

const log = (daysAgo, rating, extra = {}) => ({ ts: addDays(NOW, -daysAgo), rating, ...extra });

test('activity, accuracy и streak', () => {
  const logs = [log(0, 1), log(0, 3), log(0, 4), log(1, 3), log(3, 2), log(0, 3, { deleted: true }), log(40, 3)];
  const a = activity(logs, NOW, 7);
  assert.equal(a.length, 7);
  assert.equal(a[6].count, 3);
  assert.equal(a[6].correct, 2);
  assert.equal(a[5].count, 1);
  assert.equal(a[3].count, 1);
  assert.equal(a.reduce((x, d) => x + d.count, 0), 5);
  assert.equal(accuracy(logs, NOW, 7), 4 / 5);
  assert.equal(accuracy([], NOW, 7), null);
  assert.equal(streak(logs, NOW), 2);
});

test('streak: если сегодня ещё не занимались, серия считается со вчерашнего дня', () => {
  assert.equal(streak([log(1, 3), log(2, 3), log(3, 3)], NOW), 3);
  assert.equal(streak([log(2, 3)], NOW), 0);
  assert.equal(streak([], NOW), 0);
  assert.equal(DAY, 86_400_000);
});
