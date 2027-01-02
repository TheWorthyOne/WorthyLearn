-- Migration: Quarantine legacy unowned courses, enforce NOT NULL user_id, and tighten RLS policies.
-- Run this migration against existing databases before relying on the updated supabase/schema.sql.

begin;

-- 1. Create a private quarantine table for any legacy rows without an owner.
create table if not exists public.orphaned_courses_archive (
  id text primary key,
  topic text not null,
  audience text,
  depth int not null default 3,
  format text not null default 'course',
  overview text,
  content jsonb not null,
  created_at timestamptz not null default now(),
  archived_at timestamptz not null default now()
);

-- Enable RLS with no anon/authenticated policies so only DB admins/service roles can inspect archived rows.
alter table public.orphaned_courses_archive enable row level security;

-- 2. Quarantine and remove any legacy courses where user_id is null.
insert into public.orphaned_courses_archive (id, topic, audience, depth, format, overview, content, created_at)
select id, topic, audience, depth, format, overview, content, created_at
from public.courses
where user_id is null
on conflict (id) do nothing;

delete from public.courses
where user_id is null;

-- 3. Enforce NOT NULL on user_id.
alter table public.courses
  alter column user_id set not null;

-- 4. Replace permissive RLS policies with strict authenticated owner-only policies.
alter table public.courses enable row level security;

drop policy if exists "Users can read their own courses" on public.courses;
create policy "Users can read their own courses"
  on public.courses for select
  to authenticated
  using (auth.uid() is not null and auth.uid() = user_id);

drop policy if exists "Users can insert their own courses" on public.courses;
create policy "Users can insert their own courses"
  on public.courses for insert
  to authenticated
  with check (auth.uid() is not null and auth.uid() = user_id);

create index if not exists courses_user_id_idx on public.courses(user_id);

commit;
