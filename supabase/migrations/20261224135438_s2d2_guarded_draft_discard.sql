begin;

-- The server supplies an actor obtained from the verified user session.
-- This guard runs again inside each service-only financial transaction.
create function app_private.require_invoice_manager(actor_id uuid, target_tenant uuid)
returns void language plpgsql set search_path = '' as $$
declare
  actor_membership uuid;
begin
  select m.id into actor_membership
  from public.memberships m
  join public.tenants t on t.id = m.tenant_id
  where m.user_id = actor_id and m.tenant_id = target_tenant
    and m.status = 'active' and t.status = 'active'
  for share of m, t;

  if actor_membership is null or not exists (
    select 1
    from public.membership_roles mr
    join public.role_permissions rp on rp.role_id = mr.role_id
    join public.permissions p on p.id = rp.permission_id
    where mr.membership_id = actor_membership and p.key = 'invoices.manage'
  ) then
    raise insufficient_privilege using message = 'invoice_access_denied';
  end if;
end;
$$;

revoke all on function app_private.require_invoice_manager(uuid, uuid)
from public, anon, authenticated, service_role;

create function public.discard_invoice_draft(
  actor_id uuid,
  target_tenant uuid,
  target_draft uuid,
  expected_revision bigint
)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  new_revision bigint;
begin
  perform app_private.require_invoice_manager(actor_id, target_tenant);
  if expected_revision is null or expected_revision < 1 then
    raise check_violation using message = 'invalid_invoice_revision';
  end if;

  update public.invoice_drafts d
  set discarded_at = clock_timestamp(), discarded_by = actor_id,
      updated_at = clock_timestamp(), revision = d.revision + 1
  where d.tenant_id = target_tenant and d.id = target_draft
    and d.discarded_at is null and d.revision = expected_revision
  returning d.revision into new_revision;

  if new_revision is null then
    raise serialization_failure using message = 'invoice_draft_unavailable_or_stale';
  end if;

  delete from app_private.invoice_fee_reservations r
  where r.tenant_id = target_tenant and r.draft_id = target_draft;

  insert into public.audit_events
    (tenant_id, actor_user_id, action, target_type, target_id, metadata)
  values (target_tenant, actor_id, 'invoice.draft_discarded', 'invoice_drafts',
          target_draft, jsonb_build_object('revision', new_revision));

  return new_revision;
end;
$$;

revoke all on function public.discard_invoice_draft(uuid, uuid, uuid, bigint)
from public, anon, authenticated, service_role;
grant execute on function public.discard_invoice_draft(uuid, uuid, uuid, bigint)
to service_role;

commit;
