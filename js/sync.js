/* Призма — синхронизация с Supabase через обычный fetch (без библиотек).
 *
 * Схема: каждая запись (карточка / запись журнала) — строка {id, updated_at, deleted, data, srv}.
 *  1. Забираем с сервера всё, у чего srv новее сохранённого курсора (с запасом в 5 секунд).
 *  2. При конфликте побеждает запись с большим updated_at.
 *  3. Отправляем локальные изменения (dirty). Сервер сам отбрасывает более старые версии.
 * Журнал ответов объединяется (его записи не перезаписываются, кроме отметки «удалено»).
 *
 * store — объект с методами хранилища (см. db.js); благодаря этому модуль тестируется в Node.
 */

const OVERLAP = 5_000_000; // микросекунды
const PAGE = 1000;
const PUSH_CHUNK = 200;
const TABLES = ['cards', 'logs'];

export class SyncError extends Error {
  constructor(message, kind, status) {
    super(message);
    this.kind = kind; // 'config' | 'auth' | 'network' | 'server'
    this.status = status;
  }
}

function translateAuth(data, status) {
  const raw = String(data?.error_description || data?.msg || data?.message || data?.error || '');
  const low = raw.toLowerCase();
  if (low.includes('invalid login')) return 'Неверный email или пароль';
  if (low.includes('already registered') || low.includes('already been registered')) return 'Такой пользователь уже есть — нажмите «Войти»';
  if (low.includes('not confirmed')) return 'Подтвердите email по письму от Supabase и войдите снова';
  if (low.includes('at least') && low.includes('character')) return 'Пароль слишком короткий — минимум 6 символов';
  if (low.includes('valid email') || low.includes('invalid email')) return 'Проверьте адрес email';
  if (low.includes('rate limit') || status === 429) return 'Слишком много попыток — подождите минуту';
  if (low.includes('refresh token')) return 'Сессия истекла — войдите снова';
  if (status === 401 || status === 403) return 'Неверный ключ Supabase (проверьте ключ в настройках)';
  return raw || `Ошибка входа (${status})`;
}

function translateRest(text, status) {
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    /* не JSON */
  }
  const code = data.code || '';
  const msg = String(data.message || text || '');
  if (code === 'PGRST205' || code === '42P01' || /could not find the table|does not exist/i.test(msg)) {
    return 'В Supabase нет таблиц — выполните файл supabase.sql (см. README)';
  }
  if (status === 401 || /jwt/i.test(msg)) return 'Нужно войти заново';
  if (status === 403 || code === '42501') return 'Нет доступа: проверьте правила доступа в supabase.sql';
  return msg || `Ошибка сервера (${status})`;
}

const toRow = (x) => {
  const { dirty, id, updated_at, deleted, ...data } = x;
  return { id, updated_at, deleted: !!deleted, data };
};

const fromRow = (r) => ({ ...(r.data || {}), id: r.id, updated_at: Number(r.updated_at), deleted: !!r.deleted });

