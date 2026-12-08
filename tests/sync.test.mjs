import test from 'node:test';
import assert from 'node:assert/strict';
import { createSync } from '../js/sync.js';
import { startMock } from './mock-supabase.mjs';

/* Хранилище в памяти с теми же правилами, что и db.js (IndexedDB). */
function memStore() {
  const t = { cards: new Map(), logs: new Map() };
  const meta = new Map();
  return {
    t,
    meta,
    async getMeta(k) { return meta.get(k); },
    async setMeta(k, v) { meta.set(k, v); },
    async getDirty(tb) { return [...t[tb].values()].filter((x) => x.dirty); },
    async markClean(tb, pairs) {
      for (const { id, updated_at } of pairs) {
        const cur = t[tb].get(id);
        if (cur && cur.updated_at === updated_at) t[tb].set(id, { ...cur, dirty: 0 });
      }
    },
    async applyRemote(tb, rows) {
      let n = 0;
      for (const r of rows) {
        const cur = t[tb].get(r.id);
        if (!cur || r.updated_at > cur.updated_at) { t[tb].set(r.id, { ...r, dirty: 0 }); n++; }
      }
      return n;
    },
    async markAllDirty(tb) { for (const [id, x] of t[tb]) t[tb].set(id, { ...x, dirty: 1 }); },
    put(tb, x) { t[tb].set(x.id, { ...x, dirty: 1 }); },
  };
}

const memStorage = () => {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
};

const card = (n, extra = {}) => ({ id: `c0000000-0000-4000-8000-${String(n).padStart(12, '0')}`, front: `w${n}`, back: `t${n}`, lang: 'de', state: 0, updated_at: 1000, deleted: false, ...extra });
const log = (n, extra = {}) => ({ id: `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`, card_id: card(1).id, ts: 5000 + n, rating: 3, updated_at: 5000 + n, deleted: false, ...extra });

function device(mock, { fetchFn } = {}) {
  const store = memStore();
  const sync = createSync({ store, storage: memStorage(), getConfig: () => ({ url: mock.url, key: 'anon' }), fetchFn });
  return { store, sync };
}

test('регистрация, отправка карточки и получение на втором устройстве', async () => {
  const mock = await startMock();
  try {
    const A = device(mock);
    const B = device(mock);
    assert.equal(await A.sync.signUp('me@example.com', 'secret1'), 'signed_in');
    A.store.put('cards', card(1));
    A.store.put('logs', log(1));
    const r = await A.sync.syncNow();
    assert.ok(r.ok, r.error?.message);
    assert.equal(r.summary.pushed, 2);
    assert.equal((await A.store.getDirty('cards')).length, 0);

    await B.sync.signIn('me@example.com', 'secret1');
    const rb = await B.sync.syncNow();
    assert.ok(rb.ok, rb.error?.message);
    assert.equal(B.store.t.cards.get(card(1).id).front, 'w1');
    assert.equal(B.store.t.logs.size, 1);
    assert.equal(B.store.t.cards.get(card(1).id).dirty, 0);
  } finally { await mock.stop(); }
});

test('изменение с более поздним updated_at доходит до другого устройства', async () => {
  const mock = await startMock();
  try {
    const A = device(mock); const B = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    A.store.put('cards', card(1));
    await A.sync.syncNow();
    await B.sync.signIn('me@example.com', 'secret1');
    await B.sync.syncNow();

    B.store.put('cards', card(1, { back: 'новый перевод', updated_at: 2000 }));
    await B.sync.syncNow();
    await A.sync.syncNow();
    assert.equal(A.store.t.cards.get(card(1).id).back, 'новый перевод');
  } finally { await mock.stop(); }
});

test('конфликт: побеждает запись с большим updated_at, локальная более старая правка отбрасывается', async () => {
  const mock = await startMock();
  try {
    const A = device(mock); const B = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    A.store.put('cards', card(1));
    await A.sync.syncNow();
    await B.sync.signIn('me@example.com', 'secret1');
    await B.sync.syncNow();

    A.store.put('cards', card(1, { back: 'правка A', updated_at: 3000 }));
    B.store.put('cards', card(1, { back: 'правка B (старее)', updated_at: 2000 }));
    await A.sync.syncNow();
    await B.sync.syncNow(); // B сначала забирает A (3000 > 2000), потом ничего не отправляет
    await A.sync.syncNow();
    assert.equal(B.store.t.cards.get(card(1).id).back, 'правка A');
    assert.equal(A.store.t.cards.get(card(1).id).back, 'правка A');
    assert.equal((await B.store.getDirty('cards')).length, 0);
  } finally { await mock.stop(); }
});

