begin;

insert into public.permissions (key, description) values
  ('invoices.read', 'Read invoice drafts'),
  ('invoices.manage', 'Manage invoice drafts');
insert into public.role_permissions (role_id, permission_id)
select r.id, p.id from public.roles r cross join public.permissions p
where r.key = 'tenant_admin' and p.key in ('invoices.read', 'invoices.manage');

alter table public.enrollments add unique (tenant_id, id, year_id);
alter table public.academic_terms add unique (tenant_id, id, year_id);
alter table public.fee_rule_versions add unique (tenant_id, id, fee_id, year_id);

create table public.invoice_drafts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  enrollment_id uuid not null,
  year_id uuid not null,
  term_id uuid,
  period_key text generated always as
    (case when term_id is null then 'year:' || year_id::text
          else 'term:' || term_id::text end) stored,
  billing_date date not null check (isfinite(billing_date)),
  currency text not null,
  minor_unit_scale smallint not null,
  revision bigint not null default 1 check (revision > 0),
  creation_key uuid not null,
  created_by uuid not null references auth.users (id),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  discarded_at timestamptz,
  discarded_by uuid references auth.users (id),
  foreign key (tenant_id, enrollment_id, year_id)
    references public.enrollments (tenant_id, id, year_id),
  foreign key (tenant_id, term_id, year_id)
    references public.academic_terms (tenant_id, id, year_id),
  unique (tenant_id, id, enrollment_id, year_id, currency, minor_unit_scale),
  unique (tenant_id, id, enrollment_id),
  unique (tenant_id, created_by, creation_key),
  check ((currency, minor_unit_scale) in (('XOF', 0), ('USD', 2), ('EUR', 2))),
  check ((discarded_at is null) = (discarded_by is null))
);

create unique index invoice_drafts_active_period
on public.invoice_drafts (tenant_id, enrollment_id, year_id, currency, period_key)
where discarded_at is null;

create table public.invoice_draft_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  draft_id uuid not null,
  enrollment_id uuid not null,
  year_id uuid not null,
  currency text not null,
  minor_unit_scale smallint not null,
  snapshot_revision bigint not null check (snapshot_revision > 0),
  fee_id uuid not null,
  rule_version_id uuid not null,
  occurrence_key text not null,
  label_fr text not null check (length(btrim(label_fr)) between 1 and 120),
  label_en text not null check (length(btrim(label_en)) between 1 and 120),
  base_minor bigint not null check (base_minor between 0 and 999999999999999),
  reduction_minor bigint not null default 0 check (reduction_minor between 0 and base_minor),
  penalty_minor bigint not null default 0 check (penalty_minor between 0 and 999999999999999),
  total_minor bigint generated always as (base_minor - reduction_minor + penalty_minor) stored,
  adjustment_kind text check (adjustment_kind in ('fixed', 'percent', 'penalty')),
  adjustment_value bigint check (adjustment_value between 1 and 999999999999999),
  adjustment_reason text check (length(btrim(adjustment_reason)) between 1 and 500),
  check ((adjustment_kind is null) = (adjustment_value is null)),
  check ((adjustment_kind is null) = (adjustment_reason is null)),
  check (total_minor between 0 and 999999999999999),
  check ((reduction_minor = 0 and penalty_minor = 0) or adjustment_reason is not null),
  foreign key (tenant_id, draft_id, enrollment_id, year_id, currency, minor_unit_scale)
    references public.invoice_drafts (tenant_id, id, enrollment_id, year_id, currency, minor_unit_scale),
  foreign key (tenant_id, rule_version_id, fee_id, year_id)
    references public.fee_rule_versions (tenant_id, id, fee_id, year_id),
  unique (tenant_id, draft_id, snapshot_revision, fee_id, occurrence_key)
);

create table app_private.invoice_fee_reservations (
  tenant_id uuid not null,
  enrollment_id uuid not null,
  fee_id uuid not null,
  occurrence_key text not null,
  draft_id uuid not null,
  primary key (tenant_id, enrollment_id, fee_id, occurrence_key),
  foreign key (tenant_id, draft_id, enrollment_id)
    references public.invoice_drafts (tenant_id, id, enrollment_id),
  foreign key (tenant_id, fee_id) references public.fee_definitions (tenant_id, id)
);
create index invoice_fee_reservations_draft
on app_private.invoice_fee_reservations (tenant_id, draft_id);

alter table public.invoice_drafts enable row level security;
alter table public.invoice_draft_lines enable row level security;
alter table app_private.invoice_fee_reservations enable row level security;
revoke all on public.invoice_drafts, public.invoice_draft_lines,
  app_private.invoice_fee_reservations from public, anon, authenticated;
grant select on public.invoice_drafts, public.invoice_draft_lines to authenticated;
create policy invoice_draft_read on public.invoice_drafts for select to authenticated
using (public.current_user_has_permission(tenant_id, 'invoices.read'));
create policy invoice_draft_line_read on public.invoice_draft_lines for select to authenticated
using (public.current_user_has_permission(tenant_id, 'invoices.read'));

commit;
