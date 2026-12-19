-- Disposable CI only, after applying the fee migration over Sprint 1.
do $$ begin
  if to_regclass('public.fee_rule_versions') is null
     or not exists (select 1 from public.academic_years
                    where tenant_id = '2f45100a-05a2-4957-8843-bd7b88ba3ca1' and code = 'baseline')
     or not exists (select 1 from public.students
                    where tenant_id = '2f45100a-05a2-4957-8843-bd7b88ba3ca1'
                      and code = 'baseline-student' and revision = 1)
     or exists (select 1 from public.fee_definitions where tenant_id = '2f45100a-05a2-4957-8843-bd7b88ba3ca1')
  then raise exception 'fee_upgrade_baseline_not_preserved'; end if;
end $$;
