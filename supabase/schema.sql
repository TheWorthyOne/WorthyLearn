create table if not exists public.courses (
  id text primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  topic text not null,
  audience text,
  depth int not null default 3,
  format text not null default 'course',
  overview text,
  content jsonb not null,
  created_at timestamptz not null default now()
);

alter table public.courses enable row level security;

create policy "Users can read their own courses"
  on public.courses for select
  to authenticated
  using (auth.uid() is not null and auth.uid() = user_id);

create policy "Users can insert their own courses"
  on public.courses for insert
  to authenticated
  with check (auth.uid() is not null and auth.uid() = user_id);

create index if not exists courses_user_id_idx on public.courses(user_id);
create index if not exists courses_created_at_idx on public.courses(created_at desc);
create index if not exists courses_topic_idx on public.courses using gin(to_tsvector('english', topic));
