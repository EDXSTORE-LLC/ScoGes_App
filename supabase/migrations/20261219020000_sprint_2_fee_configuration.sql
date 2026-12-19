-- S2-D1: fee configuration only. No invoice or payment records.
create extension if not exists btree_gist with schema extensions;
set search_path = public, extensions;

insert into public.permissions (key, description) values
  ('fees.read', 'Read fee configuration'),
  ('fees.manage', 'Manage fee configuration');

insert into public.role_permissions (role_id, permission_id)
select roles.id, permissions.id
from public.roles cross join public.permissions
where roles.key = 'tenant_admin' and permissions.key in ('fees.read', 'fees.manage');

create table public.fee_definitions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  code text not null check (code ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  archived_at timestamptz,
  revision bigint not null default 1 check (revision > 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (tenant_id, id),
  unique (tenant_id, code)
);

create table public.billing_categories (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id),
  code text not null check (code ~ '^[a-z0-9][a-z0-9_-]{0,39}$'),
  label_fr text not null check (length(btrim(label_fr)) between 1 and 120),
  label_en text not null check (length(btrim(label_en)) between 1 and 120),
  unique (tenant_id, id),
  unique (tenant_id, code)
);

-- One optional primary category per canonical student/year enrollment.
create table public.enrollment_billing_categories (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  enrollment_id uuid not null,
  category_id uuid,
  revision bigint not null default 1 check (revision > 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, enrollment_id) references public.enrollments(tenant_id, id),
  foreign key (tenant_id, category_id) references public.billing_categories(tenant_id, id),
  unique (tenant_id, id),
  unique (tenant_id, enrollment_id)
);

create table public.fee_rule_versions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  fee_id uuid not null,
  year_id uuid not null,
  student_id uuid,
  class_id uuid,
  category_id uuid,
  level_id uuid,
  program_id uuid,
  scope text generated always as (
    case when student_id is not null then 'student'
         when class_id is not null then 'class'
         when category_id is not null then 'category'
         when level_id is not null then 'level'
         when program_id is not null then 'program' else 'year' end
  ) stored,
  scope_id uuid generated always as (
    coalesce(student_id, class_id, category_id, level_id, program_id, year_id)
  ) stored,
  starts_on date not null,
  ends_on date not null,
  currency text not null check (currency in ('XOF', 'USD', 'EUR')),
  amount_minor bigint not null check (amount_minor between 0 and 999999999999999),
  label_fr text not null check (length(btrim(label_fr)) between 1 and 120),
  label_en text not null check (length(btrim(label_en)) between 1 and 120),
  mandatory boolean not null,
  cadence text not null check (cadence in ('once', 'term')),
  revision bigint not null default 1 check (revision > 0),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, fee_id) references public.fee_definitions(tenant_id, id),
  foreign key (tenant_id, year_id) references public.academic_years(tenant_id, id),
  foreign key (tenant_id, student_id) references public.students(tenant_id, id),
  foreign key (tenant_id, class_id) references public.academic_classes(tenant_id, id),
  foreign key (tenant_id, category_id) references public.billing_categories(tenant_id, id),
  foreign key (tenant_id, level_id) references public.academic_levels(tenant_id, id),
  foreign key (tenant_id, program_id) references public.academic_programs(tenant_id, id),
  unique (tenant_id, id),
  check (num_nonnulls(student_id, class_id, category_id, level_id, program_id) <= 1),
  check (isfinite(starts_on) and isfinite(ends_on) and starts_on <= ends_on),
  exclude using gist (tenant_id with =, fee_id with =, year_id with =,
    scope with =, scope_id with =, daterange(starts_on, ends_on, '[]') with &&)
);
create index fee_rules_by_fee on public.fee_rule_versions (tenant_id, fee_id, starts_on);
create index fee_rules_by_year on public.fee_rule_versions (tenant_id, year_id, starts_on);

-- Permit a version's end to be shortened prospectively. Amount, labels and
-- applicability always require a new version. Client-supplied revision is CAS.
create function app_private.guard_fee_write()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  local_day date;
  year_start date;
  year_end date;
  archived timestamptz;
