-- NEEDBRIDGE PostgreSQL schema for Supabase.
-- Run in Supabase SQL Editor. Review policies before production.
create extension if not exists pgcrypto;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default 'New member',
  email text,
  phone text,
  role text not null default 'member' check (role in ('member','provider','admin')),
  membership_status text not null default 'free' check (membership_status in ('free','pro')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists public.business_profiles (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  business_name text not null, category text, description text, location text, contact_phone text,
  verification_status text not null default 'unverified', created_at timestamptz not null default now()
);
create table if not exists public.service_listings (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null, category text, description text, rate numeric(14,2), rate_unit text, location text,
  visibility text not null default 'public', status text not null default 'active', created_at timestamptz not null default now()
);
create table if not exists public.marketplace_requests (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null, category text, description text, budget_min numeric(14,2), budget_max numeric(14,2),
  location text, deadline date, status text not null default 'open', created_at timestamptz not null default now()
);
create table if not exists public.offers (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null references public.marketplace_requests(id) on delete cascade,
  amount numeric(14,2) not null, message text, delivery_days integer, status text not null default 'pending',
  created_at timestamptz not null default now()
);
create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id),
  request_id uuid references public.marketplace_requests(id), offer_id uuid references public.offers(id),
  provider_id uuid references auth.users(id), amount numeric(14,2), status text not null default 'accepted',
  created_at timestamptz not null default now()
);
create table if not exists public.bookings (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  provider_id uuid references auth.users(id), listing_id uuid references public.service_listings(id),
  requested_date timestamptz, details text, quoted_amount numeric(14,2), status text not null default 'pending',
  created_at timestamptz not null default now()
);
create table if not exists public.projects (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null, description text, budget numeric(14,2), status text not null default 'active',
  created_at timestamptz not null default now()
);
create table if not exists public.project_members (
  id uuid primary key default gen_random_uuid(), project_id uuid not null references public.projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade, member_role text default 'collaborator',
  created_at timestamptz not null default now(), unique(project_id,user_id)
);
create table if not exists public.project_milestones (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  project_id uuid not null references public.projects(id) on delete cascade, title text not null,
  due_date date, status text not null default 'pending', notes text, created_at timestamptz not null default now()
);
create table if not exists public.tracking_events (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  order_id uuid references public.orders(id), booking_id uuid references public.bookings(id),
  event_title text not null, event_detail text, event_status text not null default 'recorded',
  occurred_at timestamptz not null default now()
);
create table if not exists public.wallet_accounts (
  id uuid primary key default gen_random_uuid(), user_id uuid unique not null references auth.users(id) on delete cascade,
  currency text not null default 'NGN', available_balance numeric(14,2) not null default 0,
  created_at timestamptz not null default now()
);
create table if not exists public.wallet_ledger (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  entry_type text not null, amount numeric(14,2) not null, currency text not null default 'NGN',
  reference text, description text, status text not null default 'pending', created_at timestamptz not null default now()
);
create table if not exists public.payout_requests (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  amount numeric(14,2) not null, destination_label text, status text not null default 'pending_review',
  created_at timestamptz not null default now()
);
create table if not exists public.arena_posts (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null, body text, media_url text, visibility text not null default 'public',
  status text not null default 'published', created_at timestamptz not null default now()
);
create table if not exists public.arena_experiences (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null, description text, price numeric(14,2) not null default 0,
  currency text not null default 'NGN', status text not null default 'draft', created_at timestamptz not null default now()
);
create table if not exists public.arena_purchases (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  experience_id uuid not null references public.arena_experiences(id), amount numeric(14,2) not null,
  status text not null default 'awaiting_payment', payment_reference text, created_at timestamptz not null default now()
);
create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null, body text, read_at timestamptz, created_at timestamptz not null default now()
);
create table if not exists public.disputes (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  order_id uuid references public.orders(id), booking_id uuid references public.bookings(id),
  subject text not null, details text, status text not null default 'open', created_at timestamptz not null default now()
);
create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  plan text not null default 'free', status text not null default 'inactive',
  starts_at timestamptz, ends_at timestamptz, provider_reference text, created_at timestamptz not null default now()
);
create table if not exists public.add_on_purchases (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  add_on_type text not null, amount numeric(14,2) not null, status text not null default 'awaiting_payment',
  ends_at timestamptz, used_at timestamptz, created_at timestamptz not null default now()
);
create table if not exists public.promotion_campaigns (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  title text not null, budget numeric(14,2), starts_at timestamptz, ends_at timestamptz,
  status text not null default 'draft', created_at timestamptz not null default now()
);
create table if not exists public.payment_events (
  id uuid primary key default gen_random_uuid(), event_id text not null unique, provider text not null,
  event_type text not null, reference text not null, payload jsonb not null default '{}',
  processing_status text not null default 'received' check (processing_status in ('received','processing','processed','failed')),
  error_message text, processed_at timestamptz, created_at timestamptz not null default now()
);