export function createSync({ store, getConfig, storage, fetchFn, now, onChange }) {
  const f = (...args) => (fetchFn || globalThis.fetch)(...args);
  const nowMs = () => (now ? now() : Date.now());
  const nowSec = () => Math.floor(nowMs() / 1000);
  const SESSION_KEY = 'prisma.session';

  let session = null;
  try {
    session = JSON.parse(storage.getItem(SESSION_KEY) || 'null');
  } catch {
    session = null;
  }
  let running = false;
  let rerun = false;
  let timer = null;
  const status = {
    state: session ? 'idle' : 'signedout', // signedout | idle | syncing | error
    last: Number(storage.getItem('prisma.lastSync')) || 0,
    error: '',
    errorKind: '',
  };

  const emit = (extra = {}) => onChange?.({ status: { ...status }, user: session?.user || null, ...extra });

  const cfg = () => {
    const c = getConfig() || {};
    const url = String(c.url || '').trim().replace(/\/+$/, '');
    const key = String(c.key || '').trim();
    if (!url || !key) throw new SyncError('Не заданы адрес и ключ Supabase (Ещё → Синхронизация)', 'config');
    return { url, key };
  };

  function saveSession(d) {
    session = {
      access_token: d.access_token,
      refresh_token: d.refresh_token,
      expires_at: d.expires_at || nowSec() + (d.expires_in || 3600),
      user: { id: d.user?.id, email: d.user?.email },
    };
    storage.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    session = null;
    storage.removeItem(SESSION_KEY);
  }

  async function authReq(path, body) {
    const { url, key } = cfg();
    let res;
    try {
      res = await f(`${url}/auth/v1/${path}`, {
        method: 'POST',
        headers: { apikey: key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new SyncError('Нет соединения с сервером', 'network');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new SyncError(translateAuth(data, res.status), 'auth', res.status);
    return data;
  }

  async function signIn(email, password) {
    const d = await authReq('token?grant_type=password', { email: email.trim(), password });
    saveSession(d);
    status.state = 'idle';
    status.error = '';
    emit();
    return session.user;
  }

  /** Возвращает 'signed_in' или 'confirm_email' (если в Supabase включено подтверждение почты). */
  async function signUp(email, password) {
    const d = await authReq('signup', { email: email.trim(), password });
    if (d.access_token) {
      saveSession(d);
      status.state = 'idle';
      emit();
      return 'signed_in';
    }
    return 'confirm_email';
  }

  function signOut() {
    clearSession();
    status.state = 'signedout';
    status.error = '';
    emit();
  }

  async function refresh() {
    if (!session) throw new SyncError('Нужно войти в аккаунт', 'auth');
    try {
      saveSession(await authReq('token?grant_type=refresh_token', { refresh_token: session.refresh_token }));
    } catch (e) {
      if (e.kind === 'auth') {
        clearSession();
        status.state = 'signedout';
        throw new SyncError('Сессия истекла — войдите снова', 'auth');
      }
      throw e;
    }
  }

  async function token() {
    if (!session) throw new SyncError('Нужно войти в аккаунт', 'auth');
    if (session.expires_at - 60 <= nowSec()) await refresh();
    return session.access_token;
  }

  async function rest(path, { method = 'GET', body, headers = {} } = {}, retry = true) {
    const { url, key } = cfg();
    const tk = await token();
    let res;
    try {
      res = await f(`${url}/rest/v1/${path}`, {
        method,
        headers: { apikey: key, Authorization: `Bearer ${tk}`, 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new SyncError('Нет соединения с сервером', 'network');
    }
    if (res.status === 401 && retry) {
      await refresh();
      return rest(path, { method, body, headers }, false);
    }
    const text = await res.text().catch(() => '');
    if (!res.ok) throw new SyncError(translateRest(text, res.status), res.status === 401 || res.status === 403 ? 'auth' : 'server', res.status);
    return text ? JSON.parse(text) : null;
  }

  async function pull(table) {
    const cursorKey = `cursor:${table}`;
    const cursor = Number(await store.getMeta(cursorKey)) || 0;
    const since = Math.max(0, cursor - OVERLAP);
    let maxSrv = cursor;
    let changed = 0;
    for (let offset = 0; ; offset += PAGE) {
      const rows = await rest(`${table}?select=id,updated_at,deleted,data,srv&srv=gt.${since}&order=srv.asc,id.asc&limit=${PAGE}&offset=${offset}`);
      if (!rows || !rows.length) break;
      changed += await store.applyRemote(table, rows.map(fromRow));
      for (const r of rows) maxSrv = Math.max(maxSrv, Number(r.srv) || 0);
      if (rows.length < PAGE) break;
    }
    await store.setMeta(cursorKey, maxSrv);
    return changed;
  }

  async function push(table) {
    const dirty = await store.getDirty(table);
    for (let i = 0; i < dirty.length; i += PUSH_CHUNK) {
      const chunk = dirty.slice(i, i + PUSH_CHUNK);
      await rest(`${table}?on_conflict=user_id,id`, {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: chunk.map(toRow),
      });
      await store.markClean(table, chunk.map((x) => ({ id: x.id, updated_at: x.updated_at })));
    }
    return dirty.length;
  }

  // Настройки: одна строка на пользователя. Локально: meta 'settings' = {data, updated_at, dirty}.
  async function syncSettings() {
    const local = await store.getMeta('settings');
    const rows = await rest('settings?select=updated_at,data&limit=1');
    const remote = rows && rows[0];
    let changed = false;
    if (remote && Number(remote.updated_at) > (local?.updated_at || 0)) {
      await store.setMeta('settings', { data: remote.data, updated_at: Number(remote.updated_at), dirty: 0 });
      changed = true;
    } else if (local?.dirty && (!remote || local.updated_at >= Number(remote.updated_at))) {
      await rest('settings?on_conflict=user_id,id', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        body: [{ id: session.user.id, updated_at: local.updated_at, deleted: false, data: local.data }],
      });
      const cur = await store.getMeta('settings');
      if (cur && cur.updated_at === local.updated_at) await store.setMeta('settings', { ...cur, dirty: 0 });
    }
    return changed;
  }

  async function bindUser() {
    const bound = await store.getMeta('userId');
    if (bound === session.user.id) return;
    if (bound) {
      // Вошли под другим аккаунтом: забираем всё заново и отправляем локальные данные в новый аккаунт.
      for (const t of TABLES) {
        await store.setMeta(`cursor:${t}`, 0);
        await store.markAllDirty(t);
      }
      const s = await store.getMeta('settings');
      if (s) await store.setMeta('settings', { ...s, dirty: 1 });
    }
    await store.setMeta('userId', session.user.id);
  }

  async function syncNow() {
    if (!session) return { ok: false, reason: 'signedout' };
    if (running) {
      rerun = true;
      return { ok: true, queued: true };
    }
    running = true;
    status.state = 'syncing';
    status.error = '';
    emit();
    try {
      await bindUser();
      const summary = { pulled: 0, pushed: 0, settingsChanged: false };
      for (const t of TABLES) summary.pulled += await pull(t);
      summary.settingsChanged = await syncSettings();
      for (const t of TABLES) summary.pushed += await push(t);
      status.last = nowMs();
      storage.setItem('prisma.lastSync', String(status.last));
      status.state = 'idle';
      emit({ synced: summary });
      return { ok: true, summary };
    } catch (e) {
      status.state = session ? 'error' : 'signedout';
      status.error = e.message || String(e);
      status.errorKind = e.kind || 'server';
      emit();
      return { ok: false, error: e };
    } finally {
      running = false;
      if (rerun) {
        rerun = false;
        schedule(500);
      }
    }
  }

  function schedule(ms = 3000) {
    if (!session) return;
    clearTimeout(timer);
    timer = setTimeout(() => syncNow(), ms);
  }

  return {
    signIn,
    signUp,
    signOut,
    syncNow,
    schedule,
    isSignedIn: () => !!session,
    user: () => session?.user || null,
    status: () => ({ ...status }),
    pendingCount: async () => (await store.getDirty('cards')).length + (await store.getDirty('logs')).length,
  };
}
