begin;
alter table public.invoice_drafts add column creation_digest text;

create function public.save_invoice_draft(
  actor_id uuid, target_tenant uuid, target_enrollment uuid,
  target_year uuid, target_term uuid, billing_day date, draft_currency text,
  target_draft uuid, expected_revision bigint, request_key uuid,
  optional_fees uuid[], adjustments jsonb
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  draft public.invoice_drafts%rowtype;
  selected record;
  next_revision bigint;
  digest text;
  scale smallint := case when draft_currency = 'XOF' then 0 else 2 end;
  adjustment jsonb;
  adjustment_value bigint;
  reduction bigint;
  penalty bigint;
  reason text;
  processed uuid[] := array[]::uuid[];
begin
  perform app_private.require_invoice_manager(actor_id, target_tenant);
  if optional_fees is null or cardinality(optional_fees) > 500
    or adjustments is null or jsonb_typeof(adjustments) <> 'object'
    or octet_length(adjustments::text) > 128000
    or (target_draft is null and (request_key is null or expected_revision is not null))
    or (target_draft is not null and (expected_revision is null or expected_revision < 1)) then
    raise check_violation using message = 'invoice_input_invalid';
  end if;

  -- Serialize changes to the same enrollment and its occurrence reservations.
  perform 1 from public.enrollments e
  where (e.tenant_id, e.id, e.year_id) = (target_tenant, target_enrollment, target_year)
  for update;
  if not found then raise insufficient_privilege using message = 'invoice_access_denied'; end if;

  if target_draft is null then
    digest := encode(extensions.digest(jsonb_build_array(
      target_enrollment, target_year, target_term, billing_day, draft_currency,
      to_jsonb(array(select distinct id from unnest(optional_fees) id order by id)),
      adjustments)::text, 'sha256'), 'hex');
    select * into draft from public.invoice_drafts d
    where (d.tenant_id, d.created_by, d.creation_key) = (target_tenant, actor_id, request_key);
    if found then
      if draft.creation_digest is distinct from digest or draft.discarded_at is not null then
        raise unique_violation using message = 'invoice_request_conflict';
      end if;
      return draft.id;
    end if;
    insert into public.invoice_drafts
      (tenant_id, enrollment_id, year_id, term_id, billing_date, currency,
       minor_unit_scale, creation_key, created_by, creation_digest)
    values (target_tenant, target_enrollment, target_year, target_term, billing_day,
            draft_currency, scale, request_key, actor_id, digest)
    returning * into draft;
    next_revision := 1;
  else
    update public.invoice_drafts d
    set term_id = target_term, billing_date = billing_day,
        revision = d.revision + 1, updated_at = clock_timestamp()
    where (d.tenant_id, d.id, d.enrollment_id, d.year_id, d.currency) =
          (target_tenant, target_draft, target_enrollment, target_year, draft_currency)
      and d.discarded_at is null and d.revision = expected_revision
    returning * into draft;
    if not found then
      raise serialization_failure using message = 'invoice_draft_unavailable_or_stale';
    end if;
    next_revision := draft.revision;
    delete from app_private.invoice_fee_reservations r
    where (r.tenant_id, r.draft_id) = (target_tenant, draft.id);
  end if;

  for selected in select * from public.resolve_invoice_draft_fees(
    actor_id, target_tenant, target_enrollment, target_year, target_term,
    billing_day, draft_currency, draft.id
  ) loop
    if selected.availability = 'quarantined' and selected.mandatory then
      raise check_violation using message = 'invoice_mandatory_cadence_quarantined';
    end if;
    if selected.availability = 'term_required' and selected.mandatory then
      raise check_violation using message = 'invoice_term_required';
    end if;
    if selected.availability <> 'available' then continue; end if;
    if not selected.mandatory and not (selected.fee_id = any(optional_fees)) then continue; end if;
    processed := array_append(processed, selected.fee_id);
    if cardinality(processed) > 500 then
      raise check_violation using message = 'invoice_line_limit';
    end if;

    adjustment := adjustments -> selected.fee_id::text;
    reduction := 0;
    penalty := 0;
    reason := null;
    adjustment_value := null;
    if adjustment is not null then
      reason := btrim(adjustment->>'reason');
      if jsonb_typeof(adjustment) <> 'object'
        or coalesce(adjustment->>'value', '') !~ '^[1-9][0-9]{0,14}$'
        or coalesce(length(reason), 0) not between 1 and 500 then
        raise check_violation using message = 'invoice_adjustment_invalid';
      end if;
      adjustment_value := (adjustment->>'value')::bigint;
      case adjustment->>'kind'
        when 'fixed' then reduction := least(selected.amount_minor, adjustment_value);
        when 'percent' then
          if adjustment_value > 10000 then
            raise check_violation using message = 'invoice_adjustment_invalid';
          end if;
          reduction := floor((selected.amount_minor::numeric * adjustment_value + 5000) / 10000)::bigint;
        when 'penalty' then penalty := adjustment_value;
        else raise check_violation using message = 'invoice_adjustment_invalid';
      end case;
    end if;

    insert into app_private.invoice_fee_reservations
      (tenant_id, enrollment_id, fee_id, occurrence_key, draft_id)
    values (target_tenant, target_enrollment, selected.fee_id, selected.occurrence_key, draft.id);
    insert into public.invoice_draft_lines
      (tenant_id, draft_id, enrollment_id, year_id, currency, minor_unit_scale,
       snapshot_revision, fee_id, rule_version_id, occurrence_key, label_fr, label_en,
       base_minor, reduction_minor, penalty_minor, adjustment_kind, adjustment_value, adjustment_reason)
    values (target_tenant, draft.id, target_enrollment, target_year, draft_currency, scale,
            next_revision, selected.fee_id, selected.rule_version_id, selected.occurrence_key,
            selected.label_fr, selected.label_en, selected.amount_minor, reduction, penalty, adjustment->>'kind', adjustment_value, reason);
  end loop;

  if cardinality(processed) = 0
    or exists (select 1 from unnest(optional_fees) f where f is null or not (f = any(processed)))
    or exists (
      select 1 from jsonb_object_keys(adjustments) k
      where not exists (select 1 from unnest(processed) f where f::text = k)
    ) then
    raise check_violation using message = 'invoice_selection_unavailable';
  end if;

  insert into public.audit_events
    (tenant_id, actor_user_id, action, target_type, target_id, metadata)
  values (target_tenant, actor_id,
          case when target_draft is null then 'invoice.draft_created' else 'invoice.draft_recalculated' end,
          'invoice_drafts', draft.id,
          jsonb_build_object('revision', next_revision, 'line_count', cardinality(processed)));
  return draft.id;
end;
$$;

revoke all on function public.save_invoice_draft(uuid, uuid, uuid, uuid, uuid, date, text, uuid, bigint, uuid, uuid[], jsonb)
from public, anon, authenticated, service_role;
grant execute on function public.save_invoice_draft(uuid, uuid, uuid, uuid, uuid, date, text, uuid, bigint, uuid, uuid[], jsonb)
to service_role;

commit;
