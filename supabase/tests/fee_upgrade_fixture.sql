-- Disposable CI only, after reset to the Sprint 1 version.
do $$ begin
  if to_regclass('public.fee_definitions') is not null then
    raise exception 'fee_upgrade_expected_sprint_one_baseline';
  end if;
end $$;

insert into public.tenants(id, name, slug)
values ('2f45100a-05a2-4957-8843-bd7b88ba3ca1', 'Fee upgrade fixture', 'fee-upgrade-fixture');
insert into public.academic_years(tenant_id, code, name, starts_on, ends_on)
values ('2f45100a-05a2-4957-8843-bd7b88ba3ca1', 'baseline', 'Baseline year', current_date, current_date + 365);
insert into public.students(tenant_id, code, first_name, last_name)
values ('2f45100a-05a2-4957-8843-bd7b88ba3ca1', 'baseline-student', 'Synthetic', 'Baseline');
