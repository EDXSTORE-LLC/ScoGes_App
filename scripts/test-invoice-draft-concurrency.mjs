import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { databaseTestOptions, loopbackUrl } from "./ci/environment.mjs";

if (
  process.env.CI_ENFORCE_INTEGRATION !== "1" ||
  process.env.DATABASE_TEST_LOCAL !== "1"
)
  throw new Error("Draft race fixtures require disposable local integration.");
loopbackUrl(process.env.DATABASE_URL, ["postgres:", "postgresql:"]);

const options = databaseTestOptions(process.env);
const [setup, first, second] = Array.from(
  { length: 3 },
  () => new pg.Client(options),
);
await Promise.all([setup.connect(), first.connect(), second.connect()]);
try {
  await setup.query("begin");
  for (const name of ["tenant_isolation", "sprint_1", "sprint_2_fees"])
    await setup.query(readFileSync("supabase/tests/" + name + ".sql", "utf8"));

  const {
    rows: [draft],
  } = await setup.query(
    "select * from invoice_drafts where tenant_id=current_setting('test.tenant_a')::uuid and discarded_at is null",
  );
  await setup.query(
    "insert into membership_roles(membership_id, role_id) select current_setting('test.membership_a')::uuid,id from roles where key='tenant_admin'",
  );
  const args = [
    draft.created_by,
    draft.tenant_id,
    draft.enrollment_id,
    draft.year_id,
  ];
  const discard = (client, id, revision) =>
    client.query("select public.discard_invoice_draft($1,$2,$3,$4)", [
      args[0],
      args[1],
      id,
      revision,
    ]);
  await discard(setup, draft.id, draft.revision);
  const {
    rows: [term],
  } = await setup.query(
    "insert into academic_terms(tenant_id,year_id,code,name,starts_on,ends_on) values($1,$2,'invoice-race','Synthetic term',$3,$3) returning id",
    [args[1], args[3], draft.billing_date],
  );
  await setup.query("commit");

  const save = (
    client,
    {
      key = null,
      id = null,
      revision = null,
      period = null,
      date = draft.billing_date,
    },
  ) =>
    client.query(
      "select public.save_invoice_draft($1,$2,$3,$4,$5,$6,'XOF',$7,$8,$9,array[]::uuid[],'{}'::jsonb) as id",
      [...args, period, date, id, revision, key],
    );
  const race = async (winner, competitor) => {
    for (const client of [first, second]) {
      await client.query("begin");
      await client.query("set local role service_role");
      await client.query("set local statement_timeout = '10s'");
    }
    const result = await winner(first);
    const pending = competitor(second).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    let blocked = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const {
        rows: [state],
      } = await setup.query(
        "select $1::int = any(pg_blocking_pids($2::int)) as blocked",
        [first.processID, second.processID],
      );
      if (state.blocked) {
        blocked = true;
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await first.query("commit");
    const outcome = await pending;
    await second.query(outcome.error ? "rollback" : "commit");
    assert.equal(
      blocked,
      true,
      "operations did not overlap at the database lock",
    );
    return { result, ...outcome };
  };

  const key = randomUUID();
  const replay = await race(
    (client) => save(client, { key }),
    (client) => save(client, { key }),
  );
  const id = replay.result.rows[0].id;
  assert.equal(replay.value?.rows[0].id, id);

  await discard(setup, id, 1);
  const competing = await race(
    (client) => save(client, { key: randomUUID() }),
    (client) => save(client, { key: randomUUID(), period: term.id }),
  );
  const active = competing.result.rows[0].id;
  assert.equal(competing.error?.message, "invoice_selection_unavailable");

  const revision = await race(
    (client) => save(client, { id: active, revision: 1 }),
    (client) => discard(client, active, 1),
  );
  assert.equal(revision.error?.code, "40001");
  const state = await setup.query(
    `select d.revision::int, d.discarded_at,
       (select count(*)::int from invoice_drafts where tenant_id=d.tenant_id and discarded_at is null) as active,
       (select count(*)::int from app_private.invoice_fee_reservations where tenant_id=d.tenant_id) as reservations,
       (select count(*)::int from invoice_draft_lines where draft_id=d.id) as snapshots,
       (select count(*)::int from audit_events where tenant_id=d.tenant_id and action like 'invoice.%') as audits,
       (select bool_and(actor_user_id=$2) from audit_events where tenant_id=d.tenant_id and action like 'invoice.%') as attributed
     from invoice_drafts d where d.id=$1`,
    [active, args[0]],
  );
  assert.deepEqual(state.rows[0], {
    revision: 2,
    discarded_at: null,
    active: 1,
    reservations: 1,
    snapshots: 2,
    audits: 8,
    attributed: true,
  });
  await setup.query("select set_config('request.jwt.claim.sub',$1,false)", [
    args[0],
  ]);
  const {
    rows: [termFee],
  } = await setup.query(
    "insert into fee_definitions(tenant_id,code) values($1,'invoice-term-fee') returning id",
    [args[1]],
  );
  await setup.query(
    "insert into fee_rule_versions(tenant_id,fee_id,year_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence) values($1,$2,$3,$4,$4::date+2,'XOF',100,'Terme','Term',true,'term')",
    [args[1], termFee.id, args[3], draft.billing_date],
  );
  for (const offset of [1, 2]) {
    const {
      rows: [period],
    } = await setup.query(
      "insert into academic_terms(tenant_id,year_id,code,name,starts_on,ends_on) values($1,$2,$3,$3,$4::date+$5::int,$4::date+$5::int) returning id, starts_on",
      [
        args[1],
        args[3],
        "invoice-term-" + (offset + 1),
        draft.billing_date,
        offset,
      ],
    );
    await save(setup, {
      key: randomUUID(),
      period: period.id,
      date: period.starts_on,
    });
  }
  await save(setup, { key: randomUUID(), period: term.id });
  await assert.rejects(save(setup, { key: randomUUID(), period: term.id }), {
    code: "23505",
    constraint: "invoice_drafts_active_period",
  });
  const {
    rows: [periods],
  } = await setup.query(
    "select count(*)::int as occurrences, count(distinct occurrence_key)::int as unique_occurrences from app_private.invoice_fee_reservations where tenant_id=$1 and fee_id=$2",
    [args[1], termFee.id],
  );
  assert.deepEqual(periods, { occurrences: 3, unique_occurrences: 3 });
  console.log(
    "Three distinct term slots and occurrences, with duplicate slot denial: passed",
  );
  console.log(
    "Overlapping invoice replay, occurrence reservation, and recalculation/discard: 3 passed",
  );
} finally {
  await Promise.all([setup.end(), first.end(), second.end()]);
}
