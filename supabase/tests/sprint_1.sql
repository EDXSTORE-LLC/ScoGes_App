-- Isolated CI only; invoked inside the enclosing rollback transaction.
reset role;
select set_config('test.school_actor',(select user_id::text from public.memberships where id=current_setting('test.membership_c')::uuid),true);
update auth.users set email_confirmed_at=clock_timestamp() where id in (current_setting('test.school_actor')::uuid,current_setting('test.user_b')::uuid,current_setting('test.user_a')::uuid);
delete from public.membership_roles where membership_id=current_setting('test.membership_a')::uuid;
insert into public.membership_roles(membership_id,role_id) select current_setting('test.membership_a')::uuid,id from public.roles where key='cashier';
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('test.school_actor'),true);
do $$
declare t uuid:=current_setting('test.tenant_a')::uuid; foreign_t uuid:=current_setting('test.tenant_b')::uuid;
 y uuid; past_year uuid; future_year uuid; l uuid; c uuid; c2 uuid; s uuid; g uuid; foreign_guardian uuid; n uuid; r uuid; caught boolean;
begin
 y:=public.save_school_record(t,'years',null,null,'{"code":"y2026","name":"2026","starts_on":"2026-01-01","ends_on":"2026-12-31","status":"active"}');
 past_year:=public.save_school_record(t,'years',null,null,'{"code":"past","name":"Past","starts_on":"2025-01-01","ends_on":"2025-12-31","status":"closed"}');
 future_year:=public.save_school_record(t,'years',null,null,'{"code":"future","name":"Future","starts_on":"2026-09-01","ends_on":"2027-08-31","status":"planned"}');
 perform public.save_school_record(t,'years',future_year,1,'{"name":"Future edited"}');
 if (select count(*) from public.academic_years where tenant_id=t and
   ((id=y and status='active') or (id=past_year and status='closed') or
    (id=future_year and status='planned' and name='Future edited' and revision=2)))<>3
 then raise exception 'test_year_coexistence_or_edit_failed'; end if;
 begin
  perform public.save_school_record(t,'years',past_year,1,'{"name":"Historical rewrite"}');
  raise exception 'test_historical_year_edit_allowed';
 exception when raise_exception then if sqlerrm<>'historical_year' then raise; end if; end;
 begin
  perform public.save_school_record(t,'years',null,null,'{"code":"y2027","name":"2027","starts_on":"2026-09-01","ends_on":"2027-08-31","status":"active"}');
  raise exception 'test_second_active_year_allowed';
 exception when unique_violation then null; end;
 l:=public.save_school_record(t,'levels',null,null,'{"code":"grade1","name":"Grade 1"}');
 c:=public.save_school_record(t,'classes',null,null,jsonb_build_object('code','group1','name','Group 1','year_id',y,'level_id',l));
 s:=public.save_school_record(t,'students',null,null,'{"code":"s001","first_name":"Test","last_name":"Student"}');
 g:=public.save_school_record(t,'guardians',null,null,'{"code":"g001","first_name":"Test","last_name":"Guardian","email":"guardian@example.invalid"}');
 begin
  perform public.save_school_record(t,'guardians',g,1,'{"code":"replacement"}');
  raise exception 'test_guardian_code_mutable';
 exception when raise_exception then if sqlerrm<>'immutable_code' then raise; end if; end;
 begin
  perform public.save_school_record(t,'guardians',null,null,'{"code":"g001","first_name":"Duplicate","last_name":"Guardian","phone":"123456"}');
  raise exception 'test_duplicate_guardian_code_allowed';
 exception when unique_violation then null; end;
 perform set_config('request.jwt.claim.sub',current_setting('test.user_b'),true);
 foreign_guardian:=public.save_school_record(foreign_t,'guardians',null,null,'{"code":"g001","first_name":"Foreign","last_name":"Guardian","phone":"123456"}');
 begin
  perform public.save_school_record(t,'guardians',g,1,'{"first_name":"Unauthorized"}');
  raise exception 'test_foreign_guardian_update_allowed';
 exception when insufficient_privilege then null; end;
 begin
  perform public.save_school_record(foreign_t,'guardians',g,1,'{"first_name":"Unauthorized"}');
  raise exception 'test_foreign_guardian_id_resolved';
 exception when raise_exception then if sqlerrm<>'not_found' then raise; end if; end;
 if not exists(select 1 from public.guardians where id=foreign_guardian and tenant_id=foreign_t and code='g001')
    or exists(select 1 from public.guardians where id=g)
 then raise exception 'test_guardian_code_tenant_boundary_failed'; end if;
 perform set_config('request.jwt.claim.sub',current_setting('test.school_actor'),true);
 if not exists(select 1 from public.guardians where id=g and code='g001' and first_name='Test' and revision=1)
    or exists(select 1 from public.guardians where id=foreign_guardian)
 then raise exception 'test_guardian_code_or_tenant_mutated'; end if;
 r:=public.save_school_record(t,'links',null,null,jsonb_build_object('student_id',s,'guardian_id',g,'relationship','guardian','primary_contact',true));
 begin
  perform public.save_school_record(t,'links',null,null,jsonb_build_object('student_id',s,'guardian_id',g,'relationship','duplicate'));
  raise exception 'test_duplicate_guardian_link_allowed';
 exception when unique_violation then null; end;
 if (select count(*) from public.student_guardians where tenant_id=t and student_id=s and guardian_id=g)<>1
 then raise exception 'test_duplicate_guardian_link_persisted'; end if;
 n:=public.save_school_record(t,'enrollments',null,null,jsonb_build_object('student_id',s,'year_id',y,'level_id',l,'class_id',c,'status','draft'));
 perform public.save_school_record(t,'enrollments',n,1,'{"status":"active"}');
 c2:=public.save_school_record(t,'classes',null,null,jsonb_build_object('code','group2','name','Group 2','year_id',y,'level_id',l));
 perform public.save_school_record(t,'enrollments',n,2,jsonb_build_object('class_id',c2));
 perform public.save_school_record(t,'enrollments',n,3,'{"status":"completed"}');
 if not exists(select 1 from public.enrollment_history where enrollment_id=n and before_state->>'class_id'=c::text and after_state->>'class_id'=c2::text) then raise exception 'test_class_change_history_missing'; end if;
 if (select count(*) from public.enrollment_history where enrollment_id=n)<>4 then raise exception 'test_enrollment_history_missing'; end if;
 begin
  perform public.save_school_record(t,'enrollments',n,4,'{"status":"active"}');
  raise exception 'test_terminal_enrollment_mutable';
 exception when raise_exception then if sqlerrm<>'terminal_enrollment' then raise; end if; end;
 begin
  perform public.save_school_record(t,'students',s,1,'{"code":"replacement"}');
  raise exception 'test_code_mutable';
 exception when raise_exception then if sqlerrm<>'immutable_code' then raise; end if; end;
 begin
  perform public.save_school_record(t,'students',s,2,'{"first_name":"Stale"}');
  raise exception 'test_stale_write_allowed';
 exception when raise_exception then if sqlerrm<>'stale_write' then raise; end if; end;
 begin
  perform public.save_school_record(foreign_t,'students',null,null,'{"code":"foreign","first_name":"A","last_name":"B"}');
  raise exception 'test_foreign_tenant_write_allowed';
 exception when insufficient_privilege then null; end;
 begin
  perform public.save_school_record(t,'links',null,null,jsonb_build_object('student_id',s,'guardian_id',gen_random_uuid(),'relationship','other'));
  raise exception 'test_foreign_link_allowed';
 exception when raise_exception then if sqlerrm<>'invalid_reference' then raise; end if; end;
 begin
  perform public.save_school_record(t,'students',null,null,'{"code":"spoof","first_name":"A","last_name":"B","actor_id":"00000000-0000-0000-0000-000000000000"}');
  raise exception 'test_actor_spoof_allowed';
 exception when raise_exception then if sqlerrm<>'invalid_input' then raise; end if; end;
 -- Import commits are insert-only, retry-idempotent and report per-row errors.
 begin
  perform set_config('test.school_batch',gen_random_uuid()::text,true);
  perform set_config('test.school_rows',jsonb_build_array(
   jsonb_build_object('line',2,'data',jsonb_build_object('code','s001','first_name','Existing','last_name','Conflict')),
   jsonb_build_object('line',3,'data',jsonb_build_object('code','s002','first_name','New','last_name','Student')),
   jsonb_build_object('line',4,'data',jsonb_build_object('code','invalid','first_name','Missing'))
  )::text,true);
  perform set_config('test.school_result',public.commit_school_import(t,'students',current_setting('test.school_batch')::uuid,clock_timestamp()+interval '14 minutes',current_setting('test.school_rows')::jsonb)::text,true);
  if current_setting('test.school_result')::jsonb->0->>'result'<>'duplicate' or current_setting('test.school_result')::jsonb->1->>'result'<>'inserted' or current_setting('test.school_result')::jsonb->2->>'result'<>'invalidRow' then raise exception 'test_import_results'; end if;
  if public.commit_school_import(t,'students',current_setting('test.school_batch')::uuid,clock_timestamp()+interval '14 minutes',current_setting('test.school_rows')::jsonb)<>current_setting('test.school_result')::jsonb then raise exception 'test_import_retry'; end if;
  if (select count(*) from public.students where tenant_id=t)<>2 then raise exception 'test_import_duplicate_write'; end if;
  begin
   perform public.commit_school_import(t,'students',gen_random_uuid(),clock_timestamp()-interval '1 second',current_setting('test.school_rows')::jsonb);
   raise exception 'test_expired_import_allowed';
  exception when raise_exception then if sqlerrm<>'invalid_import' then raise; end if; end;
 end;
 if has_table_privilege('authenticated','public.students','INSERT') or has_table_privilege('authenticated','public.enrollment_history','UPDATE')
 or has_function_privilege('anon','public.save_school_record(uuid,text,uuid,bigint,jsonb)','EXECUTE') then raise exception 'test_privilege_boundary'; end if;
 perform set_config('test.school_student',s::text,true);