create table if not exists public.logistics_webhook_events (
  id uuid primary key default gen_random_uuid(), event_id text not null unique,
  provider text not null, external_reference text not null, payload jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(), actor_id uuid references auth.users(id),
  action text not null, resource text not null, resource_id uuid, details jsonb default '{}',
  created_at timestamptz not null default now()
);
create table if not exists public.platform_settings (
  id uuid primary key default gen_random_uuid(), setting_key text unique not null, setting_value jsonb not null,
  updated_at timestamptz not null default now()
);

-- RLS is enabled on all user-facing tables. API server also checks ownership.
do $$ declare t text; begin
  foreach t in array array['profiles','business_profiles','service_listings','marketplace_requests','offers','orders','bookings','projects','project_members','project_milestones','tracking_events','wallet_accounts','wallet_ledger','payout_requests','arena_posts','arena_experiences','arena_purchases','notifications','disputes','subscriptions','add_on_purchases','promotion_campaigns','payment_events','logistics_webhook_events','audit_logs','platform_settings']
  loop execute format('alter table public.%I enable row level security',t); end loop;
end $$;

drop policy if exists "profile self read" on public.profiles;
create policy "profile self read" on public.profiles for select using (auth.uid()=id);
drop policy if exists "profile self update" on public.profiles;
create policy "profile self update" on public.profiles for update using (auth.uid()=id) with check (auth.uid()=id);
-- Public listings and Arena discovery; private records are served through authenticated API.
drop policy if exists "public service listings read" on public.service_listings;
create policy "public service listings read" on public.service_listings for select using (visibility='public' and status='active' or auth.uid()=user_id);
drop policy if exists "public Arena posts read" on public.arena_posts;
create policy "public Arena posts read" on public.arena_posts for select using (visibility='public' or auth.uid()=user_id);
drop policy if exists "public Arena experiences read" on public.arena_experiences;
create policy "public Arena experiences read" on public.arena_experiences for select using (status='published' or auth.uid()=user_id);
-- No client-side direct insert policies: writes go through authenticated API with server-side validation.


-- NEEDBRIDGE workflow hardening and account bootstrap.
create or replace function public.nb_bootstrap_user()
returns trigger language plpgsql security definer set search_path=public
as $$
begin
  insert into public.profiles(id,display_name,email,role)
  values(new.id,coalesce(new.raw_user_meta_data->>'display_name','New member'),new.email,
    case when new.raw_user_meta_data->>'account_type'='Business / Provider' then 'provider' else 'member' end)
  on conflict(id) do nothing;
  insert into public.wallet_accounts(user_id) values(new.id) on conflict(user_id) do nothing;
  return new;
end $$;
drop trigger if exists nb_auth_user_bootstrap on auth.users;
create trigger nb_auth_user_bootstrap after insert on auth.users
for each row execute procedure public.nb_bootstrap_user();

