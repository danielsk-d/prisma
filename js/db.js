/* Призма — локальное хранилище на IndexedDB.
 *
 * Хранилища:
 *   cards — карточки (dirty: 1 = изменено и ещё не отправлено в облако)
 *   logs  — журнал ответов (то же поле dirty)
 *   meta  — служебное: настройки, курсоры синхронизации, id пользователя
 *
 * Удаление «мягкое»: карточка получает deleted:true, чтобы удаление дошло до других устройств.
 */

const DB_NAME = 'prisma';
const DB_VERSION = 1;
let dbPromise = null;

export function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      const cards = db.createObjectStore('cards', { keyPath: 'id' });
      cards.createIndex('dirty', 'dirty');
      const logs = db.createObjectStore('logs', { keyPath: 'id' });
      logs.createIndex('dirty', 'dirty');
      logs.createIndex('ts', 'ts');
      db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('База данных заблокирована другой вкладкой'));
  });
  return dbPromise;
}

const wrap = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const done = (tx) =>
  new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Транзакция отменена'));
  });

export async function getAll(store) {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).getAll());
}

/** Записывает пачку объектов; dirty=true — пометить как «нужно отправить». */
export async function putMany(store, items, dirty = true) {
  if (!items.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const it of items) os.put({ ...it, dirty: dirty ? 1 : 0 });
  await done(tx);
}

export async function getDirty(store) {
  const db = await openDb();
  return wrap(db.transaction(store).objectStore(store).index('dirty').getAll(IDBKeyRange.only(1)));
}

/** После успешной отправки: снимаем dirty только с тех, что не менялись за время отправки. */
export async function markClean(store, pairs) {
  if (!pairs.length) return;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  for (const { id, updated_at } of pairs) {
    const req = os.get(id);
    req.onsuccess = () => {
      const cur = req.result;
      if (cur && cur.updated_at === updated_at && cur.dirty) os.put({ ...cur, dirty: 0 });
    };
  }
  await done(tx);
}

/**
 * Применяет строки из облака: побеждает более позднее изменение (updated_at).
 * Возвращает, сколько записей изменилось локально.
 */
export async function applyRemote(store, rows) {
  if (!rows.length) return 0;
  const db = await openDb();
  const tx = db.transaction(store, 'readwrite');
  const os = tx.objectStore(store);
  let changed = 0;
  for (const row of rows) {
    const req = os.get(row.id);
    req.onsuccess = () => {
      const cur = req.result;
      if (!cur || row.updated_at > cur.updated_at) {
        os.put({ ...row, dirty: 0 });
        changed++;
      }
    };
  }
  await done(tx);
  return changed;
}

export async function markAllDirty(store) {
  const items = await getAll(store);
  await putMany(store, items, true);
}

export async function getLogsSince(ts) {
  const db = await openDb();
  return wrap(db.transaction('logs').objectStore('logs').index('ts').getAll(IDBKeyRange.lowerBound(ts)));
}

export async function getMeta(key) {
  const db = await openDb();
  const row = await wrap(db.transaction('meta').objectStore('meta').get(key));
  return row ? row.value : undefined;
}

export async function setMeta(key, value) {
  const db = await openDb();
  const tx = db.transaction('meta', 'readwrite');
  tx.objectStore('meta').put({ key, value });
  await done(tx);
}

/** Полное слияние резервной копии (JSON) — тем же правилом «побеждает новее». Возвращает число изменённых карточек. */
export async function mergeBackup(backup) {
  const cards = (backup.cards || []).filter((c) => c && c.id && Number.isFinite(c.updated_at));
  const logs = (backup.logs || []).filter((l) => l && l.id && Number.isFinite(l.updated_at));
  const changedCards = await applyRemote('cards', cards);
  await applyRemote('logs', logs);
  // Всё, что пришло из файла, нужно отправить в облако, если оно подключено.
  const ids = new Set(cards.map((c) => c.id));
  if (ids.size) {
    const all = await getAll('cards');
    await putMany('cards', all.filter((c) => ids.has(c.id)), true);
  }
  const logIds = new Set(logs.map((l) => l.id));
  if (logIds.size) {
    const all = await getAll('logs');
    await putMany('logs', all.filter((l) => logIds.has(l.id)), true);
  }
  return changedCards;
}
