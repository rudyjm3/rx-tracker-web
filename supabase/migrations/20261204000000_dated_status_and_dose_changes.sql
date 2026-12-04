-- Dated discontinue/resume and dose changes (Track 1 of the prescription-changes spec).
--
-- ROLLBACK (restores the previous behavior; new RPCs are simply dropped):
--   drop function if exists set_medication_status(uuid, boolean, text, text, text, timestamptz);
--   drop function if exists update_prescribed_dose(uuid, numeric, text, text, timestamptz);
--   drop function if exists update_dose_change_date(uuid, timestamptz);
--   drop function if exists update_status_event_date(uuid, timestamptz);
--   drop function if exists delete_dose_logs_batch(uuid[]);
--   create or replace function set_medication_status(
--     p_medication_id uuid, p_active boolean, p_event text,
--     p_reason text default '', p_comment text default '')
--   returns void language plpgsql as $f$
--   begin
--     perform 1 from medications where id = p_medication_id for update;
--     if not found then raise exception 'Medication not found'; end if;
--     update medications set active = p_active, updated_at = now() where id = p_medication_id;
--     insert into medication_status_events (medication_id, event, reason, comment)
--     values (p_medication_id, p_event, coalesce(p_reason, ''), coalesce(p_comment, ''));
--   end; $f$;
--   -- ...and the 4-argument update_prescribed_dose from 20261008125931_medication_dailymed_setid_prescribed_dose_fn
--   -- (same body as below minus p_changed_at and the two date checks).
--
-- Backward compatible: every added parameter has a default, so the released
-- web and app builds (which call these functions with their old argument
-- lists) keep working. The old signatures are dropped first so no second
-- overload is left behind to make named-argument calls ambiguous.
--
-- Timestamps: clients send a past event as the END of the chosen local day
-- (discontinue: "last day taking it") or the START of the chosen local day
-- (resume / dose change: "first day"), already converted to an instant, so
-- nothing here needs to know the user's time zone.

-- ─────────────────────────────────────────
-- set_medication_status: optional p_event_at
-- ─────────────────────────────────────────
drop function if exists set_medication_status(uuid, boolean, text, text, text);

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
-- update_prescribed_dose: optional p_changed_at
-- ─────────────────────────────────────────
drop function if exists update_prescribed_dose(uuid, numeric, text, text);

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
