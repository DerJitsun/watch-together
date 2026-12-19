-- ============================================================================
-- WatchTogether Phase 3 — Supabase PostgreSQL Schema & RLS Setup
-- Run this entire script in the Supabase SQL Editor.
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. PROFILES (1-to-1 with auth.users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null check (char_length(display_name) between 1 and 24),
  role text not null default 'user' check (role in ('user', 'moderator', 'admin')),
  plan text not null default 'free' check (plan in ('free', 'host_pro')),
  is_banned boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. SAVED ROOMS (Persistent room codes owned by signed-in hosts)
create table if not exists public.rooms (
  code text primary key check (code ~ '^[A-Z0-9]{6}$'),
  owner_id uuid not null references public.profiles(id) on delete cascade,
  title text not null default 'Untitled Room' check (char_length(title) <= 60),
  default_video_url text not null default '' check (char_length(default_video_url) <= 500),
  is_private boolean not null default true,
  last_active_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

create index if not exists rooms_owner_id_last_active_idx
  on public.rooms (owner_id, last_active_at desc);

-- 3. SUBSCRIPTIONS (Plan & billing metadata for Free / Host Pro tiers)
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  plan text not null default 'free' check (plan in ('free', 'host_pro')),
  status text not null default 'active' check (status in ('active', 'trialing', 'past_due', 'canceled', 'inactive')),
  provider text not null default 'manual',
  provider_subscription_id text,
  current_period_end timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists subscriptions_user_id_idx
  on public.subscriptions (user_id);

-- 4. MODERATION REPORTS (Submitted by authenticated users)
create table if not exists public.reports (
  id bigint generated always as identity primary key,
  reporter_id uuid not null references public.profiles(id) on delete cascade,
  reported_user_id uuid references public.profiles(id) on delete set null,
  reported_display_name text not null default '' check (char_length(reported_display_name) <= 32),
  room_code text not null check (char_length(room_code) between 1 and 12),
  reason text not null check (char_length(reason) between 1 and 300),
  status text not null default 'open' check (status in ('open', 'reviewed', 'resolved', 'dismissed')),
  created_at timestamptz not null default now()
);

create index if not exists reports_reporter_id_idx
  on public.reports (reporter_id);
create index if not exists reports_reported_user_id_idx
  on public.reports (reported_user_id);
create index if not exists reports_room_code_status_idx
  on public.reports (room_code, status);

-- 5. BANS (room_code IS NULL => global account ban; otherwise room-specific ban)
create table if not exists public.bans (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id) on delete cascade,
  room_code text check (room_code is null or char_length(room_code) between 1 and 12),
  reason text not null default '' check (char_length(reason) <= 300),
  banned_by uuid references public.profiles(id) on delete set null,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists bans_user_id_room_code_idx
  on public.bans (user_id, room_code);
create index if not exists bans_banned_by_idx
  on public.bans (banned_by);

-- ============================================================================
-- ROW LEVEL SECURITY (RLS)
-- All 5 tables in public have RLS enabled. Mutations run server-side via
-- SUPABASE_SECRET_KEY after token & ownership verification.
-- ============================================================================

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.subscriptions enable row level security;
alter table public.reports enable row level security;
alter table public.bans enable row level security;

-- Read-only self-select policies (wrapping auth.uid() in SELECT for cached eval)
drop policy if exists "profiles_select_own" on public.profiles;
create policy "profiles_select_own"
  on public.profiles
  for select
  to authenticated
  using ((select auth.uid()) = id);

drop policy if exists "subscriptions_select_own" on public.subscriptions;
create policy "subscriptions_select_own"
  on public.subscriptions
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- ============================================================================
-- AUTO-CREATE PROFILE & DEFAULT SUBSCRIPTION TRIGGER ON auth.users
-- ============================================================================

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  clean_name text;
begin
  clean_name := coalesce(
    nullif(btrim(left(btrim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), 24)), ''),
    nullif(btrim(left(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), 24)), ''),
    nullif(btrim(left(btrim(coalesce(new.raw_user_meta_data ->> 'name', '')), 24)), ''),
    nullif(btrim(left(btrim(split_part(coalesce(new.email, ''), '@', 1)), 24)), ''),
    'Host'
  );

  insert into public.profiles (id, display_name, role, plan, is_banned)
  values (new.id, clean_name, 'user', 'free', false)
  on conflict (id) do nothing;

  insert into public.subscriptions (user_id, plan, status, provider)
  values (new.id, 'free', 'active', 'system')
  on conflict do nothing;

  return new;
end;
$$;

-- Prevent direct RPC invocation of trigger function over PostgREST
revoke execute on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();