test('сервер сам отбрасывает более старую версию, даже если клиент её прислал', async () => {
  const mock = await startMock();
  try {
    const A = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    A.store.put('cards', card(1, { back: 'свежая', updated_at: 9000 }));
    await A.sync.syncNow();
    // «Опоздавшее» устройство без курсора присылает версию старее.
    const C = device(mock);
    await C.sync.signIn('me@example.com', 'secret1');
    C.store.meta.set('userId', A.sync.user().id);
    C.store.meta.set('cursor:cards', Number.MAX_SAFE_INTEGER); // не забирает ничего → отправит старое
    C.store.put('cards', card(1, { back: 'старая', updated_at: 100 }));
    await C.sync.syncNow();
    const stored = [...mock.data.cards.values()][0];
    assert.equal(stored.data.back, 'свежая');
  } finally { await mock.stop(); }
});

test('офлайн-правка «задним числом» не теряется: курсор идёт по серверному времени', async () => {
  const mock = await startMock();
  try {
    const A = device(mock); const B = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    A.store.put('cards', card(1, { updated_at: 500 }));
    await A.sync.syncNow();
    await B.sync.signIn('me@example.com', 'secret1');
    await B.sync.syncNow();

    A.store.put('cards', card(1, { back: 'офлайн-правка', updated_at: 1000 })); // сделана офлайн
    await B.sync.syncNow();                                                      // B синхронизируется позже по времени…
    await new Promise((r) => setTimeout(r, 10));
    await A.sync.syncNow();                                                      // …а A отправляет только сейчас
    await B.sync.syncNow();
    assert.equal(B.store.t.cards.get(card(1).id).back, 'офлайн-правка');
  } finally { await mock.stop(); }
});

test('удаление доходит до другого устройства (мягкое удаление)', async () => {
  const mock = await startMock();
  try {
    const A = device(mock); const B = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    A.store.put('cards', card(1));
    await A.sync.syncNow();
    await B.sync.signIn('me@example.com', 'secret1');
    await B.sync.syncNow();
    A.store.put('cards', card(1, { deleted: true, updated_at: 4000 }));
    await A.sync.syncNow();
    await B.sync.syncNow();
    assert.equal(B.store.t.cards.get(card(1).id).deleted, true);
  } finally { await mock.stop(); }
});

test('журнал ответов объединяется с двух устройств', async () => {
  const mock = await startMock();
  try {
    const A = device(mock); const B = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    await B.sync.signIn('me@example.com', 'secret1');
    A.store.put('logs', log(1)); A.store.put('logs', log(2));
    B.store.put('logs', log(3));
    await A.sync.syncNow(); await B.sync.syncNow(); await A.sync.syncNow();
    assert.equal(A.store.t.logs.size, 3);
    assert.equal(B.store.t.logs.size, 3);
  } finally { await mock.stop(); }
});

test('настройки синхронизируются, побеждают более поздние', async () => {
  const mock = await startMock();
  try {
    const A = device(mock); const B = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    await B.sync.signIn('me@example.com', 'secret1');
    A.store.meta.set('settings', { data: { learningSteps: [1, 5, 15] }, updated_at: 2000, dirty: 1 });
    await A.sync.syncNow();
    const rb = await B.sync.syncNow();
    assert.equal(rb.summary.settingsChanged, true);
    assert.deepEqual(B.store.meta.get('settings').data.learningSteps, [1, 5, 15]);
    assert.equal(A.store.meta.get('settings').dirty, 0);

    B.store.meta.set('settings', { data: { learningSteps: [2] }, updated_at: 1500, dirty: 1 }); // старее
    await B.sync.syncNow();
    assert.deepEqual(B.store.meta.get('settings').data.learningSteps, [1, 5, 15]);
  } finally { await mock.stop(); }
});

