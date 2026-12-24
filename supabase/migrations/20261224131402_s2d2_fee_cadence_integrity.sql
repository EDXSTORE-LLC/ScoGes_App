begin;

-- Serialize backfill and rule writes while historical fee-years are classified.
lock table public.fee_rule_versions in share row exclusive mode;

create table app_private.fee_year_cadences (
  tenant_id uuid not null,
  fee_id uuid not null,
  year_id uuid not null,
  -- NULL means historical conflict, never an uninitialized cadence.
  cadence text check (cadence in ('once', 'term')),
  primary key (tenant_id, fee_id, year_id),
  foreign key (tenant_id, fee_id) references public.fee_definitions (tenant_id, id) on delete cascade,
  foreign key (tenant_id, year_id) references public.academic_years (tenant_id, id) on delete cascade
);

alter table app_private.fee_year_cadences enable row level security;
revoke all on app_private.fee_year_cadences from public, anon, authenticated;

insert into app_private.fee_year_cadences (tenant_id, fee_id, year_id, cadence)
select tenant_id, fee_id, year_id,
       case when min(cadence) = max(cadence) then min(cadence) end
from public.fee_rule_versions
group by tenant_id, fee_id, year_id;

create function app_private.enforce_fee_year_cadence()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  established text;
begin
  if not public.current_user_has_permission(new.tenant_id, 'fees.manage') then
    raise insufficient_privilege;
  end if;

  insert into app_private.fee_year_cadences (tenant_id, fee_id, year_id, cadence)
  values (new.tenant_id, new.fee_id, new.year_id, new.cadence)
  on conflict (tenant_id, fee_id, year_id) do nothing;

  select c.cadence into strict established
  from app_private.fee_year_cadences c
  where (c.tenant_id, c.fee_id, c.year_id) = (new.tenant_id, new.fee_id, new.year_id);

  if established is null then
    raise exception using errcode = '23514', message = 'fee_year_cadence_quarantined';
  end if;
  if established <> new.cadence then
    raise exception using errcode = '23514', message = 'fee_year_cadence_locked';
  end if;
  return new;
end;
$$;

revoke all on function app_private.enforce_fee_year_cadence() from public, anon, authenticated;

create trigger fee_year_cadence_guard
before insert or update on public.fee_rule_versions
for each row execute function app_private.enforce_fee_year_cadence();

commit;
