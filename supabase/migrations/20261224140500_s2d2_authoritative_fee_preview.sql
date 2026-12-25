begin;

create or replace function public.resolve_invoice_draft_fees(
  actor_id uuid, target_tenant uuid, target_enrollment uuid,
  target_year uuid, target_term uuid, billing_day date,
  draft_currency text, current_draft uuid
)
returns table (
  fee_id uuid, rule_version_id uuid, occurrence_key text,
  label_fr text, label_en text, amount_minor bigint, mandatory boolean,
  availability text
)
language plpgsql security definer set search_path = '' as $$
declare
  selected record;
  found_count int := 0;
begin
  perform app_private.require_invoice_manager(actor_id, target_tenant);
  if draft_currency is null or draft_currency not in ('XOF', 'USD', 'EUR')
    or billing_day is null or not isfinite(billing_day)
    or not exists (
      select 1 from public.enrollments e
      join public.academic_years y on (y.tenant_id, y.id) = (e.tenant_id, e.year_id)
      where (e.tenant_id, e.id, e.year_id) = (target_tenant, target_enrollment, target_year)
        and billing_day between y.starts_on and y.ends_on
    )
    or (target_term is not null and not exists (
      select 1 from public.academic_terms t
      where (t.tenant_id, t.id, t.year_id) = (target_tenant, target_term, target_year)
        and t.status = 'active' and billing_day between t.starts_on and t.ends_on
    )) then
    raise check_violation using message = 'invoice_academic_context_invalid';
  end if;

  for selected in
  with matched as (
    select v.*, c.cadence is null as quarantined,
      case v.cadence when 'once' then 'year:' || target_year::text
                     else 'term:' || target_term::text end as occurrence,
      row_number() over (
        partition by v.fee_id
        order by array_position(array['student','class','category','level','program','year'], v.scope)
      ) as priority, count(*) over (partition by v.fee_id, v.scope) as scope_count
    from public.enrollments e
    join public.fee_rule_versions v on (v.tenant_id, v.year_id) = (e.tenant_id, e.year_id)
    join public.fee_definitions f on (f.tenant_id, f.id) = (v.tenant_id, v.fee_id)
    join app_private.fee_year_cadences c
      on (c.tenant_id, c.fee_id, c.year_id) = (v.tenant_id, v.fee_id, v.year_id)
    left join public.enrollment_billing_categories ec
      on (ec.tenant_id, ec.enrollment_id) = (e.tenant_id, e.id)
    where (e.tenant_id, e.id) = (target_tenant, target_enrollment)
      and f.archived_at is null and billing_day between v.starts_on and v.ends_on
      and case v.scope
        when 'student' then e.student_id = v.scope_id
        when 'class' then e.class_id = v.scope_id
        when 'category' then ec.category_id = v.scope_id
        when 'level' then e.level_id = v.scope_id
        when 'program' then e.program_id = v.scope_id
        else true end
  ), ranked as (
    select m.*, max(m.scope_count) over (partition by m.fee_id) as max_scope_count
    from matched m
  )
  select v.fee_id, v.id, v.occurrence, v.label_fr, v.label_en, v.amount_minor, v.mandatory, v.max_scope_count,
    case when v.quarantined then 'quarantined'
         when v.currency <> draft_currency then 'other_currency'
         when v.occurrence is null then 'term_required'
         when r.draft_id is not null and r.draft_id is distinct from current_draft then 'reserved'
         else 'available' end as status
  from ranked v
  left join app_private.invoice_fee_reservations r
    on (r.tenant_id, r.enrollment_id, r.fee_id, r.occurrence_key) =
       (target_tenant, target_enrollment, v.fee_id, v.occurrence)
  where v.priority = 1
  order by v.fee_id
  loop
    if selected.max_scope_count > 1 then
      raise check_violation using message = 'invoice_fee_applicability_ambiguous';
    end if;
    found_count := found_count + 1;
    if found_count > 500 then
      raise check_violation using message = 'invoice_fee_preview_limit';
    end if;
    return query select selected.fee_id, selected.id, selected.occurrence,
      selected.label_fr, selected.label_en, selected.amount_minor, selected.mandatory,
      selected.status;
  end loop;
end;
$$;

revoke all on function public.resolve_invoice_draft_fees(uuid, uuid, uuid, uuid, uuid, date, text, uuid)
from public, anon, authenticated, service_role;
grant execute on function public.resolve_invoice_draft_fees(uuid, uuid, uuid, uuid, uuid, date, text, uuid)
to service_role;

-- Only the browser-facing projection serializes money. Save and recalculation
-- continue to consume exact bigint values from the same guarded resolver.
create function public.preview_invoice_draft_fees(
  actor_id uuid, target_tenant uuid, target_enrollment uuid,
  target_year uuid, target_term uuid, billing_day date,
  draft_currency text, current_draft uuid
)
returns table (
  fee_id uuid, rule_version_id uuid, occurrence_key text,
  label_fr text, label_en text, amount_minor text, currency text,
  mandatory boolean, availability text
)
language sql security definer set search_path = '' as $$
  select r.fee_id, r.rule_version_id, r.occurrence_key, r.label_fr, r.label_en,
    r.amount_minor::text, v.currency, r.mandatory, r.availability
  from public.resolve_invoice_draft_fees(
    actor_id, target_tenant, target_enrollment, target_year, target_term,
    billing_day, draft_currency, current_draft
  ) r
  join public.fee_rule_versions v
    on (v.tenant_id, v.id) = (target_tenant, r.rule_version_id);
$$;

revoke all on function public.preview_invoice_draft_fees(uuid, uuid, uuid, uuid, uuid, date, text, uuid)
from public, anon, authenticated, service_role;
grant execute on function public.preview_invoice_draft_fees(uuid, uuid, uuid, uuid, uuid, date, text, uuid)
to service_role;

commit;