test('просроченный токен обновляется автоматически', async () => {
  const mock = await startMock();
  try {
    const A = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    mock.expireAccessTokens();
    A.store.put('cards', card(1));
    const r = await A.sync.syncNow();
    assert.ok(r.ok, r.error?.message);
    assert.equal(mock.stats.refreshes, 1);
    assert.equal(mock.data.cards.size, 1);
  } finally { await mock.stop(); }
});

test('отозванная сессия: выход из аккаунта, данные остаются локально', async () => {
  const mock = await startMock();
  try {
    const A = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    mock.expireAccessTokens();
    mock.revokeRefreshTokens();
    A.store.put('cards', card(1));
    const r = await A.sync.syncNow();
    assert.equal(r.ok, false);
    assert.match(r.error.message, /войдите снова/);
    assert.equal(A.sync.isSignedIn(), false);
    assert.equal(A.store.t.cards.size, 1);
    assert.equal((await A.store.getDirty('cards')).length, 1);
  } finally { await mock.stop(); }
});

test('понятные ошибки: неверный пароль, дубликат, короткий пароль, нет таблиц, нет сети', async () => {
  const mock = await startMock();
  try {
    const A = device(mock);
    await assert.rejects(A.sync.signUp('me@example.com', '123'), /минимум 6/);
    await A.sync.signUp('me@example.com', 'secret1');
    await assert.rejects(device(mock).sync.signUp('me@example.com', 'secret1'), /уже есть/);
    await assert.rejects(device(mock).sync.signIn('me@example.com', 'wrong!!'), /Неверный email или пароль/);

    A.store.put('cards', card(1));
    mock.dropConnections(1);
    const net = await A.sync.syncNow();
    assert.equal(net.ok, false);
    assert.equal(net.error.kind, 'network');
    assert.equal((await A.store.getDirty('cards')).length, 1, 'при сбое сети ничего не теряется');
    assert.equal((await A.sync.syncNow()).ok, true, 'следующая попытка проходит');
  } finally { await mock.stop(); }

  const noTables = await startMock({ tables: [] });
  try {
    const A = device(noTables);
    await A.sync.signUp('me@example.com', 'secret1');
    const r = await A.sync.syncNow();
    assert.equal(r.ok, false);
    assert.match(r.error.message, /supabase\.sql/);
  } finally { await noTables.stop(); }

  const noCfg = createSync({ store: memStore(), storage: memStorage(), getConfig: () => ({ url: '', key: '' }) });
  await assert.rejects(noCfg.signIn('a@b.c', 'secret1'), /Не заданы адрес и ключ/);
});

test('много данных: 2500 карточек уходят пачками и забираются постранично', async () => {
  const mock = await startMock();
  try {
    const A = device(mock); const B = device(mock);
    await A.sync.signUp('me@example.com', 'secret1');
    for (let i = 1; i <= 2500; i++) A.store.put('cards', card(i));
    const r = await A.sync.syncNow();
    assert.ok(r.ok, r.error?.message);
    assert.equal(mock.data.cards.size, 2500);
    await B.sync.signIn('me@example.com', 'secret1');
    const rb = await B.sync.syncNow();
    assert.equal(rb.summary.pulled, 2500);
    assert.equal(B.store.t.cards.size, 2500);
    const again = await B.sync.syncNow();
    assert.equal(again.summary.pulled, 0, 'повторная синхронизация ничего не меняет');
  } finally { await mock.stop(); }
});

test('данные разных пользователей не пересекаются; смена аккаунта отправляет локальные данные в новый', async () => {
  const mock = await startMock();
  try {
    const A = device(mock);
    await A.sync.signUp('one@example.com', 'secret1');
    A.store.put('cards', card(1));
    await A.sync.syncNow();

    const other = device(mock);
    await other.sync.signUp('two@example.com', 'secret2');
    await other.sync.syncNow();
    assert.equal(other.store.t.cards.size, 0, 'чужие карточки не видны');

    A.sync.signOut();
    await A.sync.signIn('two@example.com', 'secret2');
    await A.sync.syncNow();
    const owners = new Set([...mock.data.cards.values()].map((c) => c.user_id));
    assert.equal(owners.size, 2, 'карточка скопирована во второй аккаунт');
  } finally { await mock.stop(); }
});
