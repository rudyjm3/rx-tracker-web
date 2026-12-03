-- RxTracker schema for Supabase (Postgres)
-- Run this in the Supabase dashboard's SQL Editor (Project → SQL Editor → New query)
-- before using auth/data features of the app. Supabase Auth manages its own
-- auth.users table separately — this schema only adds the app's own tables.

create extension if not exists "uuid-ossp";

-- ─────────────────────────────────────────
-- FAMILY PROFILES
-- ─────────────────────────────────────────
create table if not exists family_profiles (
  id               uuid primary key default uuid_generate_v4(),
  user_id          uuid not null references auth.users(id) on delete cascade,
  display_name     text not null,
  first_name       text,
  last_name        text,
  avatar_color     text,
  relationship     text,
  birth_year       int,
  birth_date       date,
  height_value     numeric(5,2),
  height_unit      text,
  weight_value     numeric(6,2),
  weight_unit      text,
  height_updated_at timestamptz,
  weight_updated_at timestamptz,
  profile_picture  text,
  created_at       timestamptz default now()
);

-- ─────────────────────────────────────────
-- USER PROFILES (owner's own extended profile info)
-- One row per auth user, created lazily on first save. family_profiles
-- already covers family members' equivalent fields; this is the owner's
-- own counterpart, since auth.users can't be extended with app columns.
-- ─────────────────────────────────────────
create table if not exists user_profiles (
  user_id          uuid primary key references auth.users(id) on delete cascade,
  display_name     text,
  first_name       text,
  last_name        text,
  birth_date       date,
  height_value     numeric(5,2),
  height_unit      text,
  weight_value     numeric(6,2),
  weight_unit      text,
  height_updated_at timestamptz,
  weight_updated_at timestamptz,
  profile_picture  text,
  updated_at       timestamptz default now()
);

-- ─────────────────────────────────────────
-- MEDICATIONS
-- ─────────────────────────────────────────
create table if not exists medications (
  id                      uuid primary key default uuid_generate_v4(),
  user_id                 uuid not null references auth.users(id) on delete cascade,
  -- cascade, not set null: profile_id null means "the account owner" in
  -- the app, so removing a family member must remove their medications
  -- (and everything that cascades from a medication row) rather than
  -- silently reassigning them to the owner.
  profile_id              uuid references family_profiles(id) on delete cascade,
  name                    text not null,
  dose                    text not null default '',
  dose_amount             numeric(10,3),
  dose_unit               text,
  dose_form               text,
  instructions            text not null default '',
  schedule_mode           text not null default 'fixed_times'
                            check (schedule_mode in ('fixed_times','interval')),
  interval_hours          smallint,
  first_dose_time         time,
  as_needed               boolean not null default false,
  medication_type         text not null default 'prescription'
                            check (medication_type in ('prescription','otc','supplement')),
  inventory_type          text not null default 'pills',
  inventory_unit          text not null default 'tablets',
  starting_quantity       numeric(10,3),
  current_quantity        numeric(10,3),
  quantity_per_dose       numeric(10,3) not null default 1,
  low_supply_threshold    int not null default 5,
  track_dose_feedback     boolean not null default false,
  feedback_type           text not null default 'none'
                            check (feedback_type in ('none','pain','mood','both')),
  start_date              date,
  end_date                date,
  active                  boolean not null default true,
  setup_status            text not null default 'active'
                            check (setup_status in ('draft','ready','active')),
  dashboard_enabled       boolean not null default true,
  reminders_enabled       boolean not null default true,
  adherence_enabled       boolean not null default true,
  inventory_enabled       boolean not null default false,
  -- Exact DailyMed SPL document (openFDA NDC spl_set_id) matching this
  -- medication's strength, chosen via the name autocomplete. Nullable.
  dailymed_setid          text,
  -- Set when this medication was started for a new bottle/strength of the
  -- one it replaces (see check_medication_replaces and the migration
  -- 20261204010000_medication_replaces_link). Nullable.
  replaces_medication_id  uuid references medications(id) on delete set null,
  next_refill_date        date,
  sort_order              smallint not null default 0,
  created_at              timestamptz default now(),
  updated_at              timestamptz default now()
);

-- ─────────────────────────────────────────
-- MEDICATION SCHEDULE TIMES
-- ─────────────────────────────────────────
create table if not exists medication_schedule_times (
  id                uuid primary key default uuid_generate_v4(),
  medication_id     uuid not null references medications(id) on delete cascade,
  reminder_time     time not null,
  quantity_per_dose numeric(10,3),
  created_at        timestamptz default now(),
  unique (medication_id, reminder_time)
);
-- group_id is added by ALTER TABLE further down, once medication_groups
-- exists (see MEDICATION GROUP SCHEDULE SYNC below) -- it references that
-- table, which isn't defined until later in this file.

-- ─────────────────────────────────────────
-- DOSE LOGS
-- ─────────────────────────────────────────
create table if not exists dose_logs (
  id                  uuid primary key default uuid_generate_v4(),
  medication_id       uuid not null references medications(id) on delete cascade,
  scheduled_for_date  date not null,
  scheduled_time      time not null,
  status              text not null default 'taken'
                        check (status in ('taken','skipped','missed')),
  note                text not null default '',
  pain_level          smallint check (pain_level between 1 and 10),
  mood_level          smallint check (mood_level between 1 and 10),
  deducted_quantity   numeric(10,3),
  taken_at            timestamptz default now(),
  feedback_edited_at  timestamptz,
  created_at          timestamptz default now(),
  unique (medication_id, scheduled_for_date, scheduled_time)
);

-- ─────────────────────────────────────────
-- DOSE POSTPONES (snooze)
-- ─────────────────────────────────────────
create table if not exists dose_postpones (
  id                  uuid primary key default uuid_generate_v4(),
  medication_id       uuid not null references medications(id) on delete cascade,
  scheduled_for_date  date not null,
  scheduled_time      time not null,
  postponed_until     timestamptz not null,
  resolved_at         timestamptz,
  created_at          timestamptz default now(),
  unique (medication_id, scheduled_for_date, scheduled_time)
);

-- ─────────────────────────────────────────
-- MEDICATION REFILLS
-- ─────────────────────────────────────────
create table if not exists medication_refills (
  id             uuid primary key default uuid_generate_v4(),
  medication_id  uuid not null references medications(id) on delete cascade,
  refill_date    date not null,
  amount         numeric(10,3) not null,
  pills_on_hand  numeric(10,3) not null,
  note           text not null default '',
  entry_type     text not null default 'refill',
  started_using_at  timestamptz,
  carryover_quantity numeric(10,3) not null default 0,
  created_at     timestamptz default now()
);

-- ─────────────────────────────────────────
-- INVENTORY TRANSACTIONS (ledger)
-- ─────────────────────────────────────────
create table if not exists inventory_transactions (
  id               uuid primary key default uuid_generate_v4(),
  medication_id    uuid not null references medications(id) on delete cascade,
  dose_log_id      uuid references dose_logs(id),
  refill_id        uuid references medication_refills(id),
  transaction_type text not null,
  quantity_delta   numeric(10,3) not null,
  balance_after    numeric(10,3) not null,
  effective_at     timestamptz not null,
  count_method     text,
  note             text not null default '',
  created_at       timestamptz default now()
);

-- ─────────────────────────────────────────
-- SIDE EFFECTS
-- ─────────────────────────────────────────
create table if not exists side_effects (
  id            uuid primary key default uuid_generate_v4(),
  medication_id uuid not null references medications(id) on delete cascade,
  occurred_date date not null,
  description   text not null,
  severity      text not null default 'mild'
                  check (severity in ('mild','moderate','severe')),
  note          text not null default '',
  created_at    timestamptz default now()
);

-- ─────────────────────────────────────────
-- DOSE CHANGE HISTORY
-- ─────────────────────────────────────────
create table if not exists medication_dose_changes (
  id              uuid primary key default uuid_generate_v4(),
  medication_id   uuid not null references medications(id) on delete cascade,
  changed_at      timestamptz not null default now(),
  old_dose_amount numeric(10,3),
  old_dose_unit   text not null default '',
  new_dose_amount numeric(10,3),
  new_dose_unit   text not null default '',
  comment         text not null default '',
  created_at      timestamptz default now()
);

-- ─────────────────────────────────────────
-- MEDICATION STATUS EVENTS (discontinue / resume)
-- ─────────────────────────────────────────
create table if not exists medication_status_events (
  id            uuid primary key default uuid_generate_v4(),
  medication_id uuid not null references medications(id) on delete cascade,
  event         text not null,
  event_at      timestamptz not null default now(),
  reason        text not null default '',
  comment       text not null default '',
  created_at    timestamptz default now()
);

-- ─────────────────────────────────────────
-- MEDICATION GROUPS (take-together clusters)
-- ─────────────────────────────────────────
create table if not exists medication_groups (
  id             uuid primary key default uuid_generate_v4(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  profile_id     uuid references family_profiles(id) on delete cascade,
  name           text not null,
  scheduled_time time not null,
  active         boolean not null default true,
  sort_order     smallint not null default 0,
  created_at     timestamptz default now(),
  updated_at     timestamptz default now()
);

create table if not exists medication_group_members (
  group_id          uuid not null references medication_groups(id) on delete cascade,
  medication_id     uuid not null references medications(id) on delete cascade,
  sort_order        smallint not null default 0,
  quantity_per_dose numeric(10,3),
  primary key (group_id, medication_id)
);

-- ─────────────────────────────────────────
-- MEDICATION NOTES
-- ─────────────────────────────────────────
create table if not exists medication_notes (
  id            uuid primary key default uuid_generate_v4(),
  medication_id uuid not null references medications(id) on delete cascade,
  note          text not null,
  created_at    timestamptz default now(),
  updated_at    timestamptz default now()
);

-- ─────────────────────────────────────────
-- MEDICATION DRAFTS (wizard in-progress saves)
-- ─────────────────────────────────────────
create table if not exists medication_drafts (
  id             uuid primary key default uuid_generate_v4(),
  user_id        uuid not null references auth.users(id) on delete cascade,
  profile_id     uuid references family_profiles(id) on delete cascade,
  form_data      text not null,
  current_step   smallint not null default 1,
  furthest_step  smallint not null default 1,
  created_at     timestamptz default now(),
  updated_at     timestamptz default now()
);

-- ─────────────────────────────────────────
-- STANDALONE PAIN / MOOD LOGS
-- medication_id is nullable — supports independent logs not tied to any medication
-- ─────────────────────────────────────────
create table if not exists standalone_pain_mood_logs (
  id            uuid primary key default uuid_generate_v4(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  medication_id uuid references medications(id) on delete cascade,
  profile_id    uuid references family_profiles(id) on delete cascade,
  log_type      text not null check (log_type in ('pain','mood','both')),
  pain_level    smallint check (pain_level between 1 and 10),
  mood_level    smallint check (mood_level between 1 and 10),
  note          text not null default '',
  tags          text not null default '',
  logged_at     timestamptz default now(),
  updated_at    timestamptz
);

-- ─────────────────────────────────────────
-- MOOD TAGS
-- ─────────────────────────────────────────
create table if not exists mood_tags (
  id          uuid primary key default uuid_generate_v4(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null,
  always_show boolean not null default true,
  sort_order  int not null default 0,
  created_at  timestamptz default now(),
  unique (user_id, name)
);

-- ─────────────────────────────────────────
-- SIDE EFFECT TAGS
-- ─────────────────────────────────────────
create table if not exists side_effect_tags (
  id          uuid primary key default uuid_generate_v4(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  name        text not null,
  always_show boolean not null default true,
  sort_order  int not null default 0,
  created_at  timestamptz default now(),
  unique (user_id, name)
);

-- ─────────────────────────────────────────
-- ALLERGY CATALOG + PROFILE ALLERGIES
-- ─────────────────────────────────────────
create table if not exists allergy_catalog (
  id             uuid primary key default uuid_generate_v4(),
  owner_user_id  uuid references auth.users(id) on delete cascade,
  -- NULL = global system allergy visible to all users
  name           text not null,
  created_at     timestamptz default now(),
  unique (name, owner_user_id)
);

-- `unique (name, owner_user_id)` doesn't stop duplicate global rows on
-- re-run: Postgres treats every NULL owner_user_id as distinct, so the
-- composite constraint never fires for them. A partial unique index on
-- just the global rows closes that gap and gives `on conflict` something
-- to target below.
create unique index if not exists allergy_catalog_global_name_uidx
  on allergy_catalog (name) where owner_user_id is null;

-- Seed common system allergies (owner_user_id NULL = global)
insert into allergy_catalog (owner_user_id, name) values
  (null, 'Penicillin'), (null, 'Sulfa Drugs'), (null, 'Aspirin/NSAIDs'),
  (null, 'Codeine/Opioids'), (null, 'Iodine/Contrast Dye'), (null, 'Latex'),
  (null, 'Peanuts'), (null, 'Tree Nuts'), (null, 'Shellfish'),
  (null, 'Eggs'), (null, 'Milk/Dairy'), (null, 'Soy'), (null, 'Wheat/Gluten'),
  (null, 'Pollen'), (null, 'Pet Dander (Cat/Dog)'), (null, 'Bee/Insect Stings')
on conflict (name) where owner_user_id is null do nothing;

create table if not exists profile_allergies (
  id                  uuid primary key default uuid_generate_v4(),
  owner_user_id       uuid not null references auth.users(id) on delete cascade,
  profile_id          uuid references family_profiles(id) on delete cascade,
  allergy_catalog_id  uuid not null references allergy_catalog(id) on delete cascade,
  allergy_type        text not null default 'allergy',
  life_threatening    boolean not null default false,
  severity            text,
  category            text,
  notes               text,
  is_active           boolean not null default true,
  created_at          timestamptz default now(),
  unique (owner_user_id, profile_id, allergy_catalog_id)
);

-- `unique (owner_user_id, profile_id, allergy_catalog_id)` above has the
-- same gap as allergy_catalog_global_name_uidx above it: Postgres treats
-- every NULL profile_id as distinct, so the composite constraint never
-- fires for the owner's own allergies (profile_id IS NULL) — only for
-- family members'. A partial unique index on just the owner-level rows
-- closes that gap the same way.
create unique index if not exists profile_allergies_owner_catalog_uidx
  on profile_allergies (owner_user_id, allergy_catalog_id) where profile_id is null;

-- ─────────────────────────────────────────
-- APP SETTINGS (per-user key-value store)
-- ─────────────────────────────────────────
create table if not exists app_settings (
  user_id       uuid not null references auth.users(id) on delete cascade,
  setting_key   text not null,
  setting_value text not null,
  updated_at    timestamptz default now(),
  primary key (user_id, setting_key)
);

-- ─────────────────────────────────────────
-- PUSH SUBSCRIPTIONS (Expo push tokens)
-- ─────────────────────────────────────────
create table if not exists push_subscriptions (
  id          uuid primary key default uuid_generate_v4(),
  user_id     uuid not null references auth.users(id) on delete cascade,
  expo_token  text not null unique,
  device_name text not null default '',
  created_at  timestamptz default now(),
  updated_at  timestamptz default now()
);

-- ─────────────────────────────────────────
-- USER NOTIFICATIONS (in-app low-stock alerts)
-- ─────────────────────────────────────────
create table if not exists user_notifications (
  id            uuid primary key default uuid_generate_v4(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  medication_id uuid not null references medications(id) on delete cascade,
  type          text not null
                  check (type in ('low_stock','critical_stock','out_of_stock')),
  is_read       boolean not null default false,
  is_dismissed  boolean not null default false,
  created_at    timestamptz default now()
);

-- ─────────────────────────────────────────
-- LOW-SUPPLY REMINDER DISMISSALS
-- Dismissing a low-supply reminder (dashboard banner or notification
-- bell) hides it for the rest of that local calendar day, account-wide:
-- the row is keyed on the medication, not the device, so dismissing on
-- one device hides it on every other device too. There is deliberately
-- no expiry job — the apps only read rows whose dismissed_date is
-- today's local date, so a still-low medication reappears by itself the
-- next day.
-- ─────────────────────────────────────────
create table if not exists low_supply_dismissals (
  id             uuid primary key default uuid_generate_v4(),
  user_id        uuid not null default auth.uid() references auth.users(id) on delete cascade,
  medication_id  uuid not null references medications(id) on delete cascade,
  dismissed_date date not null,
  created_at     timestamptz not null default now(),
  unique (medication_id, dismissed_date)
);

-- ─────────────────────────────────────────
-- ONBOARDING STATUS
-- ─────────────────────────────────────────
create table if not exists profile_onboarding (
  id           uuid primary key default uuid_generate_v4(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  profile_id   uuid references family_profiles(id) on delete cascade,
  status       text not null default 'not_started'
                 check (status in ('not_started','in_progress','completed','skipped')),
  current_step text not null default 'medications',
  started_at   timestamptz default now(),
  completed_at timestamptz,
  -- nulls not distinct: profile_id is NULL for the account owner, and
  -- Postgres's default UNIQUE treats every NULL as distinct from every
  -- other NULL — without this, two concurrent first-writes for the owner
  -- (double-click, two tabs) could both insert a row instead of the
  -- second one conflicting into an update.
  unique nulls not distinct (user_id, profile_id)
);

-- ─────────────────────────────────────────
-- AVATARS STORAGE BUCKET (step 8 — Profile & Family)
-- Public bucket so getPublicUrl() works directly for <img> tags. Both the
-- owner's own picture and every family member's picture upload under the
-- owner's own uid folder ({userId}/{randomId}.{ext}), since family
-- profiles have no independent storage identity of their own.
-- ─────────────────────────────────────────
insert into storage.buckets (id, name, public)
values ('avatars', 'avatars', true)
on conflict (id) do nothing;

-- ─────────────────────────────────────────
-- ROW LEVEL SECURITY
-- ─────────────────────────────────────────
alter table user_profiles              enable row level security;
alter table medications               enable row level security;
alter table medication_schedule_times  enable row level security;
alter table dose_logs                  enable row level security;
alter table dose_postpones             enable row level security;
alter table medication_refills         enable row level security;
alter table inventory_transactions     enable row level security;
alter table side_effects               enable row level security;
alter table medication_dose_changes    enable row level security;
alter table medication_status_events   enable row level security;
alter table medication_groups          enable row level security;
alter table medication_group_members   enable row level security;
alter table medication_notes           enable row level security;
alter table medication_drafts          enable row level security;
alter table standalone_pain_mood_logs  enable row level security;
alter table mood_tags                  enable row level security;
alter table side_effect_tags           enable row level security;
alter table allergy_catalog            enable row level security;
alter table profile_allergies          enable row level security;
alter table app_settings               enable row level security;
alter table push_subscriptions         enable row level security;
alter table user_notifications         enable row level security;
alter table low_supply_dismissals      enable row level security;
alter table family_profiles            enable row level security;
alter table profile_onboarding         enable row level security;

-- RLS Policies
-- auth.uid() is wrapped in (select ...) throughout: unwrapped, Postgres
-- re-evaluates it once per row instead of once per query, which is a
-- documented RLS performance pitfall at any real row count.
create policy "own medications"
  on medications for all using ((select auth.uid()) = user_id);
create policy "own schedule times"
  on medication_schedule_times for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own dose logs"
  on dose_logs for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own postpones"
  on dose_postpones for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own refills"
  on medication_refills for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own inventory transactions"
  on inventory_transactions for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own side effects"
  on side_effects for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own dose changes"
  on medication_dose_changes for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own status events"
  on medication_status_events for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own groups"
  on medication_groups for all using ((select auth.uid()) = user_id);
create policy "own group members"
  on medication_group_members for all
  using (group_id in (select id from medication_groups where user_id = (select auth.uid())));
create policy "own notes"
  on medication_notes for all
  using (medication_id in (select id from medications where user_id = (select auth.uid())));
create policy "own drafts"
  on medication_drafts for all using ((select auth.uid()) = user_id);
create policy "own pain mood logs"
  on standalone_pain_mood_logs for all using ((select auth.uid()) = user_id);
create policy "own mood tags"
  on mood_tags for all using ((select auth.uid()) = user_id);
create policy "own side effect tags"
  on side_effect_tags for all using ((select auth.uid()) = user_id);
create policy "read allergy catalog"
  on allergy_catalog for select using (owner_user_id is null or owner_user_id = (select auth.uid()));
-- Split into the three write actions (not "for all", which would
-- duplicate "read allergy catalog"'s SELECT coverage and force both
-- permissive policies to run on every read) — Postgres policies can't
-- list multiple commands in one FOR clause, so this is three policies.
create policy "manage own allergy catalog entries insert"
  on allergy_catalog for insert
  with check (owner_user_id = (select auth.uid()));
create policy "manage own allergy catalog entries update"
  on allergy_catalog for update
  using (owner_user_id = (select auth.uid()))
  with check (owner_user_id = (select auth.uid()));
create policy "manage own allergy catalog entries delete"
  on allergy_catalog for delete
  using (owner_user_id = (select auth.uid()));
create policy "own profile allergies"
  on profile_allergies for all using ((select auth.uid()) = owner_user_id);
create policy "own settings"
  on app_settings for all using ((select auth.uid()) = user_id);
create policy "own push subscriptions"
  on push_subscriptions for all using ((select auth.uid()) = user_id);
create policy "own notifications"
  on user_notifications for all using ((select auth.uid()) = user_id);
create policy "own low supply dismissals"
  on low_supply_dismissals for all
  using ((select auth.uid()) = user_id)
  with check (
    (select auth.uid()) = user_id
    and medication_id in (select id from medications where user_id = (select auth.uid()))
  );
create policy "own family profiles"
  on family_profiles for all using ((select auth.uid()) = user_id);
create policy "own onboarding"
  on profile_onboarding for all using ((select auth.uid()) = user_id);
create policy "own user profile"
  on user_profiles for all using ((select auth.uid()) = user_id);

-- Avatars storage bucket policies (step 8) — public read, writes scoped
-- to the caller's own uid folder within the bucket.
create policy "public read avatars"
  on storage.objects for select
  using (bucket_id = 'avatars');
create policy "manage own avatar files insert"
  on storage.objects for insert
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "manage own avatar files update"
  on storage.objects for update
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
create policy "manage own avatar files delete"
  on storage.objects for delete
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

-- ─────────────────────────────────────────
-- INDEXES
-- Covering indexes for every foreign key — without these, RLS policies
-- and joins that filter through them (which is most of this app's
-- query patterns) fall back to sequential scans as tables grow.
-- ─────────────────────────────────────────
create index if not exists idx_allergy_catalog_owner_user_id on allergy_catalog(owner_user_id);
create index if not exists idx_family_profiles_user_id on family_profiles(user_id);
create index if not exists idx_inventory_transactions_dose_log_id on inventory_transactions(dose_log_id);
create index if not exists idx_inventory_transactions_medication_id on inventory_transactions(medication_id);
create index if not exists idx_inventory_transactions_refill_id on inventory_transactions(refill_id);
create index if not exists idx_medication_dose_changes_medication_id on medication_dose_changes(medication_id);
create index if not exists idx_medication_drafts_profile_id on medication_drafts(profile_id);
create index if not exists idx_medication_drafts_user_id on medication_drafts(user_id);
create index if not exists idx_medication_group_members_medication_id on medication_group_members(medication_id);
create index if not exists idx_medication_groups_profile_id on medication_groups(profile_id);
create index if not exists idx_medication_groups_user_id on medication_groups(user_id);
create index if not exists idx_medication_notes_medication_id on medication_notes(medication_id);
create index if not exists idx_medication_refills_medication_id on medication_refills(medication_id);
create index if not exists idx_medication_status_events_medication_id on medication_status_events(medication_id);
create index if not exists idx_medications_profile_id on medications(profile_id);
create index if not exists idx_medications_user_id on medications(user_id);
create index if not exists idx_medications_replaces_medication_id
  on medications(replaces_medication_id)
  where replaces_medication_id is not null;
create index if not exists idx_profile_allergies_allergy_catalog_id on profile_allergies(allergy_catalog_id);
create index if not exists idx_profile_allergies_profile_id on profile_allergies(profile_id);
create index if not exists idx_profile_onboarding_profile_id on profile_onboarding(profile_id);
create index if not exists idx_push_subscriptions_user_id on push_subscriptions(user_id);
create index if not exists idx_side_effects_medication_id on side_effects(medication_id);
create index if not exists idx_standalone_pain_mood_logs_medication_id on standalone_pain_mood_logs(medication_id);
create index if not exists idx_standalone_pain_mood_logs_profile_id on standalone_pain_mood_logs(profile_id);
create index if not exists idx_standalone_pain_mood_logs_user_id on standalone_pain_mood_logs(user_id);
create index if not exists idx_user_notifications_medication_id on user_notifications(medication_id);
create index if not exists idx_low_supply_dismissals_user_date on low_supply_dismissals(user_id, dismissed_date);
create index if not exists idx_user_notifications_user_id on user_notifications(user_id);

-- ─────────────────────────────────────────
-- PRESCRIBED DOSE UPDATE RPC
-- Keeps the medication dose update and its audit row in the same
-- transaction so a partial client-side failure can't change the dose
-- without recording history.
-- ─────────────────────────────────────────
-- p_changed_at (optional) backdates the change; see migrations/20261204000000_dated_status_and_dose_changes.sql.
create or replace function update_prescribed_dose(
  p_medication_id uuid,
  p_dose_amount numeric,
  p_dose_unit text,
  p_comment text default '',
  p_changed_at timestamptz default null
)
returns boolean
language plpgsql
as $$
declare
  v_existing medications%rowtype;
  v_old_dose_unit text;
  v_new_dose_unit text;
  v_at timestamptz := coalesce(p_changed_at, now());
  v_latest timestamptz;
begin
  select *
    into v_existing
    from medications
   where id = p_medication_id
   for update;

  if not found then
    raise exception 'Medication not found';
  end if;

  v_old_dose_unit := coalesce(trim(v_existing.dose_unit), '');
  v_new_dose_unit := coalesce(trim(p_dose_unit), '');

  if v_existing.dose_amount is not distinct from p_dose_amount
     and v_old_dose_unit = v_new_dose_unit then
    return false;
  end if;

  if v_at > now() + interval '5 minutes' then
    raise exception 'The date cannot be in the future';
  end if;

  select max(changed_at) into v_latest
    from medication_dose_changes
   where medication_id = p_medication_id;

  if v_latest is not null and v_at < v_latest then
    raise exception 'The date cannot be before the previous dose change (%)',
      to_char(v_latest, 'YYYY-MM-DD');
  end if;

  update medications
     set dose = concat_ws(' ', p_dose_amount, nullif(v_new_dose_unit, ''), nullif(dose_form, '')),
         dose_amount = p_dose_amount,
         dose_unit = nullif(v_new_dose_unit, ''),
         -- The saved DailyMed SPL was matched to the old strength.
         dailymed_setid = null,
         updated_at = now()
   where id = p_medication_id;

  insert into medication_dose_changes (
    medication_id,
    changed_at,
    old_dose_amount,
    old_dose_unit,
    new_dose_amount,
    new_dose_unit,
    comment
  ) values (
    p_medication_id,
    v_at,
    v_existing.dose_amount,
    v_old_dose_unit,
    p_dose_amount,
    v_new_dose_unit,
    coalesce(p_comment, '')
  );

  return true;
end;
$$;

grant execute on function update_prescribed_dose(uuid, numeric, text, text, timestamptz) to authenticated;

-- ─────────────────────────────────────────
-- Edit the date of an existing dose change / status event.
-- Both lock the medication row first (like log_refill and friends), keep the
-- row between its neighbours so history stays in chronological order (which
-- also keeps medications.active consistent with the latest status event),
-- and refuse future dates.
-- ─────────────────────────────────────────
create or replace function update_dose_change_date(
  p_change_id uuid,
  p_changed_at timestamptz
)
returns void
language plpgsql
as $$
declare
  v_med uuid;
  v_old timestamptz;
  v_prev timestamptz;
  v_next timestamptz;
begin
  if p_changed_at is null then
    raise exception 'A date is required';
  end if;

  select medication_id into v_med
    from medication_dose_changes
   where id = p_change_id;
  if v_med is null then
    raise exception 'Dose change not found';
  end if;

  perform 1 from medications where id = v_med for update;

  -- Re-read under the lock: another call may have changed or removed it.
  select changed_at into v_old
    from medication_dose_changes
   where id = p_change_id;
  if v_old is null then
    raise exception 'Dose change not found';
  end if;

  if p_changed_at > now() + interval '5 minutes' then
    raise exception 'The date cannot be in the future';
  end if;

  select max(changed_at) into v_prev
    from medication_dose_changes
   where medication_id = v_med and id <> p_change_id and (changed_at, id) < (v_old, p_change_id);
  select min(changed_at) into v_next
    from medication_dose_changes
   where medication_id = v_med and id <> p_change_id and (changed_at, id) > (v_old, p_change_id);

  if v_prev is not null and p_changed_at < v_prev then
    raise exception 'The date cannot be before the previous dose change (%)', to_char(v_prev, 'YYYY-MM-DD');
  end if;
  if v_next is not null and p_changed_at > v_next then
    raise exception 'The date cannot be after the next dose change (%)', to_char(v_next, 'YYYY-MM-DD');
  end if;

  update medication_dose_changes set changed_at = p_changed_at where id = p_change_id;
end;
$$;

create or replace function update_status_event_date(
  p_event_id uuid,
  p_event_at timestamptz
)
returns void
language plpgsql
as $$
declare
  v_med uuid;
  v_old timestamptz;
  v_prev timestamptz;
  v_next timestamptz;
begin
  if p_event_at is null then
    raise exception 'A date is required';
  end if;

  select medication_id into v_med
    from medication_status_events
   where id = p_event_id;
  if v_med is null then
    raise exception 'Status event not found';
  end if;

  perform 1 from medications where id = v_med for update;

  select event_at into v_old
    from medication_status_events
   where id = p_event_id;
  if v_old is null then
    raise exception 'Status event not found';
  end if;

  if p_event_at > now() + interval '5 minutes' then
    raise exception 'The date cannot be in the future';
  end if;

  select max(event_at) into v_prev
    from medication_status_events
   where medication_id = v_med and id <> p_event_id and (event_at, id) < (v_old, p_event_id);
  select min(event_at) into v_next
    from medication_status_events
   where medication_id = v_med and id <> p_event_id and (event_at, id) > (v_old, p_event_id);

  if v_prev is not null and p_event_at < v_prev then
    raise exception 'The date cannot be before the previous status change (%)', to_char(v_prev, 'YYYY-MM-DD');
  end if;
  if v_next is not null and p_event_at > v_next then
    raise exception 'The date cannot be after the next status change (%)', to_char(v_next, 'YYYY-MM-DD');
  end if;

  update medication_status_events set event_at = p_event_at where id = p_event_id;
end;
$$;

grant execute on function update_dose_change_date(uuid, timestamptz) to authenticated;
grant execute on function update_status_event_date(uuid, timestamptz) to authenticated;

-- ─────────────────────────────────────────
-- Delete several dose logs in one transaction, restoring inventory for each
-- taken dose exactly like delete_dose_log. Same up-front lock order as
-- edit_dose_logs_batch: dose logs by id, then their medications by id.
-- Returns how many logs were deleted.
-- ─────────────────────────────────────────
create or replace function delete_dose_logs_batch(p_log_ids uuid[])
returns integer
language plpgsql
as $$
declare
  c_max_deletes constant int := 500;
  v_visible int;
  v_id uuid;
begin
  if p_log_ids is null or cardinality(p_log_ids) = 0 then
    return 0;
  end if;

  if cardinality(p_log_ids) > c_max_deletes then
    raise exception 'Too many dose logs to delete at once (max %)', c_max_deletes;
  end if;

  if (select count(distinct id) from unnest(p_log_ids) as id) <> cardinality(p_log_ids) then
    raise exception 'Duplicate log id';
  end if;

  -- RLS filters this to the caller's own rows, so a foreign or missing id
  -- shows up as a short count before anything has been written.
  select count(*) into v_visible from dose_logs where id = any(p_log_ids);
  if v_visible <> cardinality(p_log_ids) then
    raise exception 'Dose log not found';
  end if;

  perform 1 from dose_logs where id = any(p_log_ids) order by id for update;
  perform 1 from medications
   where id in (select medication_id from dose_logs where id = any(p_log_ids))
   order by id for update;

  foreach v_id in array p_log_ids loop
    perform delete_dose_log(v_id);
  end loop;

  return cardinality(p_log_ids);
end;
$$;

grant execute on function delete_dose_logs_batch(uuid[]) to authenticated;

-- ─────────────────────────────────────────
-- ATOMIC MEDICATION UPDATE RPC
-- updateMedication() in both apps' lib/medications.ts previously ran as
-- four separate client-side requests (update medications, maybe insert
-- medication_dose_changes, delete medication_schedule_times, insert
-- medication_schedule_times) with no transaction tying them together —
-- a dropped connection or a constraint violation partway through could
-- leave a medication updated but with its individual schedule times
-- wiped and never replaced. Same pattern as record_dose/edit_dose_log
-- below: security invoker (the default), so the "own medications"/"own
-- schedule times" RLS policies still apply inside it, and `for update`
-- locks the row for the duration.
--
-- p_medication is a JSON object of the medications columns this form can
-- edit (see the field list in the function body) — profile_id may be a
-- JSON null. `dose` is computed here from dose_amount/dose_unit/dose_form
-- (concat_ws, matching update_prescribed_dose above) rather than passed
-- in, so the two clients can't drift on how that string is built.
-- p_schedule_times is a JSON array of {reminder_time, quantity_per_dose}
-- for this medication's individual (non-group) schedule rows; group-owned
-- rows are untouched, matching the existing delete-then-insert scope.
-- ─────────────────────────────────────────
create or replace function update_medication(
  p_medication_id uuid,
  p_medication jsonb,
  p_schedule_times jsonb default '[]'::jsonb
)
returns void
language plpgsql
as $$
declare
  v_existing medications%rowtype;
  v_inventory_enabled boolean;
  v_inventory_just_enabled boolean;
  v_starting_quantity numeric;
  v_current_quantity numeric;
  v_new_dose_amount numeric;
  v_new_dose_unit text;
  v_old_dose_unit text;
begin
  select * into v_existing
    from medications
   where id = p_medication_id
   for update;

  if not found then
    raise exception 'Medication not found';
  end if;

  v_inventory_enabled := coalesce((p_medication->>'inventory_enabled')::boolean, false);
  v_inventory_just_enabled := v_inventory_enabled and not v_existing.inventory_enabled;

  v_starting_quantity := case
    when not v_inventory_enabled then null
    when v_inventory_just_enabled then (p_medication->>'starting_quantity')::numeric
    else v_existing.starting_quantity
  end;

  v_current_quantity := case
    when not v_inventory_enabled then null
    when v_inventory_just_enabled or v_existing.current_quantity is null
      then (p_medication->>'starting_quantity')::numeric
    else v_existing.current_quantity
  end;

  v_new_dose_amount := (p_medication->>'dose_amount')::numeric;
  v_new_dose_unit := coalesce(trim(p_medication->>'dose_unit'), '');
  v_old_dose_unit := coalesce(trim(v_existing.dose_unit), '');

  update medications set
    profile_id = nullif(p_medication->>'profile_id', '')::uuid,
    name = p_medication->>'name',
    dose = concat_ws(' ', v_new_dose_amount, nullif(v_new_dose_unit, ''), nullif(p_medication->>'dose_form', '')),
    dose_amount = v_new_dose_amount,
    dose_unit = nullif(v_new_dose_unit, ''),
    dose_form = nullif(p_medication->>'dose_form', ''),
    instructions = coalesce(p_medication->>'instructions', ''),
    schedule_mode = p_medication->>'schedule_mode',
    interval_hours = (p_medication->>'interval_hours')::smallint,
    first_dose_time = nullif(p_medication->>'first_dose_time', '')::time,
    as_needed = coalesce((p_medication->>'as_needed')::boolean, false),
    medication_type = p_medication->>'medication_type',
    inventory_type = p_medication->>'inventory_type',
    inventory_unit = p_medication->>'inventory_unit',
    starting_quantity = v_starting_quantity,
    current_quantity = v_current_quantity,
    quantity_per_dose = (p_medication->>'quantity_per_dose')::numeric,
    low_supply_threshold = coalesce((p_medication->>'low_supply_threshold')::int, 0),
    track_dose_feedback = coalesce(p_medication->>'feedback_type', 'none') <> 'none',
    feedback_type = coalesce(p_medication->>'feedback_type', 'none'),
    start_date = nullif(p_medication->>'start_date', '')::date,
    end_date = nullif(p_medication->>'end_date', '')::date,
    dashboard_enabled = coalesce((p_medication->>'dashboard_enabled')::boolean, true),
    reminders_enabled = coalesce((p_medication->>'reminders_enabled')::boolean, true),
    adherence_enabled = coalesce((p_medication->>'adherence_enabled')::boolean, true),
    inventory_enabled = v_inventory_enabled,
    -- An omitted key (older clients) keeps the stored match only while the
    -- name and dose it was matched to are unchanged; an explicit JSON null
    -- or '' clears it.
    dailymed_setid = case
      when p_medication ? 'dailymed_setid' then nullif(trim(p_medication->>'dailymed_setid'), '')
      when v_existing.name is not distinct from (p_medication->>'name')
           and v_existing.dose_amount is not distinct from v_new_dose_amount
           and v_old_dose_unit = v_new_dose_unit then v_existing.dailymed_setid
      else null
    end,
    next_refill_date = case
      when p_medication ? 'next_refill_date' then nullif(p_medication->>'next_refill_date', '')::date
      else v_existing.next_refill_date
    end,
    updated_at = now()
  where id = p_medication_id;

  if v_existing.dose_amount is distinct from v_new_dose_amount
     or v_old_dose_unit is distinct from v_new_dose_unit then
    insert into medication_dose_changes (
      medication_id, old_dose_amount, old_dose_unit, new_dose_amount, new_dose_unit
    ) values (
      p_medication_id, v_existing.dose_amount, v_old_dose_unit, v_new_dose_amount, v_new_dose_unit
    );
  end if;

  -- Only this medication's individual (group_id is null) schedule times —
  -- group-owned rows are managed exclusively by the group sync trigger.
  delete from medication_schedule_times
   where medication_id = p_medication_id
     and group_id is null;

  insert into medication_schedule_times (medication_id, reminder_time, quantity_per_dose)
  select p_medication_id,
         (elem->>'reminder_time')::time,
         (elem->>'quantity_per_dose')::numeric
    from jsonb_array_elements(p_schedule_times) as elem;
end;
$$;

grant execute on function update_medication(uuid, jsonb, jsonb) to authenticated;

-- ─────────────────────────────────────────
-- ATOMIC MEDICATION STATUS CHANGE RPC
-- deactivateMedication()/activateMedication() ran as two separate
-- requests (update medications.active, then insert
-- medication_status_events) with nothing tying them together — a
-- dropped connection between them could leave a medication discontinued
-- with no audit event, or (on the resume path) reactivated with the
-- history silently missing. Same pattern as update_medication above:
-- security invoker, `for update` row lock, single transaction.
-- ─────────────────────────────────────────
-- p_event_at (optional) backdates the event; see migrations/20261204000000_dated_status_and_dose_changes.sql.
create or replace function set_medication_status(
  p_medication_id uuid,
  p_active boolean,
  p_event text,
  p_reason text default '',
  p_comment text default '',
  p_event_at timestamptz default null
)
returns void
language plpgsql
as $$
declare
  v_at timestamptz := coalesce(p_event_at, now());
  v_start date;
  v_latest timestamptz;
begin
  select start_date into v_start
    from medications
   where id = p_medication_id
   for update;

  if not found then
    raise exception 'Medication not found';
  end if;

  if v_at > now() + interval '5 minutes' then
    raise exception 'The date cannot be in the future';
  end if;

  -- start_date is a local calendar date; a one-day margin keeps this check
  -- from rejecting a valid local date in any time zone.
  if v_start is not null
     and v_at < ((v_start::timestamp at time zone 'UTC') - interval '1 day') then
    raise exception 'The date cannot be before the medication''s start date';
  end if;

  select max(event_at) into v_latest
    from medication_status_events
   where medication_id = p_medication_id;

  if v_latest is not null and v_at < v_latest then
    raise exception 'The date cannot be before the previous status change (%)',
      to_char(v_latest, 'YYYY-MM-DD');
  end if;

  update medications
     set active = p_active,
         updated_at = now()
   where id = p_medication_id;

  insert into medication_status_events (medication_id, event, event_at, reason, comment)
  values (p_medication_id, p_event, v_at, coalesce(p_reason, ''), coalesce(p_comment, ''));
end;
$$;

grant execute on function set_medication_status(uuid, boolean, text, text, text, timestamptz) to authenticated;

-- ─────────────────────────────────────────
-- ATOMIC MEDICATION CREATE RPC
-- createMedication() in both apps' lib/medications.ts previously ran as
-- two separate client-side requests (insert medications, then insert
-- medication_schedule_times) with no transaction tying them together —
-- a dropped connection between the two could leave a medication created
-- with no schedule times, silently missing from every schedule/dashboard
-- view. Same pattern as update_medication/set_medication_status: security
-- invoker (the default), so the "own medications" RLS policy still
-- applies (insert requires user_id = auth.uid()), single transaction.
--
-- p_medication is a JSON object of the medications columns the wizard
-- sets (see the field list in the function body) — profile_id may be a
-- JSON null. `dose` is computed here from dose_amount/dose_unit/dose_form
-- (concat_ws, matching update_medication above) rather than passed in.
-- p_schedule_times is a JSON array of {reminder_time, quantity_per_dose}
-- for the new medication's individual (non-group) schedule rows.
-- ─────────────────────────────────────────
create or replace function create_medication(
  p_medication jsonb,
  p_schedule_times jsonb default '[]'::jsonb
)
returns medications
language plpgsql
as $$
declare
  v_medication medications%rowtype;
  v_inventory_enabled boolean;
  v_starting_quantity numeric;
  v_dose_amount numeric;
  v_dose_unit text;
begin
  v_inventory_enabled := coalesce((p_medication->>'inventory_enabled')::boolean, false);
  v_starting_quantity := case when v_inventory_enabled then (p_medication->>'starting_quantity')::numeric else null end;
  v_dose_amount := (p_medication->>'dose_amount')::numeric;
  v_dose_unit := nullif(trim(p_medication->>'dose_unit'), '');

  insert into medications (
    user_id, profile_id, name, dose, dose_amount, dose_unit, dose_form,
    instructions, schedule_mode, interval_hours, first_dose_time, as_needed,
    medication_type, inventory_type, inventory_unit, starting_quantity,
    current_quantity, quantity_per_dose, low_supply_threshold,
    track_dose_feedback, feedback_type, start_date, end_date, active,
    setup_status, dashboard_enabled, reminders_enabled, adherence_enabled,
    inventory_enabled, dailymed_setid, next_refill_date
  ) values (
    (select auth.uid()),
    nullif(p_medication->>'profile_id', '')::uuid,
    p_medication->>'name',
    concat_ws(' ', v_dose_amount, v_dose_unit, nullif(p_medication->>'dose_form', '')),
    v_dose_amount,
    v_dose_unit,
    nullif(p_medication->>'dose_form', ''),
    coalesce(p_medication->>'instructions', ''),
    p_medication->>'schedule_mode',
    (p_medication->>'interval_hours')::smallint,
    nullif(p_medication->>'first_dose_time', '')::time,
    coalesce((p_medication->>'as_needed')::boolean, false),
    p_medication->>'medication_type',
    p_medication->>'inventory_type',
    p_medication->>'inventory_unit',
    v_starting_quantity,
    v_starting_quantity,
    (p_medication->>'quantity_per_dose')::numeric,
    coalesce((p_medication->>'low_supply_threshold')::int, 0),
    coalesce(p_medication->>'feedback_type', 'none') <> 'none',
    coalesce(p_medication->>'feedback_type', 'none'),
    nullif(p_medication->>'start_date', '')::date,
    nullif(p_medication->>'end_date', '')::date,
    true,
    'active',
    coalesce((p_medication->>'dashboard_enabled')::boolean, true),
    coalesce((p_medication->>'reminders_enabled')::boolean, true),
    coalesce((p_medication->>'adherence_enabled')::boolean, true),
    v_inventory_enabled,
    nullif(trim(p_medication->>'dailymed_setid'), ''),
    nullif(p_medication->>'next_refill_date', '')::date
  )
  returning * into v_medication;

  insert into medication_schedule_times (medication_id, reminder_time, quantity_per_dose)
  select v_medication.id,
         (elem->>'reminder_time')::time,
         (elem->>'quantity_per_dose')::numeric
    from jsonb_array_elements(p_schedule_times) as elem;

  return v_medication;
end;
$$;

grant execute on function create_medication(jsonb, jsonb) to authenticated;

-- ─────────────────────────────────────────
-- DOSE RECORDING RPC
-- Take/Skip run through this single RPC rather than a client-side
-- read-then-write, so two concurrent calls for the same slot
-- (double-click, two tabs/devices) can't both observe "no existing
-- log" and both deduct inventory for what should be a single dose.
-- The `for update` lock on the medication row serializes concurrent
-- calls for that medication; security invoker (the default) means it
-- runs with the calling user's own privileges, so the "own
-- medications"/"own dose logs" RLS policies still apply inside it.
-- p_pain_level/p_mood_level/p_note capture Take-time feedback for
-- medications with feedback tracking enabled (step 6); like
-- deducted_quantity, they only apply when p_status = 'taken' and reset
-- to null/'' otherwise, since feedback describes how the dose actually
-- taken felt, not a skipped one.
-- ─────────────────────────────────────────
create or replace function record_dose(
  p_medication_id uuid,
  p_scheduled_for_date date,
  p_scheduled_time time,
  p_status text,
  p_quantity_per_dose numeric,
  p_inventory_enabled boolean,
  p_pain_level smallint default null,
  p_mood_level smallint default null,
  p_note text default null
)
returns void
language plpgsql
as $$
declare
  v_existing_status text;
  v_existing_deducted numeric;
begin
  perform 1 from medications where id = p_medication_id for update;

  select status, deducted_quantity
    into v_existing_status, v_existing_deducted
    from dose_logs
   where medication_id = p_medication_id
     and scheduled_for_date = p_scheduled_for_date
     and scheduled_time = p_scheduled_time
   for update;

  if v_existing_status = p_status then
    return; -- already in this state
  end if;

  insert into dose_logs (
    medication_id, scheduled_for_date, scheduled_time, status,
    deducted_quantity, taken_at, pain_level, mood_level, note
  )
  values (
    p_medication_id, p_scheduled_for_date, p_scheduled_time, p_status,
    case when p_status = 'taken' then p_quantity_per_dose else null end,
    case when p_status = 'taken' then now() else null end,
    case when p_status = 'taken' then p_pain_level else null end,
    case when p_status = 'taken' then p_mood_level else null end,
    case when p_status = 'taken' then coalesce(p_note, '') else '' end
  )
  on conflict (medication_id, scheduled_for_date, scheduled_time)
  do update set
    status = excluded.status,
    deducted_quantity = excluded.deducted_quantity,
    taken_at = excluded.taken_at,
    pain_level = excluded.pain_level,
    mood_level = excluded.mood_level,
    note = excluded.note;

  if not p_inventory_enabled then
    return;
  end if;

  if v_existing_status = 'taken' and v_existing_deducted is not null then
    update medications
      set current_quantity = coalesce(current_quantity, 0) + v_existing_deducted,
          updated_at = now()
      where id = p_medication_id;
  end if;

  if p_status = 'taken' then
    update medications
      set current_quantity = coalesce(current_quantity, 0) - p_quantity_per_dose,
          updated_at = now()
      where id = p_medication_id;
  end if;
end;
$$;

grant execute on function record_dose(uuid, date, time, text, numeric, boolean, smallint, smallint, text) to authenticated;

-- ─────────────────────────────────────────
-- Same atomic, row-locked upsert as record_dose, but for logging a
-- specific past taken_at (the Log Past Dose / Missed Dose / Free Log
-- flow) instead of always stamping now(). Always status='taken' — there
-- is no "log a past skip", so unlike record_dose this never branches on
-- p_status. Exists because edit_dose_log requires the row to already
-- exist (it raises if not), so recording an explicit past time for a
-- slot with no log yet needs its own insert-or-update path rather than
-- record_dose (which can create the row, but only at now()) followed by
-- a second edit_dose_log call to correct the timestamp — that two-call
-- sequence isn't atomic and can partially fail.
-- ─────────────────────────────────────────
create or replace function record_dose_at_time(
  p_medication_id uuid,
  p_scheduled_for_date date,
  p_scheduled_time time,
  p_taken_at timestamptz,
  p_quantity_per_dose numeric,
  p_inventory_enabled boolean,
  p_pain_level smallint default null,
  p_mood_level smallint default null,
  p_note text default null
)
returns void
language plpgsql
as $$
declare
  v_existing_status text;
  v_existing_deducted numeric;
begin
  perform 1 from medications where id = p_medication_id for update;

  select status, deducted_quantity
    into v_existing_status, v_existing_deducted
    from dose_logs
   where medication_id = p_medication_id
     and scheduled_for_date = p_scheduled_for_date
     and scheduled_time = p_scheduled_time
   for update;

  insert into dose_logs (
    medication_id, scheduled_for_date, scheduled_time, status,
    deducted_quantity, taken_at, pain_level, mood_level, note,
    feedback_edited_at
  )
  values (
    p_medication_id, p_scheduled_for_date, p_scheduled_time, 'taken',
    p_quantity_per_dose, coalesce(p_taken_at, now()), p_pain_level, p_mood_level,
    coalesce(p_note, ''), now()
  )
  on conflict (medication_id, scheduled_for_date, scheduled_time)
  do update set
    status = 'taken',
    deducted_quantity = excluded.deducted_quantity,
    taken_at = excluded.taken_at,
    pain_level = excluded.pain_level,
    mood_level = excluded.mood_level,
    note = excluded.note,
    feedback_edited_at = now();

  if not p_inventory_enabled then
    return;
  end if;

  if v_existing_status = 'taken' and v_existing_deducted is not null then
    update medications
      set current_quantity = coalesce(current_quantity, 0) + v_existing_deducted,
          updated_at = now()
      where id = p_medication_id;
  end if;

  update medications
    set current_quantity = coalesce(current_quantity, 0) - p_quantity_per_dose,
        updated_at = now()
    where id = p_medication_id;
end;
$$;

grant execute on function record_dose_at_time(uuid, date, time, timestamptz, numeric, boolean, smallint, smallint, text) to authenticated;

-- ─────────────────────────────────────────
-- REFILL / ADJUST RPCs
-- Same row-locked shape as record_dose — a client-side read of
-- current_quantity followed by a later write lets a dose taken (or
-- another refill logged) in between get silently clobbered by a total
-- computed from the stale read. p_pills_on_hand null means the caller
-- left "new total" blank, so the resolved total is derived from
-- whatever current_quantity actually is under the lock, not a value
-- read moments earlier on the client.
-- ─────────────────────────────────────────
create or replace function log_refill(
  p_medication_id uuid,
  p_amount numeric,
  p_pills_on_hand numeric default null,
  p_note text default '',
  p_refill_date date default current_date
)
returns void
language plpgsql
as $$
declare
  v_current numeric;
  v_resolved numeric;
begin
  select current_quantity into v_current
    from medications
   where id = p_medication_id
   for update;

  v_resolved := coalesce(p_pills_on_hand, coalesce(v_current, 0) + p_amount);

  insert into medication_refills (
    medication_id, refill_date, amount, pills_on_hand, note, entry_type
  )
  values (
    p_medication_id, coalesce(p_refill_date, current_date), p_amount, v_resolved, coalesce(p_note, ''), 'refill'
  );

  update medications
    set current_quantity = v_resolved,
        updated_at = now()
    where id = p_medication_id;
end;
$$;

grant execute on function log_refill(uuid, numeric, numeric, text, date) to authenticated;

-- Edit / delete a logged refill. Both lock the medication row (like
-- log_refill) *before* reading the refill's amount, so concurrent edits or
-- deletes serialize and each delta is computed from the committed value.
-- current_quantity and the pills_on_hand snapshots shift by the signed
-- delta (no clamping), so a correction can always be reversed exactly.
create or replace function update_refill(
  p_refill_id uuid,
  p_amount numeric,
  p_refill_date date,
  p_note text default ''
)
returns void
language plpgsql
as $$
declare
  v_med uuid;
  v_old numeric;
  v_created timestamptz;
  v_delta numeric;
begin
  select medication_id into v_med
    from medication_refills
   where id = p_refill_id and entry_type = 'refill';
  if v_med is null then
    raise exception 'Refill not found';
  end if;

  perform 1 from medications where id = v_med for update;

  -- Re-read under the lock: another call may have changed or deleted it.
  select amount, created_at into v_old, v_created
    from medication_refills
   where id = p_refill_id and entry_type = 'refill';
  if v_created is null then
    raise exception 'Refill not found';
  end if;

  v_delta := p_amount - v_old;

  update medication_refills
     set amount = p_amount,
         refill_date = coalesce(p_refill_date, refill_date),
         note = coalesce(p_note, '')
   where id = p_refill_id;

  update medication_refills
     set pills_on_hand = pills_on_hand + v_delta
   where medication_id = v_med and created_at >= v_created;

  update medications
     set current_quantity = coalesce(current_quantity, 0) + v_delta,
         updated_at = now()
   where id = v_med;
end;
$$;

create or replace function delete_refill(p_refill_id uuid)
returns void
language plpgsql
as $$
declare
  v_med uuid;
  v_amount numeric;
  v_created timestamptz;
begin
  select medication_id into v_med
    from medication_refills
   where id = p_refill_id and entry_type = 'refill';
  if v_med is null then
    raise exception 'Refill not found';
  end if;

  perform 1 from medications where id = v_med for update;

  -- Re-read under the lock so a concurrent delete can't deduct twice.
  select amount, created_at into v_amount, v_created
    from medication_refills
   where id = p_refill_id and entry_type = 'refill';
  if v_created is null then
    raise exception 'Refill not found';
  end if;

  update inventory_transactions set refill_id = null where refill_id = p_refill_id;
  delete from medication_refills where id = p_refill_id;

  update medication_refills
     set pills_on_hand = pills_on_hand - v_amount
   where medication_id = v_med and created_at > v_created;

  update medications
     set current_quantity = coalesce(current_quantity, 0) - v_amount,
         updated_at = now()
   where id = v_med;
end;
$$;

grant execute on function update_refill(uuid, numeric, date, text) to authenticated;
grant execute on function delete_refill(uuid) to authenticated;

-- Records a manual "correct current quantity to X" entry — the stored
-- amount is the delta (X minus current_quantity under the lock) so the
-- Refill History view can show a meaningful +/- badge for adjustments.
create or replace function adjust_quantity(
  p_medication_id uuid,
  p_new_quantity numeric,
  p_note text default '',
  p_date date default current_date
)
returns void
language plpgsql
as $$
declare
  v_current numeric;
begin
  select current_quantity into v_current
    from medications
   where id = p_medication_id
   for update;

  insert into medication_refills (
    medication_id, refill_date, amount, pills_on_hand, note, entry_type
  )
  values (
    p_medication_id, coalesce(p_date, current_date), p_new_quantity - coalesce(v_current, 0), p_new_quantity,
    coalesce(p_note, ''), 'adjustment'
  );

  update medications
    set current_quantity = p_new_quantity,
        updated_at = now()
    where id = p_medication_id;
end;
$$;

grant execute on function adjust_quantity(uuid, numeric, text, date) to authenticated;

-- ─────────────────────────────────────────
-- DOSE LOG EDIT/DELETE RPCs (step 7 — History)
-- Same atomic, security-invoker, row-locked shape as record_dose, but
-- keyed by an existing dose_logs row's id rather than the medication's
-- natural (medication_id, date, time) key, since these operate on a
-- log that's already been created (via record_dose or backfill) rather
-- than creating/upserting one.
-- ─────────────────────────────────────────
create or replace function delete_dose_log(p_log_id uuid)
returns void
language plpgsql
as $$
declare
  v_medication_id uuid;
  v_status text;
  v_deducted numeric;
  v_inventory_enabled boolean;
begin
  select dl.medication_id, dl.status, dl.deducted_quantity, m.inventory_enabled
    into v_medication_id, v_status, v_deducted, v_inventory_enabled
    from dose_logs dl
    join medications m on m.id = dl.medication_id
   where dl.id = p_log_id
   for update;

  if v_medication_id is null then
    raise exception 'Dose log not found';
  end if;

  perform 1 from medications where id = v_medication_id for update;

  delete from dose_logs where id = p_log_id;

  if v_status = 'taken' and v_deducted is not null and v_inventory_enabled then
    update medications
      set current_quantity = coalesce(current_quantity, 0) + v_deducted,
          updated_at = now()
      where id = v_medication_id;
  end if;
end;
$$;

grant execute on function delete_dose_log(uuid) to authenticated;

-- p_taken_at/p_pain_level/p_mood_level/p_note/p_quantity_per_dose only
-- apply when p_status = 'taken' (mirrors record_dose); always sets
-- feedback_edited_at, since every call here is by definition an edit of
-- an existing entry, unlike record_dose's initial Take-time capture.
create or replace function edit_dose_log(
  p_log_id uuid,
  p_status text,
  p_taken_at timestamptz,
  p_pain_level smallint default null,
  p_mood_level smallint default null,
  p_note text default null,
  p_quantity_per_dose numeric default null,
  p_inventory_enabled boolean default false
)
returns void
language plpgsql
as $$
declare
  v_medication_id uuid;
  v_old_status text;
  v_old_deducted numeric;
begin
  select medication_id, status, deducted_quantity
    into v_medication_id, v_old_status, v_old_deducted
    from dose_logs
   where id = p_log_id
   for update;

  if v_medication_id is null then
    raise exception 'Dose log not found';
  end if;

  perform 1 from medications where id = v_medication_id for update;

  update dose_logs
    set status = p_status,
        taken_at = case when p_status = 'taken' then coalesce(p_taken_at, now()) else null end,
        deducted_quantity = case when p_status = 'taken' then p_quantity_per_dose else null end,
        pain_level = case when p_status = 'taken' then p_pain_level else null end,
        mood_level = case when p_status = 'taken' then p_mood_level else null end,
        note = case when p_status = 'taken' then coalesce(p_note, '') else '' end,
        feedback_edited_at = now()
   where id = p_log_id;

  if not p_inventory_enabled then
    return;
  end if;

  if v_old_status = 'taken' and v_old_deducted is not null then
    update medications
      set current_quantity = coalesce(current_quantity, 0) + v_old_deducted,
          updated_at = now()
      where id = v_medication_id;
  end if;

  if p_status = 'taken' then
    update medications
      set current_quantity = coalesce(current_quantity, 0) - p_quantity_per_dose,
          updated_at = now()
      where id = v_medication_id;
  end if;
end;
$$;

grant execute on function edit_dose_log(uuid, text, timestamptz, smallint, smallint, text, numeric, boolean) to authenticated;

-- ─────────────────────────────────────────
-- ATOMIC BATCH DOSE LOG EDIT (calendar "Edit all — {Group}")
-- Both apps' group bulk edit used to call edit_dose_log once per member
-- from the client, so a failure partway through left the earlier members
-- already committed (the mobile app tried a best-effort client-side
-- rollback, which could itself fail). This applies the whole batch in one
-- function call — one transaction — so either every row is edited or none
-- are.
--
-- Delegates each row to edit_dose_log so the status/inventory logic lives
-- in exactly one place. Security invoker (the default), like
-- edit_dose_log: the "own dose logs" / "own medications" RLS policies
-- decide what the caller can see and change, so another user's log ids
-- are simply invisible and rejected up front.
--
-- p_edits is a JSON array of objects with the edit_dose_log parameters
-- as keys, minus the p_ prefix: log_id, status, taken_at, pain_level,
-- mood_level, note, quantity_per_dose, inventory_enabled. log_id and
-- status are required; the rest follow edit_dose_log's defaults when
-- omitted or null. An empty array is a no-op. Capped at 100 edits per
-- call; log_ids must be distinct.
-- ─────────────────────────────────────────
create or replace function edit_dose_logs_batch(p_edits jsonb)
returns void
language plpgsql
as $$
declare
  c_max_edits constant int := 100;
  v_ids uuid[];
  v_visible int;
  v_edit jsonb;
begin
  if p_edits is null or jsonb_typeof(p_edits) <> 'array' then
    raise exception 'p_edits must be a JSON array';
  end if;

  if jsonb_array_length(p_edits) = 0 then
    return;
  end if;

  if jsonb_array_length(p_edits) > c_max_edits then
    raise exception 'Too many dose log edits (max %)', c_max_edits;
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_edits) as e
     where jsonb_typeof(e) <> 'object'
        or nullif(e->>'log_id', '') is null
        or nullif(e->>'status', '') is null
  ) then
    raise exception 'Each edit needs a log_id and a status';
  end if;

  select array_agg((e->>'log_id')::uuid)
    into v_ids
    from jsonb_array_elements(p_edits) as e;

  if (select count(distinct id) from unnest(v_ids) as id) <> cardinality(v_ids) then
    raise exception 'Duplicate log_id in edits';
  end if;

  -- RLS filters this to the caller's own rows, so a foreign or missing
  -- id shows up as a short count before anything has been written.
  select count(*) into v_visible from dose_logs where id = any(v_ids);
  if v_visible <> cardinality(v_ids) then
    raise exception 'Dose log not found';
  end if;

  -- Take every row lock up front in one fixed order: all the dose logs by
  -- id, then their medications by id. That is the same dose_log ->
  -- medication order edit_dose_log uses on its own, so overlapping
  -- batches (even for different dates of the same group, whose log ids
  -- sort differently than their medication ids) and single edits can't
  -- wait on each other in a cycle.
  perform 1 from dose_logs where id = any(v_ids) order by id for update;
  perform 1 from medications
   where id in (select medication_id from dose_logs where id = any(v_ids))
   order by id for update;

  for v_edit in
    select e from jsonb_array_elements(p_edits) as e
  loop
    perform edit_dose_log(
      (v_edit->>'log_id')::uuid,
      v_edit->>'status',
      (v_edit->>'taken_at')::timestamptz,
      (v_edit->>'pain_level')::smallint,
      (v_edit->>'mood_level')::smallint,
      v_edit->>'note',
      (v_edit->>'quantity_per_dose')::numeric,
      coalesce((v_edit->>'inventory_enabled')::boolean, false)
    );
  end loop;
end;
$$;

grant execute on function edit_dose_logs_batch(jsonb) to authenticated;

-- ─────────────────────────────────────────
-- ATOMIC GROUP DOSE EDIT WITH PENDING AS-NEEDED MEMBERS
-- The calendar's "Edit all — {Group}" edits the group's existing dose logs
-- and, for as-needed members that have no log for that dose yet (e.g. a
-- supplement added to a group), records them with the same status / time /
-- note. Doing those as separate calls let a failed second step leave the
-- group half updated. This runs both in one function call — one
-- transaction — so either everything is saved or nothing is.
--
-- p_edits: the edit_dose_logs_batch array (may be empty).
-- p_pending: a JSON array of objects: medication_id, scheduled_for_date,
-- scheduled_time, status ('taken' | 'skipped'), taken_at (required for
-- 'taken'), note, quantity_per_dose, inventory_enabled. Delegates to
-- record_dose_at_time / record_dose, so inventory and upsert behaviour live
-- in one place. Security invoker, like those functions: RLS applies. Capped
-- at 100 pending rows; an empty array is a no-op.
-- ─────────────────────────────────────────
create or replace function edit_group_dose_logs(p_edits jsonb, p_pending jsonb default '[]'::jsonb)
returns void
language plpgsql
as $$
declare
  c_max_pending constant int := 100;
  v_row jsonb;
begin
  if p_pending is null or jsonb_typeof(p_pending) <> 'array' then
    raise exception 'p_pending must be a JSON array';
  end if;

  if jsonb_array_length(p_pending) > c_max_pending then
    raise exception 'Too many pending dose logs (max %)', c_max_pending;
  end if;

  if exists (
    select 1 from jsonb_array_elements(p_pending) as e
     where jsonb_typeof(e) <> 'object'
        or nullif(e->>'medication_id', '') is null
        or nullif(e->>'scheduled_for_date', '') is null
        or nullif(e->>'scheduled_time', '') is null
        or coalesce(e->>'status', '') not in ('taken', 'skipped')
        or (e->>'status' = 'taken' and nullif(e->>'taken_at', '') is null)
  ) then
    raise exception 'Each pending dose needs a medication_id, scheduled_for_date, scheduled_time and a taken/skipped status (taken also needs taken_at)';
  end if;

  if p_edits is null or jsonb_typeof(p_edits) <> 'array' then
    raise exception 'p_edits must be a JSON array';
  end if;

  -- One lock order covering both phases, taken before either runs: the
  -- existing dose logs by id, then every medication touched by either
  -- array by id (the same dose_log -> medication order edit_dose_log uses).
  -- Locking only inside each phase would let two overlapping saves hold
  -- different medication locks and then wait on each other.
  perform 1 from dose_logs
   where id in (select (e->>'log_id')::uuid from jsonb_array_elements(p_edits) as e)
   order by id for update;
  perform 1 from medications
   where id in (
           select medication_id from dose_logs
            where id in (select (e->>'log_id')::uuid from jsonb_array_elements(p_edits) as e)
         )
      or id in (select (e->>'medication_id')::uuid from jsonb_array_elements(p_pending) as e)
   order by id for update;

  perform edit_dose_logs_batch(p_edits);

  for v_row in
    select e from jsonb_array_elements(p_pending) as e
  loop
    if v_row->>'status' = 'taken' then
      perform record_dose_at_time(
        (v_row->>'medication_id')::uuid,
        (v_row->>'scheduled_for_date')::date,
        (v_row->>'scheduled_time')::time,
        (v_row->>'taken_at')::timestamptz,
        (v_row->>'quantity_per_dose')::numeric,
        coalesce((v_row->>'inventory_enabled')::boolean, false),
        null,
        null,
        v_row->>'note'
      );
    else
      perform record_dose(
        (v_row->>'medication_id')::uuid,
        (v_row->>'scheduled_for_date')::date,
        (v_row->>'scheduled_time')::time,
        'skipped',
        (v_row->>'quantity_per_dose')::numeric,
        coalesce((v_row->>'inventory_enabled')::boolean, false)
      );
    end if;
  end loop;
end;
$$;

grant execute on function edit_group_dose_logs(jsonb, jsonb) to authenticated;

-- ─────────────────────────────────────────
-- MEDICATION GROUP SCHEDULE SYNC (triggers)
-- Links medication_schedule_times to the medication_group that owns a given
-- reminder time and keeps that link in sync with group membership and each
-- group's scheduled_time, so grouping can be decided structurally instead
-- of by comparing time strings at read time. group_id is added here, not
-- on the table's own definition above, because it references
-- medication_groups, which isn't defined until later in this file. See
-- migrations/20260919000000_link_group_schedule_times.sql for the full
-- rationale.
--
-- Uniqueness on medication_schedule_times stays exactly
-- (medication_id, reminder_time), group or not: dose_logs has no
-- schedule-row identity of its own (keyed only by
-- medication_id/scheduled_for_date/scheduled_time), so two schedule rows at
-- the same time for one medication would silently share a single dose_logs
-- row underneath the UI. sync_medication_group_schedule_time_for() converts
-- an existing individual row into a group-owned one in place rather than
-- adding a second row alongside it, and no-ops (via ON CONFLICT) if some
-- other row already occupies that exact time for that medication.
-- ─────────────────────────────────────────
alter table medication_schedule_times
  add column if not exists group_id uuid references medication_groups(id) on delete set null;

create index if not exists idx_medication_schedule_times_group_id
  on medication_schedule_times(group_id);

create or replace function sync_medication_group_schedule_time_for(
  p_medication_id uuid,
  p_group_id uuid,
  p_quantity_per_dose numeric
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group_time time;
  v_row_id uuid;
begin
  select scheduled_time into v_group_time
  from medication_groups
  where id = p_group_id;

  if v_group_time is null then
    return;
  end if;

  select id into v_row_id
  from medication_schedule_times
  where medication_id = p_medication_id and group_id = p_group_id
  limit 1;

  if v_row_id is not null then
    update medication_schedule_times
      set reminder_time = v_group_time
      where id = v_row_id
        and reminder_time is distinct from v_group_time;
    return;
  end if;

  update medication_schedule_times
    set group_id = p_group_id
    where id = (
      select id from medication_schedule_times
      where medication_id = p_medication_id
        and reminder_time = v_group_time
        and group_id is null
      limit 1
    )
    returning id into v_row_id;

  if v_row_id is null then
    insert into medication_schedule_times (medication_id, reminder_time, group_id, quantity_per_dose)
    values (p_medication_id, v_group_time, p_group_id, p_quantity_per_dose)
    on conflict (medication_id, reminder_time) do nothing;
  end if;
end;
$$;

create or replace function sync_medication_group_schedule_time()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform sync_medication_group_schedule_time_for(new.medication_id, new.group_id, new.quantity_per_dose);
  return new;
end;
$$;

drop trigger if exists trg_sync_group_schedule_on_member_change on medication_group_members;
create trigger trg_sync_group_schedule_on_member_change
  after insert or update on medication_group_members
  for each row execute function sync_medication_group_schedule_time();

create or replace function cleanup_medication_group_schedule_time()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  delete from medication_schedule_times
  where medication_id = old.medication_id
    and group_id = old.group_id;
  return old;
end;
$$;

drop trigger if exists trg_cleanup_group_schedule_on_member_remove on medication_group_members;
create trigger trg_cleanup_group_schedule_on_member_remove
  after delete on medication_group_members
  for each row execute function cleanup_medication_group_schedule_time();

create or replace function propagate_group_scheduled_time()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.scheduled_time is distinct from old.scheduled_time then
    update medication_schedule_times
      set reminder_time = new.scheduled_time
      where group_id = new.id;
  end if;

  if new.active = false and old.active = true then
    delete from medication_schedule_times where group_id = new.id;
  end if;

  return new;
end;
$$;

drop trigger if exists trg_propagate_group_scheduled_time on medication_groups;
create trigger trg_propagate_group_scheduled_time
  after update of scheduled_time, active on medication_groups
  for each row execute function propagate_group_scheduled_time();

-- ─────────────────────────────────────────
-- ATOMIC MEDICATION GROUP WRITE RPCs
-- createGroup()/updateGroup() in both apps' lib/medications.ts previously
-- ran as two-plus separate client-side requests (insert/update the group
-- row, delete ALL existing medication_group_members, then reinsert the
-- new member list) with no transaction tying them together. If the
-- reinsert failed after the delete succeeded (a transient network error,
-- a bad medication_id, whatever), the group was left with zero members —
-- and trg_cleanup_group_schedule_on_member_remove reacts to that by
-- clearing those medications' schedule times too, so a failed "save"
-- could silently blow away a real group's membership and scheduling, not
-- just fail cleanly. Same pattern as update_medication/create_medication
-- above: security invoker (the default), `for update` row lock on
-- update_group, all child-row writes done inside the same function so
-- the whole thing is one transaction.
--
-- p_group is a JSON object with name/scheduled_time/profile_id (profile_id
-- may be a JSON null). p_members is a JSON array of
-- {medication_id, quantity_per_dose, sort_order} for the group's member
-- rows; sort_order defaults to the member's position in the array when
-- omitted, matching the client's `m.sort_order ?? i` behavior.
-- ─────────────────────────────────────────
create or replace function create_group(
  p_group jsonb,
  p_members jsonb default '[]'::jsonb
)
returns medication_groups
language plpgsql
as $$
declare
  v_group medication_groups%rowtype;
begin
  insert into medication_groups (
    user_id, profile_id, name, scheduled_time, active
  ) values (
    (select auth.uid()),
    nullif(p_group->>'profile_id', '')::uuid,
    p_group->>'name',
    (p_group->>'scheduled_time')::time,
    true
  )
  returning * into v_group;

  insert into medication_group_members (group_id, medication_id, quantity_per_dose, sort_order)
  select v_group.id,
         (elem->>'medication_id')::uuid,
         (elem->>'quantity_per_dose')::numeric,
         coalesce((elem->>'sort_order')::smallint, (ord - 1)::smallint)
    from jsonb_array_elements(p_members) with ordinality as t(elem, ord);

  return v_group;
end;
$$;

grant execute on function create_group(jsonb, jsonb) to authenticated;

create or replace function update_group(
  p_group_id uuid,
  p_group jsonb,
  p_members jsonb default '[]'::jsonb
)
returns void
language plpgsql
as $$
begin
  perform 1 from medication_groups where id = p_group_id for update;

  if not found then
    raise exception 'Group not found';
  end if;

  update medication_groups set
    name = p_group->>'name',
    scheduled_time = (p_group->>'scheduled_time')::time,
    profile_id = nullif(p_group->>'profile_id', '')::uuid,
    updated_at = now()
  where id = p_group_id;

  delete from medication_group_members where group_id = p_group_id;

  insert into medication_group_members (group_id, medication_id, quantity_per_dose, sort_order)
  select p_group_id,
         (elem->>'medication_id')::uuid,
         (elem->>'quantity_per_dose')::numeric,
         coalesce((elem->>'sort_order')::smallint, (ord - 1)::smallint)
    from jsonb_array_elements(p_members) with ordinality as t(elem, ord);
end;
$$;

grant execute on function update_group(uuid, jsonb, jsonb) to authenticated;

-- ─────────────────────────────────────────
-- ATOMIC SIDE EFFECT MULTI-INSERT RPC
-- The side-effect logging UI lets a user select multiple tags at once
-- and previously submitted one addSideEffect() insert per selected tag
-- via Promise.all — independent requests, no transaction tying them
-- together. A dropped connection or per-row failure partway through
-- could leave some rows committed and others not, and retrying then
-- duplicates the ones that already succeeded. Same pattern as
-- create_group/update_group above: security invoker (the default),
-- `for update` row lock on the parent medication row, all row writes
-- for the submission done inside this one function so the whole batch
-- is one transaction.
--
-- p_descriptions is a JSON array of description strings (the tag names
-- the caller already resolved, same as today's per-tag loop) — one
-- side_effects row is inserted per element, all sharing the same
-- occurred_date/severity/note.
-- ─────────────────────────────────────────
create or replace function add_side_effects(
  p_medication_id uuid,
  p_occurred_date date,
  p_descriptions jsonb,
  p_severity text,
  p_note text default ''
)
returns void
language plpgsql
as $$
begin
  perform 1 from medications where id = p_medication_id for update;

  if not found then
    raise exception 'Medication not found';
  end if;

  insert into side_effects (medication_id, occurred_date, description, severity, note)
  select p_medication_id,
         p_occurred_date,
         elem #>> '{}',
         p_severity,
         coalesce(p_note, '')
    from jsonb_array_elements(p_descriptions) as elem;
end;
$$;

grant execute on function add_side_effects(uuid, date, jsonb, text, text) to authenticated;

-- A link must point at a different medication owned by the same user.
create or replace function check_medication_replaces()
returns trigger
language plpgsql
as $$
begin
  if new.replaces_medication_id is null then
    return new;
  end if;
  if new.replaces_medication_id = new.id then
    raise exception 'A medication cannot replace itself';
  end if;
  if not exists (
    select 1 from medications
     where id = new.replaces_medication_id
       and user_id = new.user_id
  ) then
    raise exception 'The medication being replaced was not found';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_check_medication_replaces on medications;
create trigger trg_check_medication_replaces
  before insert or update of replaces_medication_id on medications
  for each row execute function check_medication_replaces();
