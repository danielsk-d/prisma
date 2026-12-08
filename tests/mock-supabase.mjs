// Мини-имитация Supabase (Auth + PostgREST) для проверки синхронизации без интернета.
// Повторяет то, на что опирается приложение: пароль/refresh, фильтр srv=gt., сортировку, пагинацию,
// upsert по on_conflict=id, RLS по пользователю и триггер «более старую версию не принимаем».
import http from 'node:http';

export async function startMock({ tables = ['cards', 'logs', 'settings'], port = 0 } = {}) {
  const users = new Map(); // email → {id, password}
  const tokens = new Map(); // access_token → userId
  const refreshTokens = new Map(); // refresh_token → userId
  const data = Object.fromEntries(tables.map((t) => [t, new Map()]));
  let lastSrv = 0;
  let seq = 0;
  const stats = { refreshes: 0, requests: 0, pushes: 0 };
  let failNext = 0;

  const nextSrv = () => (lastSrv = Math.max(lastSrv + 1, Date.now() * 1000));
  const newSession = (userId, email) => {
    const access = `at-${++seq}-${userId}`;
    const refresh = `rt-${++seq}-${userId}`;
    tokens.set(access, userId);
    refreshTokens.set(refresh, userId);
    return { access_token: access, refresh_token: refresh, expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: userId, email } };
  };

  const server = http.createServer(async (req, res) => {
    stats.requests++;
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    };
    const send = (code, obj, extra = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...cors, ...extra });
      res.end(obj === undefined ? '' : JSON.stringify(obj));
    };
    if (req.method === 'OPTIONS') return send(204);
    if (failNext > 0) {
      failNext--;
      return req.socket.destroy();
    }
    const url = new URL(req.url, 'http://x');
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = body ? JSON.parse(body) : undefined;

    // ── Auth ──
    if (url.pathname === '/auth/v1/signup') {
      if (users.has(json.email)) return send(422, { msg: 'User already registered' });
      if ((json.password || '').length < 6) return send(422, { msg: 'Password should be at least 6 characters.' });
      const id = `00000000-0000-4000-8000-${String(users.size + 1).padStart(12, '0')}`;
      users.set(json.email, { id, password: json.password });
      return send(200, newSession(id, json.email));
    }
    if (url.pathname === '/auth/v1/token') {
      const grant = url.searchParams.get('grant_type');
      if (grant === 'password') {
        const u = users.get(json.email);
        if (!u || u.password !== json.password) return send(400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
        return send(200, newSession(u.id, json.email));
      }
      if (grant === 'refresh_token') {
        stats.refreshes++;
        const uid = refreshTokens.get(json.refresh_token);
        if (!uid) return send(400, { error: 'invalid_grant', error_description: 'Invalid Refresh Token: Refresh Token Not Found' });
        const email = [...users].find(([, u]) => u.id === uid)[0];
        return send(200, newSession(uid, email));
      }
    }

    // ── REST ──
    const m = url.pathname.match(/^\/rest\/v1\/(\w+)$/);
    if (m) {
      const table = m[1];
      const auth = (req.headers.authorization || '').replace('Bearer ', '');
      const uid = tokens.get(auth);
      if (!uid) return send(401, { code: 'PGRST301', message: 'JWT expired' });
      if (!data[table]) return send(404, { code: 'PGRST205', message: `Could not find the table 'public.${table}' in the schema cache` });
      const rows = data[table];

      if (req.method === 'GET') {
        let list = [...rows.values()].filter((r) => r.user_id === uid);
        const srvF = url.searchParams.get('srv');
        if (srvF?.startsWith('gt.')) list = list.filter((r) => r.srv > Number(srvF.slice(3)));
        list.sort((a, b) => a.srv - b.srv || (a.id < b.id ? -1 : 1));
        const offset = Number(url.searchParams.get('offset') || 0);
        const limit = Number(url.searchParams.get('limit') || 1000);
        list = list.slice(offset, offset + limit);
        return send(200, list.map(({ user_id, ...r }) => r));
      }
      if (req.method === 'POST') {
        stats.pushes++;
        if (url.searchParams.get('on_conflict') !== 'user_id,id') return send(400, { code: '42P10', message: 'bad on_conflict' });
        for (const row of json) {
          const key = `${uid}:${row.id}`; // первичный ключ (user_id, id)
          const old = rows.get(key);
          if (old && row.updated_at < old.updated_at) continue; // триггер: старую версию не принимаем
          rows.set(key, { ...row, user_id: uid, srv: nextSrv() });
        }
        return send(201);
      }
    }
    send(404, { message: 'not found' });
  });

  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url,
    stats,
    data,
    expireAccessTokens: () => tokens.clear(),
    revokeRefreshTokens: () => refreshTokens.clear(),
    dropConnections: (n = 1) => (failNext = n),
    stop: () => new Promise((r) => server.close(r)),
  };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const m = await startMock({ port: Number(process.env.PORT) || 54321 });
  console.log('mock supabase on', m.url);
}
