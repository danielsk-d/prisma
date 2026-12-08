/* Призма — статистика: чистые функции над карточками и журналом ответов. */
import { State, DAY, dayStart, addDays } from './srs.js';

/** Новые / изучаются / молодые (<21 дня) / зрелые (≥21 дня). Удалённые не считаются. */
export function stateBuckets(cards) {
  const b = { new: 0, learning: 0, young: 0, mature: 0, total: 0 };
  for (const c of cards) {
    if (c.deleted) continue;
    b.total++;
    if (c.state === State.New) b.new++;
    else if (c.state === State.Review) (c.interval >= 21 ? b.mature++ : b.young++);
    else b.learning++;
  }
  return b;
}

/** Сколько карточек придётся повторить в ближайшие дни. День 0 включает просроченные и изучаемые. */
export function forecast(cards, now, days = 14, rolloverHour = 4) {
  const ds = dayStart(now, rolloverHour);
  const out = Array.from({ length: days }, (_, i) => ({ day: addDays(ds, i), count: 0 }));
  for (const c of cards) {
    if (c.deleted || c.state === State.New) continue;
    let off;
    if (c.state === State.Review) off = Math.round((c.due - ds) / DAY);
    else off = c.due < addDays(ds, 1) ? 0 : Math.round((c.due - ds) / DAY);
    if (off < 0) off = 0;
    if (off < days) out[off].count++;
  }
  return out;
}

/** Активность за последние N дней (включая сегодня): [{day, count, correct}] от старых к новым. */
export function activity(logs, now, days = 14, rolloverHour = 4) {
  const ds = dayStart(now, rolloverHour);
  const out = Array.from({ length: days }, (_, i) => ({ day: addDays(ds, i - (days - 1)), count: 0, correct: 0 }));
  for (const l of logs) {
    if (l.deleted) continue;
    const ago = Math.round((ds - dayStart(l.ts, rolloverHour)) / DAY);
    if (ago < 0 || ago >= days) continue;
    const slot = out[days - 1 - ago];
    slot.count++;
    if (l.rating > 1) slot.correct++;
  }
  return out;
}

/** Доля ответов не «Снова» за последние N дней, 0..1 (null, если ответов нет). */
export function accuracy(logs, now, days = 7, rolloverHour = 4) {
  const a = activity(logs, now, days, rolloverHour);
  const total = a.reduce((x, d) => x + d.count, 0);
  if (!total) return null;
  return a.reduce((x, d) => x + d.correct, 0) / total;
}

/** Серия дней подряд с повторениями. Если сегодня ещё нет — считаем от вчера. */
export function streak(logs, now, rolloverHour = 4) {
  const ds = dayStart(now, rolloverHour);
  const days = new Set();
  for (const l of logs) if (!l.deleted) days.add(Math.round((ds - dayStart(l.ts, rolloverHour)) / DAY));
  let n = 0;
  let ago = days.has(0) ? 0 : 1;
  while (days.has(ago)) {
    n++;
    ago++;
  }
  return n;
}
