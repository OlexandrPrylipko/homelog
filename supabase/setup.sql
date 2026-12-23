-- HomeLOG: таблиці, доступ родини і сховище фото лічильників у Supabase (проєкт CarLOG).
-- Як запустити: Supabase → проєкт CarLOG → SQL Editor → New query → вставити весь файл → Run.
-- Скрипт безпечно запускати повторно: він лише створює те, чого ще немає, і оновлює правила доступу.
-- Наявні записи він не видаляє і не змінює. Таблиці CarLOG і GreekLOG не чіпає.

-- 1. Дім (одне «господарство» на власника)
create table if not exists public.homelog_households (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name text not null default 'Дім',
  created_at timestamptz not null default now()
);

-- 2. Хто ще має доступ до дому (за email Google-акаунта)
create table if not exists public.homelog_members (
  household_id uuid not null references public.homelog_households(id) on delete cascade,
  email text not null,
  role text not null default 'editor' check (role in ('editor','viewer')),
  added_at timestamptz not null default now(),
  primary key (household_id, email)
);

-- 3. Записи: місяці й налаштування (тарифи)
create table if not exists public.homelog_records (
  household_id uuid not null references public.homelog_households(id) on delete cascade,
  col text not null,
  id text not null,
  data jsonb not null default '{}'::jsonb,
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key (household_id, col, id)
);
create index if not exists homelog_records_updated on public.homelog_records (household_id, updated_at);

create or replace function public.homelog_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); new.updated_by := auth.uid(); return new; end $$;
drop trigger if exists homelog_records_touch on public.homelog_records;
create trigger homelog_records_touch before insert or update on public.homelog_records
  for each row execute function public.homelog_touch();

-- Перевірки доступу
create or replace function public.homelog_can_read(h uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from homelog_households where id = h and owner = auth.uid())
      or exists (select 1 from homelog_members where household_id = h and lower(email) = lower(auth.jwt() ->> 'email'));
$$;
create or replace function public.homelog_can_write(h uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from homelog_households where id = h and owner = auth.uid())
      or exists (select 1 from homelog_members where household_id = h and role = 'editor' and lower(email) = lower(auth.jwt() ->> 'email'));
$$;
create or replace function public.homelog_is_owner(h uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from homelog_households where id = h and owner = auth.uid());
$$;

alter table public.homelog_households enable row level security;
alter table public.homelog_members enable row level security;
alter table public.homelog_records enable row level security;

drop policy if exists "homelog households read" on public.homelog_households;
drop policy if exists "homelog households insert" on public.homelog_households;
drop policy if exists "homelog households update" on public.homelog_households;
drop policy if exists "homelog households delete" on public.homelog_households;
-- owner = auth.uid() напряму: інакше щойно створений дім не проходить перевірку читання (insert … returning)
create policy "homelog households read" on public.homelog_households for select to authenticated using (owner = auth.uid() or public.homelog_can_read(id));
create policy "homelog households insert" on public.homelog_households for insert to authenticated with check (owner = auth.uid());
create policy "homelog households update" on public.homelog_households for update to authenticated using (owner = auth.uid()) with check (owner = auth.uid());
create policy "homelog households delete" on public.homelog_households for delete to authenticated using (owner = auth.uid());

drop policy if exists "homelog members read" on public.homelog_members;
drop policy if exists "homelog members write" on public.homelog_members;
create policy "homelog members read" on public.homelog_members for select to authenticated using (public.homelog_can_read(household_id));
create policy "homelog members write" on public.homelog_members for all to authenticated
  using (public.homelog_is_owner(household_id)) with check (public.homelog_is_owner(household_id));

drop policy if exists "homelog records read" on public.homelog_records;
drop policy if exists "homelog records insert" on public.homelog_records;
drop policy if exists "homelog records update" on public.homelog_records;
drop policy if exists "homelog records delete" on public.homelog_records;
create policy "homelog records read" on public.homelog_records for select to authenticated using (public.homelog_can_read(household_id));
create policy "homelog records insert" on public.homelog_records for insert to authenticated with check (public.homelog_can_write(household_id));
create policy "homelog records update" on public.homelog_records for update to authenticated using (public.homelog_can_write(household_id)) with check (public.homelog_can_write(household_id));
create policy "homelog records delete" on public.homelog_records for delete to authenticated using (public.homelog_can_write(household_id));

-- Живі оновлення (дружина бачить зміни одразу)
do $$ begin
  alter publication supabase_realtime add table public.homelog_records;
exception when duplicate_object then null; end $$;

-- 4. Фото лічильників: приватне сховище, шлях <household_id>/<file_id>
insert into storage.buckets (id, name, public) values ('homelog', 'homelog', false) on conflict (id) do nothing;

create or replace function public.homelog_path_home(p text) returns uuid
language sql immutable as $$
  select case when split_part(p, '/', 1) ~ '^[0-9a-f-]{36}$' then split_part(p, '/', 1)::uuid end;
$$;

drop policy if exists "homelog files read" on storage.objects;
drop policy if exists "homelog files insert" on storage.objects;
drop policy if exists "homelog files update" on storage.objects;
drop policy if exists "homelog files delete" on storage.objects;
create policy "homelog files read" on storage.objects for select to authenticated
  using (bucket_id = 'homelog' and public.homelog_can_read(public.homelog_path_home(name)));
create policy "homelog files insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'homelog' and public.homelog_can_write(public.homelog_path_home(name)));
create policy "homelog files update" on storage.objects for update to authenticated
  using (bucket_id = 'homelog' and public.homelog_can_write(public.homelog_path_home(name)));
create policy "homelog files delete" on storage.objects for delete to authenticated
  using (bucket_id = 'homelog' and public.homelog_can_write(public.homelog_path_home(name)));

-- 5. Статус доступу родини: коли людина вперше увійшла в HomeLOG (видно власнику в «Доступі родини»)
alter table public.homelog_members add column if not exists joined_at timestamptz;
create or replace function public.homelog_join() returns void
language sql security definer set search_path = public as $$
  update homelog_members set joined_at = now()
   where joined_at is null and lower(email) = lower(auth.jwt() ->> 'email');
$$;
revoke all on function public.homelog_join() from public;
grant execute on function public.homelog_join() to authenticated;
