import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { createRequire } from "node:module";
import { expect, test } from "./fixtures";

const { Client } = createRequire(process.cwd() + "/package.json")("pg") as {
  Client: new (options: { connectionString: string }) => {
    connect(): Promise<void>;
    query(
      sql: string,
      params?: readonly (string | boolean)[],
    ): Promise<{ rows: { id: string }[] }>;
    end(): Promise<void>;
  };
};
const env = process.env;
if (env.CI_ENFORCE_INTEGRATION === "1") {
  const api = new URL(env.NEXT_PUBLIC_SUPABASE_URL ?? "");
  const database = new URL(env.DATABASE_URL ?? "");
  if (
    env.DATABASE_TEST_LOCAL !== "1" ||
    api.origin !== "http://127.0.0.1:54321" ||
    database.protocol !== "postgresql:" ||
    database.hostname !== "127.0.0.1" ||
    !env.SUPABASE_SECRET_KEY ||
    !env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    !env.CI_TEST_PASSWORD
  ) {
    throw new Error(
      "Invoice browser fixtures require the disposable local stack.",
    );
  }
  test.use({ trace: "off", screenshot: "off", video: "off" });

  for (const locale of ["fr", "en"] as const) {
    for (const width of [1280, 312]) {
      test(`Invoice drafts ${locale} at ${width}px: preview, reserve, reopen, recalculate and discard`, async ({
        page,
      }) => {
        test.setTimeout(90000);
        const tr = (fr: string, en: string) => (locale === "fr" ? fr : en);
        const options = {
          auth: { persistSession: false, autoRefreshToken: false },
        };
        const admin = createClient(
          api.origin,
          env.SUPABASE_SECRET_KEY!,
          options,
        );
        const client = createClient(
          api.origin,
          env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
          options,
        );
        const email = `invoice-${randomUUID()}@example.invalid`;
        const password = env.CI_TEST_PASSWORD!;
        const created = await admin.auth.admin.createUser({
          email,
          password,
          email_confirm: true,
        });
        if (created.error || !created.data.user)
          throw new Error("Invoice browser account fixture failed");
        const actor = created.data.user.id;
        const db = new Client({ connectionString: database.href });
        try {
          expect(
            (await client.auth.signInWithPassword({ email, password })).error,
          ).toBeNull();
          const tenant = await client.rpc("create_tenant_with_admin", {
            tenant_name: "Invoice browser fixture",
            tenant_slug: `invoice-${randomUUID()}`,
            tenant_country: "TG",
            tenant_base_currency: "XOF",
            tenant_timezone: "Africa/Lome",
            tenant_default_locale: locale,
            actor_user_id: actor,
          });
          if (tenant.error || typeof tenant.data !== "string")
            throw new Error("Invoice browser tenant fixture failed");

          await db.connect();
          await db.query("begin");
          const {
            rows: [year],
          } = await db.query(
            "insert into academic_years(tenant_id,code,name,starts_on,ends_on) values($1,'billing','Billing year',current_date,current_date+30) returning id",
            [tenant.data],
          );
          const {
            rows: [level],
          } = await db.query(
            "insert into academic_levels(tenant_id,code,name) values($1,'level','Level') returning id",
            [tenant.data],
          );
          const {
            rows: [student],
          } = await db.query(
            "insert into students(tenant_id,code,first_name,last_name) values($1,'invoice-student','Synthetic','Student') returning id",
            [tenant.data],
          );
          await db.query(
            "insert into enrollments(tenant_id,student_id,year_id,level_id,status) values($1,$2,$3,$4,'active')",
            [tenant.data, student.id, year.id, level.id],
          );
          await db.query("select set_config('request.jwt.claim.sub',$1,true)", [
            actor,
          ]);
          await db.query("set local role authenticated");
          for (const fee of [
            {
              code: "tuition",
              fr: "Scolarité",
              en: "Tuition",
              mandatory: true,
            },
            {
              code: "materials",
              fr: "Fournitures",
              en: "Materials",
              mandatory: false,
            },
          ]) {
            const {
              rows: [definition],
            } = await db.query(
              "insert into fee_definitions(tenant_id,code) values($1,$2) returning id",
              [tenant.data, fee.code],
            );
            await db.query(
              "insert into fee_rule_versions(tenant_id,fee_id,year_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence) values($1,$2,$3,current_date,current_date+30,'XOF',5000,$4,$5,$6,'once')",
              [
                tenant.data,
                definition.id,
                year.id,
                fee.fr,
                fee.en,
                fee.mandatory,
              ],
            );
          }
          const {
            rows: [external],
          } = await db.query(
            "insert into fee_definitions(tenant_id,code) values($1,'currency-obligation') returning id",
            [tenant.data],
          );
          await db.query(
            "insert into fee_rule_versions(tenant_id,fee_id,year_id,student_id,starts_on,ends_on,currency,amount_minor,label_fr,label_en,mandatory,cadence) values($1,$2,$3,null,current_date,current_date+30,'XOF',25,'Défaut','Default',true,'once'),($1,$2,$3,$4,current_date,current_date+30,'USD',999999999999999,'Activité','Activity',true,'once')",
            [tenant.data, external.id, year.id, student.id],
          );
          await db.query("commit");

          await page.setViewportSize({ width, height: 844 });
          await page.goto(`/login?locale=${locale}`);
          await page
            .getByLabel(tr("Adresse e-mail", "Email address"))
            .fill(email);
          await page
            .getByLabel(tr("Mot de passe", "Password"), { exact: true })
            .fill(password);
          await page
            .getByRole("button", {
              name: tr("Se connecter", "Sign in"),
              exact: true,
            })
            .click();
          await expect(page).toHaveURL(/dashboard/);
          await page.goto(`/dashboard/billing/drafts?locale=${locale}`);
          const heading = page.getByRole("heading", {
            name: tr("Brouillons de factures", "Invoice drafts"),
            exact: true,
          });
          await expect(heading).toBeVisible();
          const status = page
            .getByRole("status")
            .and(page.locator('[aria-live="polite"]'));
          const button = (fr: string, en: string) =>
            page.getByRole("button", { name: tr(fr, en), exact: true });
          const preview = button("Prévisualiser les frais", "Preview fees");
          await preview.focus();
          await expect(preview).toBeFocused();
          await page.keyboard.press("Enter");
          await expect(status).toHaveText(
            tr("Vérifiez les champs.", "Check the fields."),
          );
          const enrollment = page.getByLabel(
            tr("Inscription et année", "Enrollment and academic year"),
          );
          await enrollment.selectOption({ index: 1 });
          await expect(enrollment.locator("option:checked")).toContainText(
            "Synthetic Student",
          );
          await page
            .getByLabel(tr("Date de facturation", "Billing date"))
            .fill(
              new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10),
            );
          await preview.click();
          const fees = page.getByRole("region", {
            name: tr("Aperçu des frais", "Fee preview"),
          });
          await expect(
            fees.getByText(
              tr("Disponible · Obligatoire", "Available · Mandatory"),
              { exact: true },
            ),
          ).toBeVisible();
          await expect(
            fees.getByText(
              tr(
                "Brouillon requis en USD · Obligatoire",
                "Draft required in USD · Mandatory",
              ),
            ),
          ).toBeVisible();
          await expect(
            fees.getByText(tr("9999999999999,99 USD", "9999999999999.99 USD")),
          ).toBeVisible();
          await expect(
            fees.getByRole("heading", {
              name: tr("Défaut", "Default"),
              exact: true,
            }),
          ).toHaveCount(0);
          const optional = fees.getByRole("checkbox", {
            name: tr("Inclure Fournitures", "Include Materials"),
          });
          await optional.focus();
          await page.keyboard.press("Space");
          await expect(optional).toBeChecked();
          const value = fees
            .getByLabel(tr("Valeur", "Value"), { exact: true })
            .first();
          const reason = fees
            .getByLabel(tr("Motif", "Reason"), { exact: true })
            .first();
          await fees
            .getByRole("combobox", {
              name: tr("Ajustement", "Adjustment"),
              exact: true,
            })
            .first()
            .selectOption("percent");
          await value.fill(tr("2,50", "2.50"));
          await reason.fill("Synthetic adjustment");
          await button("Créer le brouillon", "Create draft").click();
          const saved = tr("Brouillon enregistré.", "Draft updated.");
          await expect(status).toHaveText(saved);
          const draft = page.getByRole("button", {
            name: /invoice-student.*XOF/,
          });
          await expect(draft).toBeVisible();
          await button("Nouveau brouillon", "New draft").click();
          await preview.click();
          await expect(
            fees.getByText(
              locale === "fr"
                ? /Déjà réservé dans un autre brouillon/
                : /Reserved in another draft/,
            ),
          ).toHaveCount(2);
          await draft.click();
          await preview.click();
          await expect(optional).toBeChecked();
          await expect(value).toHaveValue(tr("2,50", "2.50"));
          await expect(reason).toHaveValue("Synthetic adjustment");
          await value.fill(tr("3,50", "3.50"));
          await button("Recalculer explicitement", "Recalculate draft").click();
          await expect(status).toHaveText(saved);
          await preview.click();
          await expect(value).toHaveValue(tr("3,50", "3.50"));
          await value.fill(tr("4,50", "4.50"));
          await button("Recalculer explicitement", "Recalculate draft").click();
          await expect(status).toHaveText(saved);
          await preview.click();
          await expect(value).toHaveValue(tr("4,50", "4.50"));
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth),
          ).toBeLessThanOrEqual(width);
          const discard = button("Abandonner le brouillon", "Discard draft");
          await expect(discard).toBeDisabled();
          await page
            .getByRole("checkbox", {
              name: tr(
                "Confirmer l’abandon du brouillon",
                "Confirm discard of draft",
              ),
            })
            .check();
          await discard.click();
          await expect(status).toHaveText(saved);
          await expect(draft).toHaveCount(0);
          if (locale === "en" && width === 312) {
            await db.query(
              "with extra as (insert into students(tenant_id,code,first_name,last_name) select $1,'more-'||n,'Additional','Student' from generate_series(1,26) n returning id) insert into enrollments(tenant_id,student_id,year_id,level_id,status) select $1,id,$2,$3,'active' from extra",
              [tenant.data, year.id, level.id],
            );
            await db.query(
              "select save_invoice_draft($1,$2,e.id,$3,null,current_date+2,'XOF',null,null,gen_random_uuid(),array[]::uuid[],'{}'::jsonb) from enrollments e join students s on (s.tenant_id,s.id)=(e.tenant_id,e.student_id) where e.tenant_id=$2 and s.code like 'more-%'",
              [actor, tenant.data, year.id],
            );
            await page.reload();
            const enrollmentPages = page.getByRole("navigation", {
              name: "Enrollment pages",
            });
            const draftPages = page.getByRole("navigation", {
              name: "Draft pages",
            });
            await expect(enrollment.getByRole("option")).toHaveCount(26);
            await enrollmentPages.getByRole("link", { name: "Next" }).click();
            await expect(enrollment.getByRole("option")).toHaveCount(3);
            await draftPages.getByRole("link", { name: "Next" }).click();
            await expect(
              page.getByRole("button", { name: /more-.*XOF/ }),
            ).toHaveCount(1);
            await page.getByRole("button", { name: /more-.*XOF/ }).click();
            await expect(page.getByText("Tuition · 5000 XOF")).toBeVisible();
            await expect(enrollment).toBeDisabled();
          }
        } finally {
          await db.end();
          await admin.auth.admin.deleteUser(actor);
        }
      });
    }
  }
}
