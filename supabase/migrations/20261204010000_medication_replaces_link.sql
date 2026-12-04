-- Track 2 of the prescription-changes spec: link a medication started for a
-- new bottle/strength to the record it replaces.
--
-- ROLLBACK:
--   drop trigger if exists trg_check_medication_replaces on medications;
--   drop function if exists check_medication_replaces();
--   drop index if exists idx_medications_replaces_medication_id;
--   alter table medications drop column if exists replaces_medication_id;
--
-- Additive and nullable: released clients never read or write it. The old
-- record is kept (on delete set null leaves the new one standing if the old
-- one is ever deleted).

alter table medications
  add column if not exists replaces_medication_id uuid references medications(id) on delete set null;

create index if not exists idx_medications_replaces_medication_id
  on medications(replaces_medication_id)
  where replaces_medication_id is not null;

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
