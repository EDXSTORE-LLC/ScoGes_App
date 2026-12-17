import { test, expect } from "./fixtures";
import { tabularWorkbook } from "../fixtures/xlsx";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { parseEnv } from "node:util";
import { existsSync, readFileSync } from "node:fs";
import { schoolText } from "@/modules/school/messages";
import { foundationText } from "@/i18n/foundation-messages";
const env = {
  ...(existsSync(".env.local")
    ? parseEnv(readFileSync(".env.local", "utf8"))
    : {}),
  ...process.env,
};
// Sprint 1 migrations are not deployed to hosted development by this task.
// These mandatory CI journeys use only the disposable project, never hosted fallback.
if (env.CI_ENFORCE_INTEGRATION === "1") {
  if (
    env.DATABASE_TEST_LOCAL !== "1" ||
    !env.SUPABASE_SECRET_KEY ||
    !env.CI_TEST_PASSWORD
  )
    throw Error("Sprint 1 requires isolated CI fixtures");
  const endpoint = new URL(env.NEXT_PUBLIC_SUPABASE_URL!);
  if (!["127.0.0.1", "localhost"].includes(endpoint.hostname))
    throw Error("Sprint 1 browser fixtures require loopback");
  test.use({ trace: "off", screenshot: "off", video: "off" });
  for (const locale of ["fr", "en"] as const) {
    test(`Sprint 1 ${locale}: academic records, family, enrollment history and safe CSV retry`, async ({
      page,
    }) => {
      // A full new vertical slice includes nine forms, import preview and commit.
      test.setTimeout(150000);
      const admin = createClient(
        env.NEXT_PUBLIC_SUPABASE_URL!,
        env.SUPABASE_SECRET_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      const email = `sprint1-${randomUUID()}@example.invalid`,
        password = env.CI_TEST_PASSWORD!;
      const created = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      });
      if (created.error || !created.data.user)
        throw Error("Sprint 1 fixture account failed");
      const userId = created.data.user.id;
      const client = createClient(
        env.NEXT_PUBLIC_SUPABASE_URL!,
        env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        { auth: { persistSession: false, autoRefreshToken: false } },
      );
      let tenantId: string | undefined;
      let foreignTenantId: string | undefined;
      try {
        expect(
          (await client.auth.signInWithPassword({ email, password })).error,
        ).toBeNull();
        const t = await client.rpc("create_tenant_with_admin", {
          tenant_name: "Sprint 1 fixture",
          tenant_slug: `s1-${randomUUID()}`,
          tenant_country: "TG",
          tenant_base_currency: "XOF",
          tenant_timezone: "Africa/Lome",
          tenant_default_locale: locale,
          actor_user_id: userId,
        });
        if (t.error || typeof t.data !== "string")
          throw Error("Sprint 1 fixture tenant failed");
        tenantId = t.data;
        await page.goto(`/login?locale=${locale}`);
        await page
          .getByLabel(locale === "fr" ? "Adresse e-mail" : "Email address")
          .fill(email);
        await page
          .getByLabel(locale === "fr" ? "Mot de passe" : "Password", {
            exact: true,
          })
          .fill(password);
        await page
          .getByRole("button", {
            name: locale === "fr" ? "Se connecter" : "Sign in",
            exact: true,
          })
          .click();
        await expect(page).toHaveURL(/dashboard/);
        const save = locale === "fr" ? "Enregistrer" : "Save",
          saved =
            locale === "fr" ? "Modification enregistrée." : "Changes saved.";
        const label = {
          code: locale === "fr" ? "Code interne" : "Internal code",
          name: locale === "fr" ? "Nom" : "Name",
          start: locale === "fr" ? "Date de début" : "Start date",
          end: locale === "fr" ? "Date de fin" : "End date",
          first: locale === "fr" ? "Prénom" : "Given name",
          last: locale === "fr" ? "Nom de famille" : "Family name",
          year: locale === "fr" ? "Année scolaire" : "Academic year",
          level: locale === "fr" ? "Niveau" : "Level",
          group: locale === "fr" ? "Classe / groupe" : "Class / group",
          student: locale === "fr" ? "Élève" : "Student",
          guardian:
            locale === "fr"
              ? "Tuteur / responsable"
              : "Guardian / responsible person",
          status: locale === "fr" ? "Statut" : "Status",
        };
        let currentScreen = "years";
        async function screen(kind: string) {
          currentScreen = kind;
          const response = await page.goto(
            `/dashboard/school/${kind}?locale=${locale}`,
          );
          const nonce = response!
            .headers()
            ["content-security-policy"]?.match(/'nonce-([^']+)'/)?.[1];
          expect(Boolean(nonce), "School page has a request nonce").toBe(true);
          const mismatches = await page
            .locator("script[src], script:not([type])")
            .evaluateAll(
              (scripts, expected) =>
                scripts.filter(
                  (s) => (s as HTMLScriptElement).nonce !== expected,
                ).length,
              nonce,
            );
          expect(mismatches, "School scripts match the request CSP nonce").toBe(
            0,
          );
          await expect(page.locator("html")).toHaveAttribute("lang", locale);
        }
        async function submit() {
          const [response] = await Promise.all([
            page.waitForResponse(
              (r) =>
                r.request().method() === "POST" &&
                new URL(r.url()).pathname.startsWith("/dashboard/school/"),
            ),
            page.getByRole("button", { name: save, exact: true }).click(),
          ]);
          expect(response.status(), "School action response status").toBe(200);
          expect(
            response.headers()["content-type"],
            "School action uses the RSC protocol",
          ).toContain("text/x-component");
          await expect(
            page.getByRole("status"),
            `Saving school record: ${currentScreen}`,
          ).toContainText(saved);
        }
        async function record(table: string, code: string) {
          const r = await client
            .from(table)
            .select("id")
            .eq("tenant_id", tenantId)
            .eq("code", code)
            .single();
          expect(r.error).toBeNull();
          return r.data!.id as string;
        }
        await page.setViewportSize({ width: 390, height: 844 });
        await screen("years");
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
          "School layout fits a mobile viewport",
        ).toBe(true);
        await page.getByLabel(label.code, { exact: true }).fill("year26");
        await page.getByLabel(label.name, { exact: true }).fill("2026");
        await page.getByLabel(label.start, { exact: true }).fill("2026-01-01");
        await page.getByLabel(label.end, { exact: true }).fill("2026-12-31");
        await submit();
        const year = await record("academic_years", "year26");
        await page.goto(`/dashboard/school/years?locale=${locale}&id=${year}`);
        await page.getByLabel(label.name, { exact: true }).fill("2026 Revised");
        await submit();
        const editedYear = await client
          .from("academic_years")
          .select("name")
          .eq("id", year)
          .single();
        expect(editedYear.error).toBeNull();
        expect(editedYear.data?.name).toBe("2026 Revised");
        await screen("terms");
        await page.getByLabel(label.code, { exact: true }).fill("term1");
        await page.getByLabel(label.name, { exact: true }).fill("Term 1");
        await page.getByLabel(label.year, { exact: true }).selectOption(year);
        await page.getByLabel(label.start).fill("2026-01-01");
        await page.getByLabel(label.end).fill("2026-04-30");
        await submit();
        await screen("programs");
        await page.getByLabel(label.code, { exact: true }).fill("program1");
        await page.getByLabel(label.name, { exact: true }).fill("Program 1");
        await submit();
        const program = await record("academic_programs", "program1");
        await screen("levels");
        await page.getByLabel(label.code, { exact: true }).fill("grade1");
        await page.getByLabel(label.name, { exact: true }).fill("Grade 1");
        await submit();
        const level = await record("academic_levels", "grade1");
        await screen("classes");
        await page.getByLabel(label.code, { exact: true }).fill("group1");
        await page.getByLabel(label.name, { exact: true }).fill("Group 1");
        await page.getByLabel(label.year, { exact: true }).selectOption(year);
        await page.getByLabel(label.level, { exact: true }).selectOption(level);
        await page
          .getByLabel(locale === "fr" ? "Filière" : "Program", { exact: true })
          .selectOption(program);
        await submit();
        const group = await record("academic_classes", "group1");
        await screen("students");
        await page.getByLabel(label.code, { exact: true }).fill("s001");
        await page.getByLabel(label.first, { exact: true }).fill("Alex");
        await page.getByLabel(label.last, { exact: true }).fill("Example");
        await submit();
        const student = await record("students", "s001");
        await screen("guardians");
        await page.getByLabel(label.code, { exact: true }).fill("g001");
        await page.getByLabel(label.first, { exact: true }).fill("Robin");
        await page.getByLabel(label.last, { exact: true }).fill("Example");
        await page
          .getByLabel(locale === "fr" ? "Adresse e-mail" : "Email address", {
            exact: true,
          })
          .fill("guardian@example.invalid");
        await submit();
        const guardian = await record("guardians", "g001");
        await page.getByLabel(label.code, { exact: true }).fill("g002");
        await page.getByLabel(label.first, { exact: true }).fill("Taylor");
        await page.getByLabel(label.last, { exact: true }).fill("Example");
        await page
          .getByLabel(locale === "fr" ? "Adresse e-mail" : "Email address", {
            exact: true,
          })
          .fill("second-guardian@example.invalid");
        await submit();
        const secondGuardian = await record("guardians", "g002");
        const expectedLinks = [
          {
            guardian_id: guardian,
            relationship: "guardian",
            primary_contact: true,
          },
          {
            guardian_id: secondGuardian,
            relationship: "relative",
            primary_contact: false,
          },
        ];
        for (const link of expectedLinks) {
          await screen("links");
          await page
            .getByLabel(label.student, { exact: true })
            .selectOption(student);
          await page
            .getByLabel(label.guardian, { exact: true })
            .selectOption(link.guardian_id);
          await page
            .getByLabel(
              locale === "fr" ? "Type de relation" : "Relationship type",
            )
            .fill(link.relationship);
          await page
            .getByLabel(
              locale === "fr" ? "Contact principal" : "Primary contact",
              { exact: true },
            )
            .setChecked(link.primary_contact);
          await submit();
        }
        async function expectFamilyLinks() {
          const links = await client
            .from("student_guardians")
            .select("guardian_id,relationship,primary_contact")
            .eq("tenant_id", tenantId)
            .eq("student_id", student)
            .order("primary_contact", { ascending: false });
          expect(links.error).toBeNull();
          expect(links.data).toEqual(expectedLinks);
        }
        await expectFamilyLinks();
        await screen("enrollments");
        await page
          .getByLabel(label.student, { exact: true })
          .selectOption(student);
        await page.getByLabel(label.year, { exact: true }).selectOption(year);
        await page.getByLabel(label.level, { exact: true }).selectOption(level);
        await page.getByLabel(label.group, { exact: true }).selectOption(group);
        await page
          .getByLabel(locale === "fr" ? "Filière" : "Program", { exact: true })
          .selectOption(program);
        await submit();
        const enrollment = await client
          .from("enrollments")
          .select("id")
          .eq("tenant_id", tenantId)
          .eq("student_id", student)
          .single();
        expect(enrollment.error).toBeNull();
        await page.goto(
          `/dashboard/school/enrollments?locale=${locale}&id=${enrollment.data!.id}`,
        );
        await page
          .getByLabel(label.status, { exact: true })
          .last()
          .selectOption("active");
        await submit();
        const history = await client
          .from("enrollment_history")
          .select("id")
          .eq("tenant_id", tenantId)
          .eq("enrollment_id", enrollment.data!.id);
        expect(history.data).toHaveLength(2);
        await page.goto(`/dashboard/imports?locale=${locale}`);
        const file =
            locale === "fr" ? "Fichier CSV ou XLSX" : "CSV or XLSX file",
          preview =
            locale === "fr"
              ? "Prévisualiser sans enregistrer"
              : "Preview without saving",
          commit =
            locale === "fr"
              ? "Importer les lignes valides"
              : "Import valid rows";
        await page.getByLabel(file).setInputFiles({
          name: "students.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(
            "code,first_name,last_name\ns002,New,Student\ns001,Existing,Code\nbad,,Name",
          ),
        });
        await page.getByRole("button", { name: preview, exact: true }).click();
        await expect(
          page.getByRole("cell", {
            name:
              locale === "fr"
                ? "Conflit : code ou lien déjà présent"
                : "Conflict: code or link already exists",
            exact: true,
          }),
        ).toBeVisible();
        expect(
          (await client.from("students").select("id").eq("tenant_id", tenantId))
            .data,
        ).toHaveLength(1);
        await page.getByRole("checkbox", { name: commit, exact: true }).check();
        await page.getByRole("button", { name: commit, exact: true }).click();
        await expect(
          page.getByRole("cell", {
            name: locale === "fr" ? "Créé" : "Created",
            exact: true,
          }),
        ).toBeVisible();
        expect(
          (await client.from("students").select("id").eq("tenant_id", tenantId))
            .data,
        ).toHaveLength(2);
        // A new preview after success must reset commit state and safely accept corrected rows.
        await page.getByLabel(file).setInputFiles({
          name: "corrected.csv",
          mimeType: "text/csv",
          buffer: Buffer.from(
            "code,first_name,last_name\ns003,Corrected,Student",
          ),
        });
        await page.getByRole("button", { name: preview, exact: true }).click();
        await expect(
          page.getByRole("button", { name: commit, exact: true }),
        ).toBeVisible();
        await page.getByRole("checkbox", { name: commit, exact: true }).check();
        await page.getByRole("button", { name: commit, exact: true }).click();
        await expect(
          page.getByRole("cell", {
            name: locale === "fr" ? "Créé" : "Created",
            exact: true,
          }),
        ).toBeVisible();
        expect(
          (await client.from("students").select("id").eq("tenant_id", tenantId))
            .data,
        ).toHaveLength(3);
        await page.getByLabel(file).setInputFiles({
          name: "students.xlsx",
          mimeType:
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          buffer: tabularWorkbook([
            ["code", "first_name", "last_name"],
            ["s004", "Workbook", "Student"],
          ]),
        });
        await page.getByRole("button", { name: preview, exact: true }).click();
        await expect(
          page.getByRole("cell", {
            name: locale === "fr" ? "Valide" : "Valid",
            exact: true,
          }),
        ).toBeVisible();
        expect(
          (await client.from("students").select("id").eq("tenant_id", tenantId))
            .data,
        ).toHaveLength(3);
        await page.getByRole("checkbox", { name: commit, exact: true }).check();
        await page.getByRole("button", { name: commit, exact: true }).click();
        await expect(
          page.getByRole("cell", {
            name: locale === "fr" ? "Créé" : "Created",
            exact: true,
          }),
        ).toBeVisible();
        expect(
          (await client.from("students").select("id").eq("tenant_id", tenantId))
            .data,
        ).toHaveLength(4);
        await page.goto(
          `/dashboard/school/students?locale=${locale}&id=${student}`,
        );
        await expect(
          page.getByLabel(label.code, { exact: true }),
        ).not.toBeEditable();
        await page
          .getByLabel(label.first, { exact: true })
          .fill("Alex Updated");
        await page
          .getByLabel(label.status, { exact: true })
          .last()
          .selectOption("archived");
        await submit();
        expect(
          (
            await client
              .from("students")
              .select("status,code,first_name")
              .eq("id", student)
              .single()
          ).data,
        ).toMatchObject({
          status: "archived",
          code: "s001",
          first_name: "Alex Updated",
        });
        expect(
          (
            await client
              .from("enrollments")
              .select("id")
              .eq("tenant_id", tenantId)
              .eq("student_id", student)
          ).data,
        ).toHaveLength(1);
        await expectFamilyLinks();
        await page.goto(
          `/dashboard/school/guardians?locale=${locale}&id=${guardian}`,
        );
        await page
          .getByLabel(locale === "fr" ? "Téléphone" : "Phone", { exact: true })
          .fill("+22800000000");
        await page
          .getByLabel(
            locale === "fr"
              ? "Préférence e-mail (ne vaut pas consentement)"
              : "Email preference (does not constitute consent)",
            { exact: true },
          )
          .check();
        await submit();
        expect(
          (
            await client
              .from("guardians")
              .select("phone,notify_email,code")
              .eq("id", guardian)
              .single()
          ).data,
        ).toMatchObject({
          phone: "+22800000000",
          notify_email: true,
          code: "g001",
        });
        await test.step("archive a guardian without changing family links or unrelated records", async () => {
          const readUnaffected = async () => {
            const other = await client
              .from("guardians")
              .select("status,revision")
              .eq("id", secondGuardian)
              .single();
            const pupil = await client
              .from("students")
              .select("status,revision")
              .eq("id", student)
              .single();
            expect(other.error).toBeNull();
            expect(pupil.error).toBeNull();
            return [other.data, pupil.data];
          };
          const before = await readUnaffected();
          await page
            .getByLabel(label.status, { exact: true })
            .last()
            .selectOption("archived");
          await submit();
          const archived = await client
            .from("guardians")
            .select("status,code")
            .eq("id", guardian)
            .single();
          expect(archived.error).toBeNull();
          expect(archived.data).toEqual({ status: "archived", code: "g001" });
          await expectFamilyLinks();
          expect(await readUnaffected()).toEqual(before);
        });

        if (locale === "en") {
          await test.step("expired import preview is rejected without inserting the row", async () => {
            const ttl = Number(env.IMPORT_PREVIEW_SECONDS);
            expect(ttl).toBe(30);
            const countImportCommits = async () => {
              const result = await admin
                .from("audit_events")
                .select("id", { count: "exact", head: true })
                .eq("tenant_id", tenantId)
                .eq("action", "school.import.commit");
              expect(result.error).toBeNull();
              return result.count;
            };
            const commitsBefore = await countImportCommits();
            await page.goto("/dashboard/imports?locale=en");
            await page.getByLabel(file).setInputFiles({
              name: "expired.csv",
              mimeType: "text/csv",
              buffer: Buffer.from(
                "code,first_name,last_name\nexpired,Expired,Student",
              ),
            });
            await page
              .getByRole("button", { name: preview, exact: true })
              .click();
            await expect(
              page.getByRole("cell", {
                name: schoolText(locale, "ready"),
                exact: true,
              }),
            ).toBeVisible();
            // The server issued the preview before the ready row appeared.
            const expiryBound = Date.now() + ttl * 1000;
            await expect
              .poll(() => Date.now(), {
                timeout: (ttl + 5) * 1000,
                intervals: [1000],
              })
              .toBeGreaterThanOrEqual(expiryBound);
            await page
              .getByRole("checkbox", { name: commit, exact: true })
              .check();
            await page
              .getByRole("button", { name: commit, exact: true })
              .click();
            await expect(
              page.getByText(schoolText(locale, "expired"), { exact: true }),
            ).toBeVisible();
            const row = await client
              .from("students")
              .select("id")
              .eq("tenant_id", tenantId)
              .eq("code", "expired")
              .maybeSingle();
            expect(row.error).toBeNull();
            expect(row.data).toBeNull();
            expect(await countImportCommits()).toBe(commitsBefore);
          });

          await test.step("deny foreign student access, revoked writes, and inactive membership", async () => {
            const foreign = await admin
              .from("tenants")
              .insert({ name: "Foreign fixture", slug: `s1-${randomUUID()}` })
              .select("id")
              .single();
            expect(foreign.error).toBeNull();
            foreignTenantId = foreign.data!.id;
            const canary = `foreign-${randomUUID().slice(0, 12)}`;
            const foreignStudent = await admin
              .from("students")
              .insert({
                tenant_id: foreignTenantId,
                code: canary,
                first_name: canary,
                last_name: "Fixture",
              })
              .select("id")
              .single();
            expect(foreignStudent.error).toBeNull();

            const school = "/dashboard/school/students?locale=en";
            await page.goto(`${school}&q=${canary}`);
            await expect(
              page.getByText(schoolText(locale, "empty"), { exact: true }),
            ).toBeVisible();
            await expect(
              page.getByRole("cell", { name: canary, exact: true }),
            ).toHaveCount(0);
            await page.goto(`${school}&id=${foreignStudent.data!.id}`);
            await expect(
              page.getByRole("heading", {
                name: foundationText(locale, "notFound"),
                exact: true,
              }),
            ).toBeVisible();
            await expect(
              page.getByLabel(label.first, { exact: true }),
            ).toHaveCount(0);
            await expect(page.getByText(canary, { exact: true })).toHaveCount(
              0,
            );

            await page.goto(`${school}&id=${student}`);
            await page
              .getByLabel(label.first, { exact: true })
              .fill("Unauthorized edit");
            const membership = await admin
              .from("memberships")
              .select("id")
              .eq("tenant_id", tenantId)
              .eq("user_id", userId)
              .single();
            expect(membership.error).toBeNull();
            const membershipId = membership.data!.id;
            const cashier = await admin
              .from("roles")
              .select("id")
              .eq("key", "cashier")
              .single();
            expect(cashier.error).toBeNull();
            expect(
              (
                await admin
                  .from("membership_roles")
                  .delete()
                  .eq("membership_id", membershipId)
              ).error,
            ).toBeNull();
            expect(
              (
                await admin.from("membership_roles").insert({
                  membership_id: membershipId,
                  role_id: cashier.data!.id,
                })
              ).error,
            ).toBeNull();
            await page.getByRole("button", { name: save, exact: true }).click();
            await expect(
              page.getByText(schoolText(locale, "denied"), { exact: true }),
            ).toBeVisible();
            const unchanged = await admin
              .from("students")
              .select("first_name")
              .eq("id", student)
              .single();
            expect(unchanged.error).toBeNull();
            expect(unchanged.data?.first_name).toBe("Alex Updated");
            await page.goto(`${school}&q=s001`);
            await expect(
              page.getByText(schoolText(locale, "denied"), { exact: true }),
            ).toBeVisible();
            await expect(
              page.getByLabel(label.first, { exact: true }),
            ).toHaveCount(0);
            expect(
              (
                await admin
                  .from("memberships")
                  .update({ status: "inactive" })
                  .eq("id", membershipId)
              ).error,
            ).toBeNull();
            await page.goto(`${school}&id=${student}`);
            await expect(page).toHaveURL(/\/onboarding\?locale=en$/);
            await expect(
              page.getByLabel(label.first, { exact: true }),
            ).toHaveCount(0);
          });
        }
      } finally {
        for (const fixture of [tenantId, foreignTenantId]) {
          if (!fixture) continue;
          const a = await admin
            .from("audit_events")
            .delete()
            .eq("tenant_id", fixture);
          const t = await admin.from("tenants").delete().eq("id", fixture);
          if (a.error || t.error)
            throw Error("Sprint 1 fixture cleanup failed");
        }
        if ((await admin.auth.admin.deleteUser(userId)).error)
          throw Error("Sprint 1 account cleanup failed");
      }
    });
  }
}