create or replace function public.nb_accept_offer(p_offer_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare o public.offers%rowtype; r public.marketplace_requests%rowtype; new_order public.orders%rowtype;
begin
  select * into o from public.offers where id=p_offer_id for update;
  if not found then raise exception 'Offer not found'; end if;
  select * into r from public.marketplace_requests where id=o.request_id for update;
  if not found or r.user_id<>p_actor_id then raise exception 'Only the request owner may accept this offer'; end if;
  if r.status<>'open' or o.status<>'pending' then raise exception 'Request or offer is no longer available'; end if;
  insert into public.orders(user_id,request_id,offer_id,provider_id,amount,status)
  values(r.user_id,r.id,o.id,o.user_id,o.amount,'accepted') returning * into new_order;
  update public.offers set status=case when id=o.id then 'accepted' else 'rejected' end where request_id=r.id;
  update public.marketplace_requests set status='matched' where id=r.id;
  insert into public.tracking_events(user_id,order_id,event_title,event_detail,event_status)
  values(r.user_id,new_order.id,'Order created','Offer accepted; fulfilment record opened.','recorded');
  return to_jsonb(new_order);
end $$;

create or replace function public.nb_booking_decision(p_booking_id uuid,p_actor_id uuid,p_status text,p_is_admin boolean default false)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare b public.bookings%rowtype;
begin
  if p_status not in ('confirmed','declined','completed','cancelled') then raise exception 'Invalid booking status'; end if;
  select * into b from public.bookings where id=p_booking_id for update;
  if not found then raise exception 'Booking not found'; end if;
  if not p_is_admin and p_actor_id not in (b.user_id,b.provider_id) then raise exception 'Not permitted'; end if;
  if p_status in ('confirmed','declined') and (b.status<>'pending' or (p_actor_id<>b.provider_id and not p_is_admin)) then raise exception 'Only the provider may decide a pending booking'; end if;
  if p_status='completed' and (b.status<>'confirmed' or (p_actor_id<>b.provider_id and not p_is_admin)) then raise exception 'Only the provider may complete a confirmed booking'; end if;
  if p_status='cancelled' and (b.status not in ('pending','confirmed') or (p_actor_id<>b.user_id and not p_is_admin)) then raise exception 'Only the customer may cancel an open booking'; end if;
  update public.bookings set status=p_status where id=b.id returning * into b;
  insert into public.tracking_events(user_id,booking_id,event_title,event_detail,event_status)
  values(p_actor_id,b.id,'Booking status changed',p_status,'recorded');
  return to_jsonb(b);
end $$;

create or replace function public.nb_create_arena_purchase_intent(p_experience_id uuid,p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare e public.arena_experiences%rowtype; p public.profiles%rowtype; purchase public.arena_purchases%rowtype;
begin
  select * into p from public.profiles where id=p_actor_id;
  if not found or p.membership_status<>'pro' or not exists (select 1 from public.subscriptions s where s.user_id=p_actor_id and s.plan='pro' and s.status='active' and s.ends_at>now()) then raise exception 'Active, unexpired Pro membership is required for paid Arena experiences'; end if;
  select * into e from public.arena_experiences where id=p_experience_id and status='published';
  if not found then raise exception 'Published experience not found'; end if;
  if e.user_id=p_actor_id then raise exception 'You cannot purchase your own experience'; end if;
  if e.price<=0 then raise exception 'This experience does not require a paid purchase'; end if;
  insert into public.arena_purchases(user_id,experience_id,amount,status)
  values(p_actor_id,e.id,e.price,'awaiting_payment') returning * into purchase;
  return to_jsonb(purchase);
end $$;

create index if not exists idx_requests_owner_created on public.marketplace_requests(user_id,created_at desc);
create index if not exists idx_offers_request_created on public.offers(request_id,created_at desc);
create index if not exists idx_bookings_provider_status on public.bookings(provider_id,status,created_at desc);
create index if not exists idx_orders_customer_created on public.orders(user_id,created_at desc);
create index if not exists idx_ledger_owner_created on public.wallet_ledger(user_id,created_at desc);
create index if not exists idx_arena_experience_status on public.arena_experiences(status,created_at desc);
create index if not exists idx_tracking_order_created on public.tracking_events(order_id,occurred_at desc);
create index if not exists idx_tracking_booking_created on public.tracking_events(booking_id,occurred_at desc);

-- Prevent direct client manipulation of money records. Service-role backend writes only after
-- verified payment-provider callbacks; no public INSERT/UPDATE policies are granted.
revoke all on public.wallet_ledger from anon, authenticated;
revoke all on public.wallet_accounts from anon, authenticated;
revoke all on public.audit_logs from anon, authenticated;
revoke all on public.payment_events from anon, authenticated;
revoke all on function public.nb_accept_offer(uuid,uuid) from public, anon, authenticated;
revoke all on function public.nb_booking_decision(uuid,uuid,text,boolean) from public, anon, authenticated;
revoke all on function public.nb_create_arena_purchase_intent(uuid,uuid) from public, anon, authenticated;
grant execute on function public.nb_accept_offer(uuid,uuid) to service_role;
grant execute on function public.nb_booking_decision(uuid,uuid,text,boolean) to service_role;
grant execute on function public.nb_create_arena_purchase_intent(uuid,uuid) to service_role;

create index if not exists idx_payment_events_created on public.payment_events(created_at desc);
revoke all on public.payment_events from anon, authenticated;

-- Atomic payout reservation. A user cannot request more than confirmed ledger funds
-- after existing pending/approved payout reservations are deducted.
create or replace function public.nb_request_payout(p_user_id uuid,p_amount numeric,p_destination text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare confirmed_balance numeric(14,2); reserved_balance numeric(14,2); created public.payout_requests%rowtype;
begin
  if p_amount is null or p_amount<=0 then raise exception 'Payout amount must be greater than zero'; end if;
  if coalesce(trim(p_destination),'')='' then raise exception 'Payout destination is required'; end if;
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));
  select coalesce(sum(case when entry_type in ('credit','earning','refund') then amount else -amount end),0)
    into confirmed_balance from public.wallet_ledger where user_id=p_user_id and status='confirmed';
  select coalesce(sum(amount),0) into reserved_balance from public.payout_requests
    where user_id=p_user_id and status in ('pending_review','approved');
  if p_amount>confirmed_balance-reserved_balance then raise exception 'Insufficient confirmed available balance'; end if;
  insert into public.payout_requests(user_id,amount,destination_label,status)
    values(p_user_id,p_amount,left(trim(p_destination),160),'pending_review') returning * into created;
  return to_jsonb(created);
end $$;

-- Privileged RPCs are called only by the authenticated application backend using its
-- service-role connection. Browser clients must never be able to supply another actor ID.
revoke execute on function public.nb_accept_offer(uuid,uuid) from public, anon, authenticated;
revoke execute on function public.nb_booking_decision(uuid,uuid,text,boolean) from public, anon, authenticated;
revoke execute on function public.nb_create_arena_purchase_intent(uuid,uuid) from public, anon, authenticated;
revoke execute on function public.nb_request_payout(uuid,numeric,text) from public, anon, authenticated;
grant execute on function public.nb_accept_offer(uuid,uuid) to service_role;
grant execute on function public.nb_booking_decision(uuid,uuid,text,boolean) to service_role;
grant execute on function public.nb_create_arena_purchase_intent(uuid,uuid) to service_role;
grant execute on function public.nb_request_payout(uuid,numeric,text) to service_role;

alter table public.logistics_webhook_events enable row level security;
revoke all on public.logistics_webhook_events from anon, authenticated;
create index if not exists idx_logistics_events_created on public.logistics_webhook_events(created_at desc);

-- Prevent self-promotion or self-assignment of paid membership through direct
-- Supabase table updates. Profile editing is limited to these harmless fields.
revoke update on public.profiles from anon, authenticated;
grant update(display_name,phone) on public.profiles to authenticated;

alter table public.project_members add column if not exists created_at timestamptz not null default now();

alter table public.add_on_purchases add column if not exists ends_at timestamptz;
alter table public.add_on_purchases add column if not exists used_at timestamptz;

create or replace function public.nb_create_promotion_campaign(
  p_user_id uuid,p_title text,p_budget numeric,p_starts_at timestamptz default null,p_ends_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path=public
as $$
declare addon public.add_on_purchases%rowtype; campaign public.promotion_campaigns%rowtype;
begin
  if coalesce(trim(p_title),'')='' then raise exception 'Campaign title is required'; end if;
  if p_budget is not null and p_budget<=0 then raise exception 'Campaign budget must be greater than zero'; end if;
  perform pg_advisory_xact_lock(hashtext(p_user_id::text));
  select * into addon from public.add_on_purchases where user_id=p_user_id and add_on_type='promotion_campaign'
    and status='paid' and used_at is null order by created_at asc limit 1 for update;
  if not found then raise exception 'A paid, unused promotion campaign add-on is required'; end if;
  insert into public.promotion_campaigns(user_id,title,budget,starts_at,ends_at,status)
    values(p_user_id,left(trim(p_title),160),p_budget,p_starts_at,p_ends_at,'draft') returning * into campaign;
  update public.add_on_purchases set used_at=now() where id=addon.id;
  return to_jsonb(campaign);
end $$;
revoke execute on function public.nb_create_promotion_campaign(uuid,text,numeric,timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.nb_create_promotion_campaign(uuid,text,numeric,timestamptz,timestamptz) to service_role;

-- Atomically finalize a reviewed payout and write its debit ledger entry.
create or replace function public.nb_complete_payout(p_payout_id uuid,p_provider_reference text)
returns jsonb language plpgsql security definer set search_path=public
as $$
declare payout public.payout_requests%rowtype;
begin
  select * into payout from public.payout_requests where id=p_payout_id for update;
  if not found then raise exception 'Payout request not found'; end if;
  if payout.status='paid' then return to_jsonb(payout); end if;
  if payout.status<>'approved' then raise exception 'Payout must be approved before settlement'; end if;
  update public.payout_requests set status='paid' where id=payout.id returning * into payout;
  insert into public.wallet_ledger(user_id,entry_type,amount,currency,reference,description,status)
    values(payout.user_id,'payout',payout.amount,'NGN',left(coalesce(p_provider_reference,''),160),'Payout confirmed by signed provider callback','confirmed');
  return to_jsonb(payout);
end $$;
revoke execute on function public.nb_complete_payout(uuid,text) from public, anon, authenticated;
grant execute on function public.nb_complete_payout(uuid,text) to service_role;
