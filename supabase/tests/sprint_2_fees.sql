-- Executed only in the disposable enclosing rollback transaction.
reset role;
insert into public.membership_roles(membership_id, role_id)
select current_setting('test.membership_a')::uuid, id from public.roles where key = 'tenant_admin';
insert into public.academic_years (tenant_id, code, name, starts_on, ends_on)
values (current_setting('test.tenant_a')::uuid, 'billing', 'Billing test',
        current_date - 10, current_date + 100);

set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.user_a'), true);

do $$
declare
  tenant_a uuid := current_setting('test.tenant_a')::uuid;
  tenant_b uuid := current_setting('test.tenant_b')::uuid;
  year_id uuid;
  fee uuid;
  first_version uuid;
  tomorrow date := current_date + 2;
begin
  select id into strict year_id from public.academic_years where tenant_id = tenant_a and code = 'billing';
  insert into public.fee_definitions (tenant_id, code) values (tenant_a, 'tuition') returning id into fee;
  perform set_config('test.fee_id', fee::text, true);
  insert into public.fee_rule_versions
    (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
    values (tenant_a, fee, year_id, tomorrow, tomorrow + 10, 'XOF', 5000, 'Scolarité', 'Tuition', true, 'once')
    returning id into first_version;

  begin
    insert into public.fee_rule_versions
      (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
      values (tenant_a, fee, year_id, tomorrow + 10, tomorrow + 12, 'USD', 5000, 'Collision', 'Collision', false, 'once');
    raise exception 'fee_test_overlap_accepted';
  exception when exclusion_violation then null;
  end;

  begin
    insert into public.fee_rule_versions
      (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
      values (tenant_a, fee, year_id, current_date - 5, current_date - 1, 'XOF', 5000, 'Passé', 'Past', true, 'once');
    raise exception 'fee_test_backdate_accepted';
  exception when check_violation then null;
  end;

  update public.fee_rule_versions set ends_on = tomorrow + 5, revision = 2 where id = first_version;
  begin
    update public.fee_rule_versions set ends_on = tomorrow + 4, revision = 2 where id = first_version;
    raise exception 'fee_test_stale_write_accepted';
  exception when serialization_failure then null;
  end;

  insert into public.fee_rule_versions
    (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
    values (tenant_a, fee, year_id, tomorrow + 6, tomorrow + 12, 'XOF', 5500, 'Nouvelle scolarité', 'New tuition', false, 'once');

  begin
    insert into public.fee_rule_versions
      (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
      values (tenant_a, fee, year_id, tomorrow + 13, tomorrow + 14, 'USD', 5500, 'Période', 'Term', false, 'term');
    raise exception 'fee_test_cadence_change_accepted';
  exception when check_violation then
    if sqlerrm <> 'fee_year_cadence_locked' then raise; end if;
  end;
  if not exists (select 1 from public.fee_rule_versions
                 where id = first_version and amount_minor = 5000 and label_en = 'Tuition'
                   and cadence = 'once' and mandatory and revision = 2) then
    raise exception 'fee_test_history_changed';
  end if;

  begin
    update public.fee_rule_versions set amount_minor = 1 where id = first_version;
    raise exception 'fee_test_price_changed_in_place';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', current_setting('test.user_b'), true);
  if exists (select 1 from public.fee_definitions where id = fee) then
    raise exception 'fee_test_cross_tenant_read';
  end if;
  if exists (select 1 from public.fee_rule_versions where id = first_version) then
    raise exception 'fee_test_cross_tenant_rule_read';
  end if;
  begin
    insert into public.fee_definitions (tenant_id, code) values (tenant_a, 'foreign');
    raise exception 'fee_test_cross_tenant_insert';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.fee_rule_versions
      (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
      values (tenant_b, fee, year_id, tomorrow, tomorrow + 10, 'XOF', 1, 'Autre', 'Other', true, 'once');
    raise exception 'fee_test_cross_tenant_reference';
  exception when check_violation or foreign_key_violation then null;
  end;

  perform set_config('request.jwt.claim.sub', current_setting('test.school_actor'), true);
  begin
    insert into public.fee_definitions (tenant_id, code) values (tenant_a, 'registrar');
    raise exception 'fee_test_registrar_write';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', current_setting('test.user_a'), true);
  update public.fee_definitions set archived_at = clock_timestamp(), revision = 2 where id = fee;
  begin
    insert into public.fee_rule_versions
      (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
      values (tenant_a, fee, year_id, tomorrow + 13, tomorrow + 14, 'XOF', 1, 'Nouveau', 'New', true, 'once');
    raise exception 'fee_test_archived_rule_created';
  exception when check_violation then null;
  end;
  if (select count(*) from public.audit_events where tenant_id = tenant_a and actor_user_id = auth.uid() and action like 'fee.%') <> 5 then
    raise exception 'fee_test_audit_count';
  end if;
end;
$$;

do $$
declare
  t uuid := current_setting('test.tenant_a')::uuid;
  enrollment uuid;
  category uuid;
begin
  select id into strict enrollment from public.enrollments where tenant_id = t limit 1;
  insert into public.billing_categories (tenant_id, code, label_fr, label_en)
    values (t, 'standard', 'Standard', 'Standard') returning id into category;
  insert into public.enrollment_billing_categories (tenant_id, enrollment_id, category_id)
    values (t, enrollment, category);
  begin
    insert into public.enrollment_billing_categories (tenant_id, enrollment_id, category_id)
      values (t, enrollment, category);
    raise exception 'fee_test_duplicate_primary_category';
  exception when unique_violation then null;
  end;
  update public.enrollment_billing_categories set category_id = null, revision = 2
  where tenant_id = t and enrollment_id = enrollment;
  if not exists (select 1 from public.enrollment_billing_categories
      where tenant_id = t and enrollment_id = enrollment and category_id is null and revision = 2) then
    raise exception 'fee_test_category_clear';
  end if;
end $$;

reset role;
create function pg_temp.fail_fee_audit() returns trigger language plpgsql as $$
begin
  if new.action = 'fee.created' then raise exception 'fee_audit_fixture_failure'; end if;
  return new;
end $$;
create trigger fail_fee_audit before insert on public.audit_events
for each row execute function pg_temp.fail_fee_audit();
set local role authenticated;
do $$ begin
  begin
    insert into public.fee_definitions (tenant_id, code)
      values (current_setting('test.tenant_a')::uuid, 'audit-rollback');
    raise exception 'fee_test_audit_failure_not_atomic';
  exception when raise_exception then
    if sqlerrm <> 'fee_audit_fixture_failure' then raise; end if;
  end;
  if exists(select 1 from public.fee_definitions where code = 'audit-rollback')
    then raise exception 'fee_test_audit_failure_retained_row'; end if;
end $$;

reset role;
drop trigger fail_fee_audit on public.audit_events;
delete from public.membership_roles where membership_id = current_setting('test.membership_a')::uuid
and role_id = (select id from public.roles where key = 'tenant_admin');

set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.user_a'), true);
do $$ begin
  if exists (select 1 from public.fee_definitions where id = current_setting('test.fee_id')::uuid) then
    raise exception 'fee_test_revoked_read';
  end if;
  begin
    insert into public.fee_definitions (tenant_id, code)
    values (current_setting('test.tenant_a')::uuid, 'revoked');
    raise exception 'fee_test_revoked_write';
  exception when insufficient_privilege then null;
  end;
end $$;

reset role;
set local role anon;
do $$ begin
  begin
    perform 1 from public.fee_definitions;
    raise exception 'fee_test_anonymous_read';
  exception when insufficient_privilege then null;
  end;
end $$;
reset role;

-- Authenticated cross-tenant update returns no foreign data and has no effects.
-- Privileged access is confined to snapshotting and inspecting disposable fixtures.
reset role;
select set_config('test.fee_before',
  (select to_jsonb(f)::text from public.fee_definitions f
   where id = current_setting('test.fee_id')::uuid), true);

set local role authenticated;
select set_config('request.jwt.claim.sub', current_setting('test.user_b'), true);
select set_config('request.jwt.claims',
  json_build_object('sub', current_setting('test.user_b'), 'role', 'authenticated')::text, true);

do $$
declare
  returned_rows jsonb;
begin
  if current_user <> 'authenticated' or auth.uid() <> current_setting('test.user_b')::uuid then
    raise exception 'fee_test_update_wrong_principal';
  end if;
  with attempted as (
    update public.fee_definitions
    set archived_at = clock_timestamp(), revision = revision + 1
    where id = current_setting('test.fee_id')::uuid
    returning id, code, revision, archived_at
  )
  select coalesce(jsonb_agg(to_jsonb(attempted)), '[]'::jsonb)
  into returned_rows from attempted;
  if returned_rows <> '[]'::jsonb then
    raise exception 'fee_test_cross_tenant_update_or_response_leak';
  end if;
end $$;

reset role;
do $$
begin
  if (select to_jsonb(f) from public.fee_definitions f
      where id = current_setting('test.fee_id')::uuid)
      is distinct from current_setting('test.fee_before')::jsonb then
    raise exception 'fee_test_cross_tenant_update_changed_target';
  end if;
  if exists (select 1 from public.audit_events
             where actor_user_id = current_setting('test.user_b')::uuid
               and action like 'fee.%') then
    raise exception 'fee_test_cross_tenant_update_audit';
  end if;
end $$;

-- Draft storage is read-only to application roles until the guarded mutation path.
reset role;
do $$
declare
  relation text;
begin
  foreach relation in array array[
    'public.invoice_drafts',
    'public.invoice_draft_lines',
    'app_private.invoice_fee_reservations'
  ] loop
    if not (select relrowsecurity from pg_class where oid = relation::regclass) then
      raise exception 'invoice_storage_rls_missing';
    end if;
    if has_table_privilege('authenticated', relation, 'INSERT, UPDATE, DELETE')
       or has_table_privilege('anon', relation, 'SELECT, INSERT, UPDATE, DELETE') then
      raise exception 'invoice_storage_unexpected_direct_grant';
    end if;
  end loop;
  if has_table_privilege('authenticated', 'app_private.invoice_fee_reservations', 'SELECT') then
    raise exception 'invoice_reservation_registry_exposed';
  end if;
end $$;

reset role;
insert into public.membership_roles (membership_id, role_id)
select current_setting('test.membership_a')::uuid, id
from public.roles where key = 'tenant_admin';

do $$
declare
  tenant uuid := current_setting('test.tenant_a')::uuid;
  actor uuid := current_setting('test.user_a')::uuid;
  enrollment public.enrollments%rowtype;
  draft uuid;
begin
  if has_function_privilege('authenticated', 'public.discard_invoice_draft(uuid,uuid,uuid,bigint)', 'EXECUTE')
    or has_function_privilege('anon', 'public.discard_invoice_draft(uuid,uuid,uuid,bigint)', 'EXECUTE') then
    raise exception 'invoice_discard_exposed';
  end if;
  select * into strict enrollment from public.enrollments where tenant_id = tenant limit 1;
  insert into public.invoice_drafts
    (tenant_id, enrollment_id, year_id, billing_date, currency, minor_unit_scale, creation_key, created_by)
  values (tenant, enrollment.id, enrollment.year_id, current_date, 'XOF', 0, gen_random_uuid(), actor)
  returning id into draft;
  insert into app_private.invoice_fee_reservations
    (tenant_id, enrollment_id, fee_id, occurrence_key, draft_id)
  values (tenant, enrollment.id, current_setting('test.fee_id')::uuid,
          'year:' || enrollment.year_id::text, draft);
  perform set_config('test.invoice_draft_discard', draft::text, true);
end $$;

set local role service_role;
do $$
declare
  tenant uuid := current_setting('test.tenant_a')::uuid;
  actor uuid := current_setting('test.user_a')::uuid;
  draft uuid := current_setting('test.invoice_draft_discard')::uuid;
begin
  begin
    perform public.discard_invoice_draft(current_setting('test.user_b')::uuid, tenant, draft, 1);
    raise exception 'invoice_cross_tenant_discard_succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.discard_invoice_draft(actor, tenant, draft, 2);
    raise exception 'invoice_stale_discard_succeeded';
  exception when serialization_failure then null;
  end;
  if public.discard_invoice_draft(actor, tenant, draft, 1) <> 2 then
    raise exception 'invoice_discard_revision_wrong';
  end if;
end $$;

reset role;
do $$
declare
  draft uuid := current_setting('test.invoice_draft_discard')::uuid;
begin
  if not exists (
    select 1 from public.invoice_drafts where id = draft and discarded_at is not null and revision = 2
  ) or exists (
    select 1 from app_private.invoice_fee_reservations where draft_id = draft
  ) or (
    select count(*) from public.audit_events where target_id = draft
      and action = 'invoice.draft_discarded'
      and actor_user_id = current_setting('test.user_a')::uuid
  ) <> 1 then
    raise exception 'invoice_discard_state_or_audit_wrong';
  end if;
end $$;

do $$
declare
  tenant uuid := current_setting('test.tenant_a')::uuid;
  actor uuid := current_setting('test.user_a')::uuid;
  enrollment public.enrollments%rowtype;
  fee uuid;
  draft uuid;
  retry uuid;
  request_key uuid := gen_random_uuid();
  bill_date date;
begin
  select * into strict enrollment from public.enrollments where tenant_id = tenant limit 1;
  select greatest(starts_on, current_date + 1) into bill_date
  from public.academic_years where id = enrollment.year_id;
  perform set_config('request.jwt.claim.sub', actor::text, true);
  insert into public.fee_definitions (tenant_id, code)
  values (tenant, 'invoice-test-fee') returning id into fee;
  insert into public.fee_rule_versions
    (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
  values (tenant, fee, enrollment.year_id, bill_date, bill_date, 'XOF', 101, 'Frais', 'Fee', true, 'once');

  draft := public.save_invoice_draft(actor, tenant, enrollment.id, enrollment.year_id,
    null, bill_date, 'XOF', null, null, request_key, array[]::uuid[], '{}'::jsonb);
  retry := public.save_invoice_draft(actor, tenant, enrollment.id, enrollment.year_id,
    null, bill_date, 'XOF', null, null, request_key, array[]::uuid[], '{}'::jsonb);
  if draft is distinct from retry then raise exception 'invoice_create_retry_failed'; end if;
  begin
    perform public.save_invoice_draft(actor, tenant, enrollment.id, enrollment.year_id,
      null, bill_date, 'XOF', null, null, request_key, array[]::uuid[],
      jsonb_build_object(fee::text, jsonb_build_object('kind', 'fixed', 'value', 1, 'reason', 'Different request')));
    raise exception 'invoice_conflicting_retry_succeeded';
  exception when unique_violation then
    if sqlerrm <> 'invoice_request_conflict' then raise; end if;
  end;
  begin
    perform public.save_invoice_draft(actor, tenant, enrollment.id, enrollment.year_id,
      null, bill_date, 'USD', draft, 1, null, array[]::uuid[], '{}'::jsonb);
    raise exception 'invoice_currency_change_succeeded';
  exception when serialization_failure then null;
  end;

  perform public.save_invoice_draft(actor, tenant, enrollment.id, enrollment.year_id,
    null, bill_date, 'XOF', draft, 1, null, array[]::uuid[],
    jsonb_build_object(fee::text, jsonb_build_object('kind', 'percent', 'value', 5000, 'reason', 'Scholarship')));
  if (select array_agg(total_minor order by snapshot_revision) from public.invoice_draft_lines where draft_id = draft)
    is distinct from array[101,50]::bigint[] then
    raise exception 'invoice_snapshot_history_wrong';
  end if;
  if not exists (select 1 from public.invoice_draft_lines
      where draft_id = draft and snapshot_revision = 2
        and adjustment_kind = 'percent' and adjustment_value = 5000
        and adjustment_reason = 'Scholarship') then
    raise exception 'invoice_adjustment_intent_not_retained';
  end if;
  if (select count(*) from app_private.invoice_fee_reservations where draft_id = draft) <> 1 then
    raise exception 'invoice_reservation_count_wrong';
  end if;
  if (select count(*) from public.audit_events where target_id = draft) <> 2 then
    raise exception 'invoice_save_audit_count_wrong';
  end if;
end $$;

do $$
declare
  tenant uuid := current_setting('test.tenant_a')::uuid;
  actor uuid := current_setting('test.user_a')::uuid;
  existing public.invoice_drafts%rowtype;
  fee uuid;
  optional_fee uuid;
  read_count int;
begin
  select * into strict existing from public.invoice_drafts
  where tenant_id = tenant and discarded_at is null;
  select l.fee_id into strict fee from public.invoice_draft_lines l
  where l.draft_id = existing.id and l.snapshot_revision = existing.revision;
  perform set_config('request.jwt.claim.sub', actor::text, true);

  -- Fixture for the registry outcome established by the historical upgrade test.
  update app_private.fee_year_cadences set cadence = null
  where (tenant_id, fee_id, year_id) = (tenant, fee, existing.year_id);
  begin
    perform public.save_invoice_draft(actor, tenant, existing.enrollment_id, existing.year_id,
      null, existing.billing_date, 'XOF', existing.id, existing.revision, null, array[]::uuid[], '{}'::jsonb);
    raise exception 'invoice_mandatory_quarantine_recalculated';
  exception when check_violation then
    if sqlerrm <> 'invoice_mandatory_cadence_quarantined' then raise; end if;
  end;
  begin
    perform public.save_invoice_draft(actor, tenant, existing.enrollment_id, existing.year_id,
      null, existing.billing_date, 'USD', null, null, gen_random_uuid(), array[]::uuid[], '{}'::jsonb);
    raise exception 'invoice_mandatory_quarantine_created';
  exception when check_violation then
    if sqlerrm <> 'invoice_mandatory_cadence_quarantined' then raise; end if;
  end;
  update app_private.fee_year_cadences set cadence = 'once'
  where (tenant_id, fee_id, year_id) = (tenant, fee, existing.year_id);

  insert into public.fee_definitions (tenant_id, code)
  values (tenant, 'invoice-optional-quarantine') returning id into optional_fee;
  insert into public.fee_rule_versions
    (tenant_id, fee_id, year_id, starts_on, ends_on, currency, amount_minor, label_fr, label_en, mandatory, cadence)
  values (tenant, optional_fee, existing.year_id, existing.billing_date, existing.billing_date,
          'XOF', 50, 'Option', 'Option', false, 'once');
  update app_private.fee_year_cadences set cadence = null
  where (tenant_id, fee_id, year_id) = (tenant, optional_fee, existing.year_id);

  select count(*) into read_count from public.resolve_invoice_draft_fees(
    actor, tenant, existing.enrollment_id, existing.year_id, null,
    existing.billing_date, 'XOF', existing.id
  ) r where r.fee_id = optional_fee and r.availability = 'quarantined' and not r.mandatory;
  if read_count <> 1 then raise exception 'invoice_optional_quarantine_not_explained'; end if;
  begin
    perform public.save_invoice_draft(actor, tenant, existing.enrollment_id, existing.year_id,
      null, existing.billing_date, 'XOF', existing.id, existing.revision, null, array[optional_fee], '{}'::jsonb);
    raise exception 'invoice_optional_quarantine_selected';
  exception when check_violation then
    if sqlerrm <> 'invoice_selection_unavailable' then raise; end if;
  end;

  delete from public.membership_roles
  where membership_id = current_setting('test.membership_a')::uuid
    and role_id = (select id from public.roles where key = 'tenant_admin');
  begin
    perform public.save_invoice_draft(actor, tenant, existing.enrollment_id, existing.year_id,
      null, existing.billing_date, 'XOF', null, null, existing.creation_key, array[]::uuid[], '{}'::jsonb);
    raise exception 'invoice_revoked_retry_succeeded';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.save_invoice_draft(current_setting('test.user_b')::uuid, tenant, existing.enrollment_id,
      existing.year_id, null, existing.billing_date, 'XOF', existing.id, existing.revision, null, array[]::uuid[], '{}'::jsonb);
    raise exception 'invoice_foreign_recalculation_succeeded';
  exception when insufficient_privilege then null;
  end;

  if (select to_jsonb(d) from public.invoice_drafts d where id = existing.id)
       is distinct from to_jsonb(existing)
    or (select count(*) from app_private.invoice_fee_reservations where draft_id = existing.id and fee_id = fee) <> 1
    or (select array_agg(total_minor order by snapshot_revision) from public.invoice_draft_lines where draft_id = existing.id)
       is distinct from array[101,50]::bigint[]
    or (select count(*) from public.audit_events where tenant_id = tenant and action like 'invoice.%') <> 3 then
    raise exception 'invoice_failed_mutation_not_atomic';
  end if;
end $$;

-- Isolate these extra invoice operations from callers that reuse the base fixture.
do $test$
declare
  tenant uuid := current_setting('test.tenant_a')::uuid;
  actor uuid := current_setting('test.user_a')::uuid;
  existing public.invoice_drafts%rowtype;
  student uuid;
  fee uuid;
  winner uuid;
  usd_draft uuid;
  exclusion_name text;
begin
  begin
    select * into strict existing from public.invoice_drafts
    where tenant_id = tenant and discarded_at is null;
    select e.student_id into strict student from public.enrollments e
    where e.id = existing.enrollment_id;
    insert into public.membership_roles(membership_id, role_id)
    select current_setting('test.membership_a')::uuid,id from public.roles where key = 'tenant_admin';
    perform set_config('request.jwt.claim.sub', actor::text, true);

    insert into public.fee_definitions(tenant_id,code)
    values (tenant,'invoice-currency-precedence') returning id into fee;
    insert into public.fee_rule_versions
      (tenant_id,fee_id,year_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence)
    values (tenant,fee,existing.year_id,existing.billing_date,existing.billing_date,
            'XOF',50,'Défaut','Default',true,'once');
    insert into public.fee_rule_versions
      (tenant_id,fee_id,year_id,student_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence)
    values (tenant,fee,existing.year_id,student,existing.billing_date,existing.billing_date,
            'USD',999999999999999,'Élève','Student',true,'once') returning id into winner;

    if not exists (
      select 1 from public.preview_invoice_draft_fees(actor, tenant, existing.enrollment_id,
        existing.year_id,null,existing.billing_date,'XOF',existing.id) p
      where p.fee_id=fee and p.rule_version_id=winner and p.mandatory
        and p.currency='USD' and p.amount_minor='999999999999999' and p.availability='other_currency'
    ) then raise exception 'invoice_currency_precedence_preview_wrong'; end if;
    perform public.save_invoice_draft(actor,tenant,existing.enrollment_id,existing.year_id,
      null,existing.billing_date,'XOF',existing.id,existing.revision,null,array[]::uuid[],'{}'::jsonb);
    if exists (select 1 from public.invoice_draft_lines l where l.draft_id=existing.id and l.fee_id=fee) then
      raise exception 'invoice_cross_currency_fallback_saved';
    end if;

    usd_draft := public.save_invoice_draft(actor,tenant,existing.enrollment_id,existing.year_id,
      null,existing.billing_date,'USD',null,null,gen_random_uuid(),array[]::uuid[],'{}'::jsonb);
    if not exists (
      select 1 from public.invoice_draft_lines l where l.draft_id=usd_draft and l.fee_id=fee
        and l.rule_version_id=winner and l.currency='USD' and l.minor_unit_scale=2
        and l.total_minor=999999999999999
    ) then raise exception 'invoice_selected_currency_snapshot_wrong'; end if;

    begin
      insert into public.fee_rule_versions
        (tenant_id,fee_id,year_id,student_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence)
      values (tenant,fee,existing.year_id,student,existing.billing_date,existing.billing_date,
              'EUR',100,'Conflit','Conflict',true,'once');
      raise exception 'invoice_equal_scope_overlap_allowed';
    exception when exclusion_violation then null;
    end;

    -- Exercise the resolver's defense in depth on an otherwise unreachable legacy
    -- state. The enclosing subtransaction rolls back this test-only DDL and data.
    select conname into strict exclusion_name from pg_constraint
    where conrelid = 'public.fee_rule_versions'::regclass and contype = 'x';
    execute format('alter table public.fee_rule_versions drop constraint %I', exclusion_name);
    insert into public.fee_rule_versions
      (tenant_id,fee_id,year_id,student_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence)
    values (tenant,fee,existing.year_id,student,existing.billing_date,existing.billing_date,
            'EUR',100,'Conflit','Conflict',true,'once');
    begin
      perform public.preview_invoice_draft_fees(actor,tenant,existing.enrollment_id,
        existing.year_id,null,existing.billing_date,'USD',usd_draft);
      raise exception 'invoice_ambiguous_preview_succeeded';
    exception when check_violation then
      if sqlerrm <> 'invoice_fee_applicability_ambiguous' then raise; end if;
    end;
    begin
      perform public.save_invoice_draft(actor,tenant,existing.enrollment_id,existing.year_id,
        null,existing.billing_date,'USD',usd_draft,1,null,array[]::uuid[],'{}'::jsonb);
      raise exception 'invoice_ambiguous_recalculation_succeeded';
    exception when check_violation then
      if sqlerrm <> 'invoice_fee_applicability_ambiguous' then raise; end if;
    end;
    if (select revision from public.invoice_drafts where id=usd_draft) <> 1
      or (select count(*) from app_private.invoice_fee_reservations where draft_id=usd_draft) <> 1
      or (select count(*) from public.audit_events where target_id=usd_draft) <> 1 then
      raise exception 'invoice_ambiguous_recalculation_not_atomic';
    end if;
    raise sqlstate 'P9001';
  exception when sqlstate 'P9001' then null;
  end;
end $test$;

do $test$
declare
  tenant uuid := current_setting('test.tenant_a')::uuid;
  actor uuid := current_setting('test.user_a')::uuid;
  existing public.invoice_drafts%rowtype;
  student uuid;
  candidate record;
  rule record;
  changing_fee uuid;
  reversed_fee uuid;
  usd_draft uuid;
  before_audit bigint;
  day date;
begin
  begin
    select * into strict existing from public.invoice_drafts
    where tenant_id = tenant and discarded_at is null;
    select e.student_id into strict student from public.enrollments e
    where e.id = existing.enrollment_id;
    day := existing.billing_date;
    insert into public.membership_roles(membership_id, role_id)
    select current_setting('test.membership_a')::uuid,id from public.roles where key = 'tenant_admin';
    perform set_config('request.jwt.claim.sub', actor::text, true);

    for candidate in select * from (values
        ('reversed','USD','XOF',false),
        ('same-currency','XOF','XOF',true),
        ('shifting','XOF','USD',true)
      ) cases(code, default_currency, winning_currency, mandatory)
    loop
      insert into public.fee_definitions(tenant_id,code)
      values (tenant,'b16-' || candidate.code) returning id into rule;
      insert into public.fee_rule_versions
        (tenant_id,fee_id,year_id,student_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence)
      values
        (tenant,rule.id,existing.year_id,null,day,day,candidate.default_currency,250,'Défaut','Default',true,'once'),
        (tenant,rule.id,existing.year_id,student,day,day,candidate.winning_currency,125,'Élève','Student',candidate.mandatory,'once');

      if not exists (
        select 1 from public.preview_invoice_draft_fees(actor,tenant,existing.enrollment_id,
          existing.year_id,null,day,'XOF',existing.id) p
        where p.fee_id=rule.id and p.currency=candidate.winning_currency
          and p.amount_minor='125' and p.mandatory=candidate.mandatory
          and p.availability=case candidate.winning_currency when 'XOF' then 'available' else 'other_currency' end
      ) then raise exception 'b16_winning_scope_wrong'; end if;
      if candidate.code='reversed' and not exists (
        select 1 from public.preview_invoice_draft_fees(actor,tenant,existing.enrollment_id,
          existing.year_id,null,day,'USD',null) p
        where p.fee_id=rule.id and p.currency='XOF' and not p.mandatory and p.availability='other_currency'
      ) then raise exception 'b16_reversed_currency_wrong'; end if;
      if candidate.code='shifting' then changing_fee:=rule.id; end if;
      if candidate.code='reversed' then reversed_fee:=rule.id; end if;
    end loop;

    usd_draft := public.save_invoice_draft(actor,tenant,existing.enrollment_id,existing.year_id,
      null,day,'USD',null,null,gen_random_uuid(),array[]::uuid[],'{}'::jsonb);
    if (select array_agg(f.code order by f.code)
        from public.invoice_draft_lines l join public.fee_definitions f on f.id=l.fee_id
        where l.draft_id=usd_draft) is distinct from array['b16-shifting']::text[] then
      raise exception 'b16_usd_creation_mixed_currencies';
    end if;
    perform public.save_invoice_draft(actor,tenant,existing.enrollment_id,existing.year_id,
      null,day,'XOF',existing.id,existing.revision,null,array[]::uuid[],'{}'::jsonb);
    if (select array_agg(f.code order by f.code)
        from public.invoice_draft_lines l join public.fee_definitions f on f.id=l.fee_id
        where l.draft_id=existing.id and l.snapshot_revision=existing.revision+1)
        is distinct from array['b16-same-currency','invoice-test-fee']::text[] then
      raise exception 'b16_xof_recalculation_wrong';
    end if;

    perform public.save_invoice_draft(actor,tenant,existing.enrollment_id,existing.year_id,
      null,day,'XOF',existing.id,existing.revision+1,null,array[reversed_fee],'{}'::jsonb);
    if not exists (select 1 from public.invoice_draft_lines
      where draft_id=existing.id and snapshot_revision=existing.revision+2
        and fee_id=reversed_fee and currency='XOF' and total_minor=125) then
      raise exception 'b16_optional_authoritative_rule_not_saved';
    end if;
    insert into public.fee_rule_versions
      (tenant_id,fee_id,year_id,student_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence)
    values (tenant,changing_fee,existing.year_id,student,day+1,day+1,'XOF',75,'Élève','Student',false,'once');
    if not exists (
      select 1 from public.preview_invoice_draft_fees(actor,tenant,existing.enrollment_id,
        existing.year_id,null,day+1,'XOF',existing.id) p
      where p.fee_id=changing_fee and p.currency='XOF' and p.availability='reserved'
    ) then raise exception 'b16_reservation_not_currency_independent'; end if;
    select count(*) into before_audit from public.audit_events
    where tenant_id=tenant and action like 'invoice.%';
    begin
      perform public.save_invoice_draft(actor,tenant,existing.enrollment_id,existing.year_id,
        null,day+1,'XOF',existing.id,existing.revision+2,null,array[changing_fee],'{}'::jsonb);
      raise exception 'b16_duplicate_charge_succeeded';
    exception when check_violation then
      if sqlerrm <> 'invoice_selection_unavailable' then raise; end if;
    end;
    if (select count(*) from app_private.invoice_fee_reservations
        where fee_id=changing_fee and draft_id=usd_draft) <> 1
      or not exists (select 1 from public.invoice_draft_lines
        where draft_id=usd_draft and fee_id=changing_fee and currency='USD' and total_minor=125)
      or (select revision from public.invoice_drafts where id=existing.id) <> existing.revision+2
      or (select count(*) from public.audit_events
          where tenant_id=tenant and action like 'invoice.%') <> before_audit then
      raise exception 'b16_rejected_cross_currency_recalculation_not_atomic';
    end if;
    raise sqlstate 'P9002';
  exception when sqlstate 'P9002' then null;
  end;
end $test$;
