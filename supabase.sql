-- Призма: таблицы для синхронизации между устройствами.
-- Выполните этот файл целиком: Supabase → SQL Editor → New query → вставить → Run.
-- Скрипт можно запускать повторно — он ничего не сломает.

-- Таблицы: id и updated_at задаёт приложение (ключ — пара user_id + id, поэтому у разных аккаунтов id не конфликтуют), user_id подставляется автоматически,
-- srv — время записи на сервере (по нему устройства забирают изменения).
create table if not exists public.cards (
  id         uuid not null,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at bigint not null,
  deleted    boolean not null default false,
  data       jsonb not null default '{}'::jsonb,
  srv        bigint not null default 0,
  primary key (user_id, id)
);

create table if not exists public.logs (
  id         uuid not null,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at bigint not null,
  deleted    boolean not null default false,
  data       jsonb not null default '{}'::jsonb,
  srv        bigint not null default 0,
  primary key (user_id, id)
);

-- Настройки: одна строка на пользователя (id = id пользователя).
create table if not exists public.settings (
  id         uuid not null,
  user_id    uuid not null default auth.uid() references auth.users (id) on delete cascade,
  updated_at bigint not null,
  deleted    boolean not null default false,
  data       jsonb not null default '{}'::jsonb,
  srv        bigint not null default 0,
  primary key (user_id, id)
);

create index if not exists cards_user_srv_idx    on public.cards    (user_id, srv);
create index if not exists logs_user_srv_idx     on public.logs     (user_id, srv);
create index if not exists settings_user_srv_idx on public.settings (user_id, srv);

-- Триггер: (1) более старую версию записи не принимаем — побеждает позднее изменение;
-- (2) ставим серверное время srv, чтобы другое устройство не пропустило изменения,
-- сделанные офлайн «задним числом».
create or replace function public.prisma_touch() returns trigger
language plpgsql as $$
begin
  if tg_op = 'UPDATE' and new.updated_at < old.updated_at then
    return null;
  end if;
  new.srv := (extract(epoch from clock_timestamp()) * 1000000)::bigint;
  return new;
end $$;

drop trigger if exists cards_touch    on public.cards;
drop trigger if exists logs_touch     on public.logs;
drop trigger if exists settings_touch on public.settings;
create trigger cards_touch    before insert or update on public.cards    for each row execute function public.prisma_touch();
create trigger logs_touch     before insert or update on public.logs     for each row execute function public.prisma_touch();
create trigger settings_touch before insert or update on public.settings for each row execute function public.prisma_touch();

-- Защита данных: каждый видит и меняет только свои строки.
alter table public.cards    enable row level security;
alter table public.logs     enable row level security;
alter table public.settings enable row level security;

drop policy if exists "own rows" on public.cards;
drop policy if exists "own rows" on public.logs;
drop policy if exists "own rows" on public.settings;
create policy "own rows" on public.cards    for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on public.logs     for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own rows" on public.settings for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());

-- Права для API (на новых проектах могут не выдаваться автоматически).
grant usage on schema public to authenticated;
grant select, insert, update, delete on public.cards, public.logs, public.settings to authenticated;