begin
  if tg_table_name = 'fee_rule_versions' then
    select (statement_timestamp() at time zone timezone)::date into strict local_day
    from public.tenant_settings where tenant_id = new.tenant_id;
    select starts_on, ends_on into year_start, year_end
    from public.academic_years where tenant_id = new.tenant_id and id = new.year_id;
    select archived_at into archived from public.fee_definitions
    where tenant_id = new.tenant_id and id = new.fee_id for update;
    if not found or archived is not null or year_start is null
       or new.starts_on < year_start or new.ends_on > year_end
       or (new.class_id is not null and not exists (
          select 1 from public.academic_classes
          where tenant_id = new.tenant_id and id = new.class_id and year_id = new.year_id
       )) then
      raise exception 'invalid_fee_reference' using errcode = '23514';
    end if;
    if tg_op = 'INSERT' and new.starts_on < local_day then
      raise exception 'fee_backdating_disabled' using errcode = '23514';
    end if;
  end if;
  if tg_op = 'INSERT' then
    return new;
  end if;
  if new.revision <> old.revision + 1 then
    raise exception 'stale_fee_revision' using errcode = '40001';
  end if;
  new.updated_at := clock_timestamp();
  if tg_table_name = 'fee_rule_versions' then
    if new.ends_on >= old.ends_on or new.ends_on < local_day then
      raise exception 'invalid_fee_window' using errcode = '23514';
    end if;
  end if;
  if tg_table_name = 'fee_definitions' then
    if old.archived_at is not null or new.archived_at is null then
      raise exception 'invalid_fee_archive' using errcode = '23514';
    end if;
    new.archived_at := clock_timestamp();
  end if;
  return new;
end;
$$;

-- Only installed as an AFTER trigger on billing tables. It cannot be called
-- from the API. This narrow grant boundary permits the audit append alone.
create function app_private.audit_fee_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  verb text;
  details jsonb;
begin
  if actor is null or not public.current_user_has_permission(new.tenant_id, 'fees.manage') then
    raise insufficient_privilege;
  end if;
  verb := case tg_table_name
    when 'fee_definitions' then case tg_op when 'INSERT' then 'fee.created' else 'fee.archived' end
    when 'fee_rule_versions' then case tg_op when 'INSERT' then 'fee.version_created' else 'fee.window_shortened' end
    when 'billing_categories' then 'fee.category_created'
    when 'enrollment_billing_categories' then 'fee.category_assigned'
  end;
  details := jsonb_build_object('after', to_jsonb(new) - 'tenant_id');
  if tg_op = 'UPDATE' then
    details := details || jsonb_build_object('before', to_jsonb(old) - 'tenant_id');
  end if;
  insert into public.audit_events(tenant_id, actor_user_id, action, target_type, target_id, metadata)
  values (new.tenant_id, actor, verb, tg_table_name, new.id, details);
  return null;
end;
$$;
revoke all on function app_private.guard_fee_write() from public, anon, authenticated;
revoke all on function app_private.audit_fee_write() from public, anon, authenticated;

do $$
declare relation text;
begin
  foreach relation in array array['fee_definitions','fee_rule_versions','billing_categories','enrollment_billing_categories'] loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated', relation);
    execute format('grant select on public.%I to authenticated', relation);
    execute format('create policy fee_read on public.%I for select to authenticated using (public.current_user_has_permission(tenant_id, ''fees.read'') and exists (select 1 from public.tenants t where t.id = tenant_id and t.status = ''active''))', relation);
    execute format('create policy fee_insert on public.%I for insert to authenticated with check (public.current_user_has_permission(tenant_id, ''fees.manage'') and exists (select 1 from public.tenants t where t.id = tenant_id and t.status = ''active''))', relation);
    execute format('create policy fee_update on public.%I for update to authenticated using (public.current_user_has_permission(tenant_id, ''fees.manage'') and exists (select 1 from public.tenants t where t.id = tenant_id and t.status = ''active'')) with check (public.current_user_has_permission(tenant_id, ''fees.manage'') and exists (select 1 from public.tenants t where t.id = tenant_id and t.status = ''active''))', relation);
    execute format('create trigger fee_audit after insert or update on public.%I for each row execute function app_private.audit_fee_write()', relation);
  end loop;
end;
$$;

create trigger fee_definition_guard before update on public.fee_definitions
for each row execute function app_private.guard_fee_write();
create trigger fee_rule_guard before insert or update on public.fee_rule_versions
for each row execute function app_private.guard_fee_write();
create trigger fee_category_assignment_guard before update on public.enrollment_billing_categories
for each row execute function app_private.guard_fee_write();

grant insert (tenant_id, code), update (revision, archived_at) on public.fee_definitions to authenticated;
grant insert (tenant_id, fee_id, year_id, student_id, class_id, category_id, level_id, program_id,
    starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence),
  update (revision, ends_on) on public.fee_rule_versions to authenticated;
grant insert (tenant_id, code, label_fr, label_en) on public.billing_categories to authenticated;
grant insert (tenant_id, enrollment_id, category_id), update (revision, category_id)
on public.enrollment_billing_categories to authenticated;

reset search_path;
