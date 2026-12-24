import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import pg from "pg";
import { databaseTestOptions, loopbackUrl } from "./ci/environment.mjs";

if (process.env.DATABASE_TEST_LOCAL !== "1")
  throw new Error("Requires a disposable local database reset to S2-D1.");
loopbackUrl(process.env.DATABASE_URL, ["postgres:", "postgresql:"]);
const options = databaseTestOptions(process.env);
const [setup, first, second] = Array.from(
  { length: 3 },
  () => new pg.Client(options),
);
await Promise.all([setup.connect(), first.connect(), second.connect()]);
try {
  const {
    rows: [baseline],
  } = await setup.query(
    "select to_regclass('app_private.fee_year_cadences') is null as ready",
  );
  assert.equal(baseline.ready, true);
  await setup.query("begin");
  await setup.query(
    readFileSync("supabase/tests/tenant_isolation.sql", "utf8"),
  );
  const {
    rows: [fixture],
  } = await setup.query(
    "select current_setting('test.user_b') as actor, current_setting('test.tenant_b') as tenant",
  );
  const { actor, tenant } = fixture;
  const {
    rows: [year],
  } = await setup.query(
    "insert into academic_years(tenant_id,code,name,starts_on,ends_on) values($1,'upgrade','Synthetic year',current_date,current_date+100) returning id",
    [tenant],
  );
  const asActor = async (client) => {
    await client.query("set local role authenticated");
    await client.query("select set_config('request.jwt.claim.sub',$1,true)", [
      actor,
    ]);
  };
  await asActor(setup);
  const { rows: fees } = await setup.query(
    "insert into fee_definitions(tenant_id,code) values($1,'historical'),($1,'conflicting-race'),($1,'compatible-race') returning id,code",
    [tenant],
  );
  const fee = (code) => fees.find((row) => row.code === code).id;
  const insert = (client, id, cadence, day) =>
    client.query(
      `insert into fee_rule_versions
      (tenant_id,fee_id,year_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence)
      values ($1,$2,$3,current_date+$4::int,current_date+$4::int,'XOF',100,'Frais','Fee',true,$5)`,
      [tenant, id, year.id, day, cadence],
    );
  await insert(setup, fee("historical"), "once", 5);
  await insert(setup, fee("historical"), "term", 6);
  await setup.query("commit");
  const snapshot = async () =>
    (
      await setup.query(
        `select
      (select jsonb_agg(to_jsonb(v) order by v.id) from fee_rule_versions v where v.fee_id=$1) as rules,
      (select jsonb_agg(to_jsonb(a) order by a.id) from audit_events a where a.tenant_id=$2) as audit`,
        [fee("historical"), tenant],
      )
    ).rows[0];
  const before = await snapshot();
  await setup.query(
    readFileSync(
      "supabase/migrations/20261224131402_s2d2_fee_cadence_integrity.sql",
      "utf8",
    ),
  );
  assert.deepEqual(await snapshot(), before);
  const { rows: markers } = await setup.query(
    "select cadence from app_private.fee_year_cadences where tenant_id=$1",
    [tenant],
  );
  assert.deepEqual(markers, [{ cadence: null }]);
  const rejected = (message) => (error) =>
    error.code === "23514" && error.message === message;
  for (const [client, cadence] of [
    [first, "once"],
    [second, "term"],
  ]) {
    await client.query("begin");
    await asActor(client);
    await assert.rejects(
      insert(client, fee("historical"), cadence, 7),
      rejected("fee_year_cadence_quarantined"),
    );
    await client.query("rollback");
  }
  assert.deepEqual(await snapshot(), before);
  const race = async (code, latterCadence) => {
    for (const client of [first, second]) {
      await client.query("begin");
      await asActor(client);
    }
    await insert(first, fee(code), "once", 10);
    const pending = insert(second, fee(code), latterCadence, 11).then(
      () => null,
      (error) => error,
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
    const result = await pending;
    assert.equal(blocked, true, "second transaction must overlap the first");
    if (latterCadence === "once") assert.equal(result, null);
    else assert.equal(rejected("fee_year_cadence_locked")(result), true);
    await second.query(result ? "rollback" : "commit");
    const {
      rows: [counts],
    } = await setup.query(
      `select (select count(*)::int from fee_rule_versions where fee_id=$1) as versions,
              (select count(*)::int from audit_events where tenant_id=$2
               and action='fee.version_created' and metadata->'after'->>'fee_id'=$1::text) as audited,
              (select cadence from app_private.fee_year_cadences where fee_id=$1) as cadence`,
      [fee(code), tenant],
    );
    const expected = latterCadence === "once" ? 2 : 1;
    assert.deepEqual(counts, {
      versions: expected,
      audited: expected,
      cadence: "once",
    });
  };
  await race("conflicting-race", "term");
  await race("compatible-race", "once");
  console.log(
    "Historical cadence quarantine, preservation, and concurrent enforcement: passed",
  );
} finally {
  await Promise.all([setup.end(), first.end(), second.end()]);
}