end; $$;
select set_config('request.jwt.claim.sub',current_setting('test.user_b'),true);
do $$ declare tab text; n bigint; begin
 foreach tab in array array['academic_years','academic_programs','academic_levels','academic_classes','academic_terms','students','guardians','student_guardians','enrollments','enrollment_history'] loop
  execute format('select count(*) from public.%I where tenant_id=$1',tab) into n using current_setting('test.tenant_a')::uuid;
  if n<>0 then raise exception 'test_tenant_isolation_failed'; end if;
 end loop;
end; $$;
select set_config('request.jwt.claim.sub',current_setting('test.user_a'),true);
do $$ begin
 begin
  perform public.save_school_record(current_setting('test.tenant_a')::uuid,'students',null,null,'{"code":"cashier","first_name":"A","last_name":"B"}');
  raise exception 'test_cashier_write_allowed';
 exception when insufficient_privilege then null; end;
 if exists(select 1 from public.students) then raise exception 'test_cashier_read_allowed'; end if;
end; $$;
reset role;

-- A failing audit insert must roll back the business mutation, not return success.
reset role;
create function pg_temp.fail_school_audit() returns trigger language plpgsql as $$
begin if new.action like 'school.%' then raise exception 'school_audit_test_failure'; end if;return new;end;$$;
create trigger z_school_audit_failure before insert on public.audit_events for each row execute function pg_temp.fail_school_audit();
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('test.school_actor'),true);
do $$ begin
 begin
  perform public.save_school_record(current_setting('test.tenant_a')::uuid,'students',null,null,'{"code":"rollback","first_name":"No","last_name":"Commit"}');
  raise exception 'test_audit_failure_not_atomic';
 exception when raise_exception then if sqlerrm<>'school_audit_test_failure' then raise; end if; end;
 if exists(select 1 from public.students where code='rollback') then raise exception 'test_audit_failure_retained_row'; end if;
end;$$;
reset role;
drop trigger z_school_audit_failure on public.audit_events;
-- Revoke effective permission after a preview: the final commit must still fail.
delete from public.role_permissions where role_id=(select id from public.roles where key='registrar') and permission_id=(select id from public.permissions where key='imports.commit');
set local role authenticated;
select set_config('request.jwt.claim.sub',current_setting('test.school_actor'),true);
do $$ begin
 begin
  perform public.commit_school_import(current_setting('test.tenant_a')::uuid,'students',gen_random_uuid(),clock_timestamp()+interval '14 minutes',current_setting('test.school_rows')::jsonb);
  raise exception 'test_revoked_import_allowed';
 exception when insufficient_privilege then null; end;
end;$$;
reset role;
insert into public.role_permissions(role_id,permission_id) select r.id,p.id from public.roles r cross join public.permissions p where r.key='registrar' and p.key='imports.commit';
