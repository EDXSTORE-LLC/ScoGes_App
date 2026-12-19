import { test, expect } from "./fixtures";
import { createClient } from "@supabase/supabase-js";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createHash, randomUUID } from "node:crypto";

const env = {
  ...(existsSync(".env.local")
    ? parseEnv(readFileSync(".env.local", "utf8"))
    : {}),
  ...process.env,
};
const secretKey = env.SUPABASE_SECRET_KEY;
const configured = Boolean(
  secretKey?.startsWith("sb_secret_") &&
  env.NEXT_PUBLIC_SUPABASE_URL &&
  env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
);
if (
  env.CI_ENFORCE_INTEGRATION === "1" &&
  (!configured || !env.CI_TEST_PASSWORD || !env.CI_TEST_UPDATED_PASSWORD)
) {
  throw new Error(
    "CI requires configured isolated authentication fixtures; skipping is forbidden.",
  );
}
test.use({ trace: "off", screenshot: "off", video: "off" });
test.describe("live authentication lifecycle", () => {
  test.skip(
    !configured,
    "Requires the configured project's server-only SUPABASE_SECRET_KEY for isolated test-account setup/cleanup.",
  );
  const users: string[] = [],
    tenants: string[] = [];
  const admin = () =>
    createClient(env.NEXT_PUBLIC_SUPABASE_URL!, secretKey!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  async function account() {
    const email = `edxstore-e2e-${randomUUID()}@example.invalid`,
      password = env.CI_TEST_PASSWORD || randomUUID() + "Aa1!";
    const { data, error } = await admin().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });
    if (error || !data.user)
      throw new Error("Test-account setup failed; check the server-only key.");
    users.push(data.user.id);
    const client = createClient(
      env.NEXT_PUBLIC_SUPABASE_URL!,
      env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    if ((await client.auth.signInWithPassword({ email, password })).error)
      throw new Error("Test-account authentication failed.");
    return { email, password, id: data.user.id, client };
  }
  async function tenant(
    owner: Awaited<ReturnType<typeof account>>,
    name: string,
  ) {
    const { data, error } = await owner.client.rpc("create_tenant_with_admin", {
      tenant_name: name,
      tenant_slug: `e2e-${randomUUID()}`,
      tenant_country: "TG",
      tenant_base_currency: "XOF",
      tenant_timezone: "Africa/Lome",
      tenant_default_locale: "fr",
      actor_user_id: owner.id,
    });
    if (error || typeof data !== "string")
      throw new Error("Test tenant setup failed.");
    tenants.push(data);
    return data;
  }
  test.afterEach(async () => {
    // Cleanup is restricted to exact IDs created by this test; no real tenant data.
    // Recover UI-created tenants even if an assertion failed before registration.
    for (const userId of users) {
      const discovered = await admin()
        .from("tenants")
        .select("id")
        .eq("created_by", userId)
        .like("slug", "e2e-%");
      if (discovered.error) throw new Error("UI fixture discovery failed.");
      for (const tenant of discovered.data ?? [])
        if (!tenants.includes(tenant.id)) tenants.push(tenant.id);
    }
    for (const id of tenants.splice(0)) {
      const audit = await admin()
        .from("audit_events")
        .delete()
        .eq("tenant_id", id);
      const tenant = await admin().from("tenants").delete().eq("id", id);
      if (audit.error || tenant.error)
        throw new Error("Test tenant cleanup failed.");
    }
    for (const id of users.splice(0))
      if ((await admin().auth.admin.deleteUser(id)).error)
        throw new Error("Test account cleanup failed.");
  });

  if (env.CI_ENFORCE_INTEGRATION === "1") {
    test("isolated Auth rejects short and missing-class passwords directly", async () => {
      // This provider-level negative probe must never run against hosted Auth.
      expect(env.DATABASE_TEST_LOCAL).toBe("1");
      expect(["127.0.0.1", "localhost", "[::1]"]).toContain(
        new URL(env.NEXT_PUBLIC_SUPABASE_URL!).hostname,
      );
      const anonymous = createClient(
        env.NEXT_PUBLIC_SUPABASE_URL!,
        env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        {
          auth: { persistSession: false, autoRefreshToken: false },
        },
      );
      for (const password of [
        "Aa1!abcdefg",
        "aa1!abcdefgh",
        "AA1!ABCDEFGH",
        "Aa!!abcdefgh",
        "Aa12abcdefgh",
      ]) {
        const { data, error } = await anonymous.auth.signUp({
          email: `edxstore-e2e-policy-${randomUUID()}@example.invalid`,
          password,
        });
        // Exact synthetic account cleanup is retained even if the provider accepts a bad value.
        if (data.user?.id) users.push(data.user.id);
        expect(error?.code).toBe("weak_password");
      }
      const accepted = await anonymous.auth.signUp({
        email: `edxstore-e2e-policy-${randomUUID()}@example.invalid`,
        password: "Aa1!abcdefgh", // Exactly 12, with all four classes.
      });
      if (accepted.data.user?.id) users.push(accepted.data.user.id);
      expect(accepted.error).toBeNull();
      expect(accepted.data.user?.id).toBeTruthy();
      expect(accepted.data.session).toBeNull(); // Confirmation remains required.
    });
  }

  if (env.CI_ENFORCE_INTEGRATION === "1") {
    test("fee configuration is bilingual at phone width and rejects concurrent overlapping rules", async ({
      page,
    }) => {
      expect(env.DATABASE_TEST_LOCAL).toBe("1");
      const owner = await account();
      const tenantId = await tenant(owner, "Synthetic fee institution");
      const tomorrow = new Date(Date.now() + 2 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const lastDay = new Date(Date.now() + 30 * 86_400_000)
        .toISOString()
        .slice(0, 10);
      const academicYear = await owner.client.rpc("save_school_record", {
        target_tenant_id: tenantId,
        record_kind: "years",
        record_id: null,
        expected_revision: null,
        record_data: {
          code: "fee-year",
          name: "Fee year",
          starts_on: tomorrow,
          ends_on: lastDay,
          status: "planned",
        },
      });
      expect(academicYear.error).toBeNull();
      try {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto("/login?locale=fr");
        await page.getByLabel("Adresse e-mail").fill(owner.email);
        await page
          .getByLabel("Mot de passe", { exact: true })
          .fill(owner.password);
        await page
          .getByRole("button", { name: "Se connecter", exact: true })
          .click();
        await page
          .getByRole("link", { name: "Configuration des frais" })
          .click();
        await expect(
          page.getByRole("heading", { name: "Configuration des frais" }),
        ).toBeVisible();
        await page.getByText("Créer un frais", { exact: true }).click();
        const createForm = page.locator("form").filter({
          has: page.locator('input[name="operation"][value="create"]'),
        });
        await createForm.getByLabel("Code interne").fill("tuition");
        await createForm
          .getByRole("button", { name: "Enregistrer", exact: true })
          .click();
        await expect(
          createForm.getByText("Configuration enregistrée."),
        ).toBeVisible();
        await page.getByRole("link", { name: "tuition", exact: true }).click();
        await page.getByText("Ajouter une version", { exact: true }).click();
        const ruleForm = page.locator("form").filter({
          has: page.locator('input[name="operation"][value="rule"]'),
        });
        async function submitRule(amount: string) {
          await ruleForm.getByLabel("Libellé français").fill("Scolarité");
          await ruleForm.getByLabel("Libellé anglais").fill("Tuition");
          await ruleForm
            .getByLabel("Année scolaire", { exact: true })
            .selectOption(String(academicYear.data));
          await ruleForm.getByLabel("Début d’effet").fill(tomorrow);
          await ruleForm.getByLabel("Fin d’effet (incluse)").fill(lastDay);
          await ruleForm.getByLabel("Montant", { exact: true }).fill(amount);
          await ruleForm
            .getByLabel("Devise", { exact: true })
            .selectOption("XOF");
          await ruleForm
            .getByLabel("Fréquence", { exact: true })
            .selectOption("once");
          await ruleForm
            .getByLabel("Type de frais", { exact: true })
            .selectOption("true");
          await ruleForm
            .getByRole("button", { name: "Enregistrer", exact: true })
            .click();
        }
        await submitRule("10000,01");
        await expect(
          ruleForm.getByText("Vérifiez les champs, les dates et le montant."),
        ).toBeVisible();
        await ruleForm
          .getByLabel("Champ d’application", { exact: true })
          .selectOption("year");
        await submitRule("10000");
        await expect(ruleForm.getByRole("status")).toHaveText(
          "Configuration enregistrée.",
        );
        const created = await owner.client
          .from("fee_rule_versions")
          .select("amount_minor")
          .eq("tenant_id", tenantId)
          .eq("label_en", "Tuition")
          .single();
        expect(created.error?.code).toBeUndefined();
        expect(created.data?.amount_minor).toBe(10000);
        await expect(
          page.getByText("10000 XOF", { exact: false }),
        ).toBeVisible();
        const fee = await owner.client
          .from("fee_definitions")
          .insert({ tenant_id: tenantId, code: "race-test" })
          .select("id")
          .single();
        expect(fee.error).toBeNull();
        const competing = {
          tenant_id: tenantId,
          fee_id: fee.data!.id,
          year_id: academicYear.data,
          starts_on: tomorrow,
          ends_on: lastDay,
          currency: "XOF",
          amount_minor: 5,
          label_fr: "Variante",
          label_en: "Alternative",
          mandatory: false,
          cadence: "term",
        };
        const writes = await Promise.all([
          owner.client.from("fee_rule_versions").insert(competing),
          owner.client.from("fee_rule_versions").insert(competing),
        ]);
        expect(writes.filter(({ error }) => !error)).toHaveLength(1);
        expect(writes.find(({ error }) => error)?.error?.code).toBe("23P01");
        await page.getByRole("link", { name: "English", exact: true }).click();
        await expect(
          page.getByRole("heading", { name: "Fee configuration" }),
        ).toBeVisible();
        await page.getByRole("link", { name: "tuition", exact: true }).click();
        await expect(page.getByText("Tuition", { exact: true })).toBeVisible();
        expect(
          await page
            .locator("html")
            .evaluate((root) => root.scrollWidth <= root.clientWidth),
        ).toBe(true);
      } finally {
        for (const table of [
          "fee_rule_versions",
          "fee_definitions",
          "academic_years",
        ]) {
          const result = await admin()
            .from(table)
            .delete()
            .eq("tenant_id", tenantId);
          expect(result.error).toBeNull();
        }
      }
    });
  }

  test("sign in, protected dashboard, sign out and access denial", async ({
    page,
  }) => {
    const owner = await account();
    await tenant(owner, "E2E auth institution");
    await page.goto("/login");
    await page.getByLabel("Adresse e-mail").fill(owner.email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(owner.password);
    await page
      .getByRole("button", { name: "Se connecter", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByText("E2E auth institution", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Déconnexion", exact: true })
      .click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto("/dashboard");
    await expect(page).toHaveURL(/\/login$/);
  });
  test("direct clients cannot forge invitation delivery and trusted service records only the current digest", async () => {
    const owner = await account();
    const tenantId = await tenant(owner, "Delivery ACL fixture");
    const issued = await owner.client.rpc("issue_tenant_invitation", {
      target_tenant_id: tenantId,
      invitee_email: `delivery-${randomUUID()}@example.invalid`,
      role_key: "cashier",
    });
    if (issued.error || !issued.data?.id || !issued.data?.token)
      throw new Error("Delivery ACL fixture issuance failed.");
    const args = {
      invitation_id: issued.data.id,
      token_digest: createHash("sha256")
        .update(issued.data.token)
        .digest("hex"),
      delivered: false,
    };
    const anonymous = createClient(
      env.NEXT_PUBLIC_SUPABASE_URL!,
      env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
      {
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    expect(
      (await anonymous.rpc("record_invitation_delivery", args)).error?.code,
    ).toBe("42501");
    expect(
      (await owner.client.rpc("record_invitation_delivery", args)).error?.code,
    ).toBe("42501");
    expect(
      (
        await admin().rpc("record_invitation_delivery", {
          ...args,
          token_digest: "wrong",
        })
      ).error?.message,
    ).toBe("delivery update denied");
    // Synthetic transport-failure bookkeeping only; no external email is sent.
    expect(
      (await admin().rpc("record_invitation_delivery", args)).error,
    ).toBeNull();
    const recorded = await owner.client
      .from("invitations")
      .select("delivery_status")
      .eq("id", args.invitation_id)
      .single();
    expect(recorded.error).toBeNull();
    expect(recorded.data?.delivery_status).toBe("failed");
  });

  test("invitation acceptance selects the invited tenant and cannot be replayed", async ({
    page,
  }) => {
    const owner = await account(),
      recipient = await account();
    const target = await tenant(owner, "E2E invited institution");
    await tenant(recipient, "E2E original institution");
    const { data, error } = await owner.client.rpc("issue_tenant_invitation", {
      target_tenant_id: target,
      invitee_email: recipient.email,
      role_key: "cashier",
    });
    if (error || !data?.token)
      throw new Error("Test invitation issuance failed.");
    const url = `/invitations/accept#token=${data.token}`;
    await page.goto(url);
    await page.getByRole("button", { name: "Ouvrir l’invitation" }).click();
    await page.getByRole("link", { name: "Connexion", exact: true }).click();
    await page.getByLabel("Adresse e-mail").fill(recipient.email);
    await page
      .getByLabel("Mot de passe", { exact: true })
      .fill(recipient.password);
    await page
      .getByRole("button", { name: "Se connecter", exact: true })
      .click();
    await expect(page).toHaveURL(/\/invitations\/accept$/);
    await page.getByRole("button", { name: "Accepter l’invitation" }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(
      page.getByText("E2E invited institution", { exact: true }),
    ).toBeVisible();
    const permission = await recipient.client.rpc(
      "current_user_has_permission",
      { target_tenant_id: target, permission_key: "users.invite" },
    );
    expect(permission.error).toBeNull();
    expect(permission.data).toBe(false);
    await page.goto(url);
    await page.getByRole("button", { name: "Ouvrir l’invitation" }).click();
    await page.getByRole("button", { name: "Accepter l’invitation" }).click();
    await expect(page.getByRole("status")).toContainText(
      "Impossible d’accepter",
    );
  });
  test("password update signs out and invalidates the old password", async ({
    page,
  }) => {
    const owner = await account();
    await page.goto("/login");
    await page.getByLabel("Adresse e-mail").fill(owner.email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(owner.password);
    await page
      .getByRole("button", { name: "Se connecter", exact: true })
      .click();
    await expect(page).toHaveURL(/\/onboarding$/);
    await page.goto("/auth/reset-password?locale=en");
    const password = env.CI_TEST_UPDATED_PASSWORD || randomUUID() + "Bb2!";
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByLabel("Confirm password").fill(password);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await expect(page).toHaveURL(/\/login\?notice=passwordUpdated&locale=en$/);
    expect(
      (
        await owner.client.auth.signInWithPassword({
          email: owner.email,
          password: owner.password,
        })
      ).error,
    ).not.toBeNull();
    expect(
      (
        await owner.client.auth.signInWithPassword({
          email: owner.email,
          password,
        })
      ).error,
    ).toBeNull();
  });

  test("administration updates roles, settings and tenant-scoped access with audit history", async ({
    page,
    browser,
  }) => {
    // Hosted fixture setup includes multiple real network round trips; CI retains its tighter budget.
    test.setTimeout(env.CI_ENFORCE_INTEGRATION === "1" ? 30_000 : 60_000);
    const owner = await account(),
      member = await account();
    const target = await tenant(owner, "E2E managed institution");
    const issued = await owner.client.rpc("issue_tenant_invitation", {
      target_tenant_id: target,
      invitee_email: member.email,
      role_key: "cashier",
    });
    if (issued.error || !issued.data?.token)
      throw new Error("Administration invitation setup failed.");
    const accepted = await member.client.rpc("accept_tenant_invitation", {
      invitation_token: issued.data.token,
    });
    if (accepted.error)
      throw new Error("Administration membership setup failed.");
    await tenant(member, "E2E retained institution");
    async function login(
      p: typeof page,
      account: { email: string; password: string },
    ) {
      await p.goto("/login");
      await p.getByLabel("Adresse e-mail").fill(account.email);
      await p
        .getByLabel("Mot de passe", { exact: true })
        .fill(account.password);
      await p
        .getByRole("button", { name: "Se connecter", exact: true })
        .click();
      await expect(p).toHaveURL(/\/dashboard$/);
    }
    await login(page, owner);
    const memberContext = await browser.newContext({
      baseURL: env.PLAYWRIGHT_BASE_URL || "http://127.0.0.1:3000",
    });
    try {
      const memberPage = await memberContext.newPage();
      await login(memberPage, member);
      await memberPage.goto("/dashboard/users");
      await expect(
        memberPage.getByRole("alert").filter({ hasText: "permission" }),
      ).toContainText("permission");
      await memberPage.goto("/dashboard/settings");
      await expect(
        memberPage.getByRole("button", { name: "Enregistrer les paramètres" }),
      ).toHaveCount(0);
      await page.goto("/dashboard/users");
      const row = page.getByRole("row").filter({ hasText: member.email });
      const roles = row.locator("form").filter({
        has: page.getByRole("button", { name: "Enregistrer les rôles" }),
      });
      await roles.getByLabel("Caissier", { exact: true }).uncheck();
      await roles.getByLabel("Responsable finance", { exact: true }).check();
      await roles.getByLabel("Je confirme cette modification d’accès.").check();
      await roles
        .getByRole("button", { name: "Enregistrer les rôles" })
        .click();
      await expect(
        row.getByRole("checkbox", { name: "Responsable finance", exact: true }),
      ).toBeChecked();
      await expect(roles.getByRole("status")).toContainText(
        "Modification enregistrée",
      );
      await memberPage.goto("/dashboard/users");
      await expect(
        memberPage.getByRole("heading", { name: "Administration des membres" }),
      ).toBeVisible();
      await expect(
        memberPage.getByRole("button", { name: "Enregistrer les rôles" }),
      ).toHaveCount(0);
      const deactivate = row.locator("form").filter({
        has: page.getByRole("button", { name: "Désactiver", exact: true }),
      });
      await deactivate.getByRole("checkbox").check();
      await deactivate
        .getByRole("button", { name: "Désactiver", exact: true })
        .click();
      await expect(
        row.getByRole("cell", { name: "Inactif", exact: true }),
      ).toBeVisible();
      await memberPage.goto("/dashboard");
      await expect(
        memberPage.getByText("E2E retained institution", { exact: true }),
      ).toBeVisible();
      const revoke = row.locator("form").filter({
        has: page.getByRole("button", { name: "Révoquer", exact: true }),
      });
      await revoke.getByRole("checkbox").check();
      await revoke
        .getByRole("button", { name: "Révoquer", exact: true })
        .click();
      await expect(
        row.getByRole("cell", { name: "Révoqué", exact: true }),
      ).toBeVisible();
      const access = await member.client.rpc("current_user_has_permission", {
        target_tenant_id: target,
        permission_key: "tenant.settings.read",
      });
      expect(access.error).toBeNull();
      expect(access.data).toBe(false);
      await page.goto("/dashboard/settings");
      await page.getByLabel("Pays ISO-2").fill("US");
      await page.getByLabel("Devise ISO-3").fill("USD");
      await page.getByLabel("Fuseau horaire").fill("UTC");
      await page.getByLabel("Langue par défaut").selectOption("en");
      await page
        .getByRole("button", { name: "Enregistrer les paramètres" })
        .click();
      await expect(page.getByRole("status")).toContainText(
        "Modification enregistrée",
      );
      await page.reload();
      await expect(page.getByLabel("Devise ISO-3")).toHaveValue("USD");
      const audit = await owner.client
        .from("audit_events")
        .select("action,actor_user_id,request_id")
        .eq("tenant_id", target)
        .in("action", [
          "member.role_changed",
          "member.deactivated",
          "member.revoked",
          "tenant.settings.updated",
        ]);
      expect(audit.error).toBeNull();
      expect(audit.data).toHaveLength(4);
      expect(
        audit.data?.every(
          (event) => event.actor_user_id === owner.id && event.request_id,
        ),
      ).toBe(true);
    } finally {
      await memberContext.close();
    }
  });
  test("the last active administrator cannot remove their own role or membership", async ({
    page,
  }) => {
    const owner = await account();
    await tenant(owner, "E2E protected administrator");
    await page.goto("/login");
    await page.getByLabel("Adresse e-mail").fill(owner.email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(owner.password);
    await page
      .getByRole("button", { name: "Se connecter", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto("/dashboard/users");
    const row = page.getByRole("row").filter({ hasText: owner.email });
    const roles = row.locator("form").filter({
      has: page.getByRole("button", { name: "Enregistrer les rôles" }),
    });
    await roles.getByLabel("Administrateur", { exact: true }).uncheck();
    await roles.getByLabel("Caissier", { exact: true }).check();
    await roles.getByLabel("Je confirme cette modification d’accès.").check();
    await roles.getByRole("button", { name: "Enregistrer les rôles" }).click();
    await expect(roles.getByRole("status")).toContainText(
      "au moins un administrateur actif",
    );
    const deactivate = row.locator("form").filter({
      has: page.getByRole("button", { name: "Désactiver", exact: true }),
    });
    await deactivate.getByRole("checkbox").check();
    await deactivate
      .getByRole("button", { name: "Désactiver", exact: true })
      .click();
    await expect(deactivate.getByRole("status")).toContainText(
      "au moins un administrateur actif",
    );
    await page.reload();
    await expect(
      row.getByRole("checkbox", { name: "Administrateur", exact: true }),
    ).toBeChecked();
  });

  for (const locale of ["fr", "en"] as const) {
    test(`authenticated ${locale} onboarding rejects invalid/duplicate data and creates an audited administrator`, async ({
      page,
    }) => {
      test.setTimeout(60_000);
      const owner = await account(),
        reservedOwner = await account();
      const existing = await tenant(reservedOwner, "E2E reserved institution");
      const reserved = await admin()
        .from("tenants")
        .select("slug")
        .eq("id", existing)
        .single();
      if (reserved.error) throw new Error("Reserved slug setup failed.");
      await page.goto(`/login?locale=${locale}`);
      await page
        .getByLabel(locale === "fr" ? "Adresse e-mail" : "Email address")
        .fill(owner.email);
      await page
        .getByLabel(locale === "fr" ? "Mot de passe" : "Password", {
          exact: true,
        })
        .fill(owner.password);
      await page
        .getByRole("button", {
          name: locale === "fr" ? "Se connecter" : "Sign in",
          exact: true,
        })
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/onboarding${locale === "en" ? "\\?locale=en" : ""}$`),
      );
      await page
        .getByLabel(
          locale === "fr" ? "Nom de l'institution" : "Institution name",
        )
        .fill("X");
      await page.getByLabel("Slug", { exact: true }).fill(reserved.data.slug);
      await page.locator('[name="country"]').fill("GH");
      await page.locator('[name="baseCurrency"]').fill("GHS");
      await page.locator('[name="timezone"]').fill("Africa/Accra");
      await page.locator('[name="defaultLocale"]').selectOption("en");
      await page
        .getByRole("button", {
          name: locale === "fr" ? "Créer l'institution" : "Create institution",
          exact: true,
        })
        .click();
      await expect(page.getByRole("status")).toContainText(
        locale === "fr"
          ? "Vérifiez les informations"
          : "Check the institution details",
      );
      await expect(page.locator('[name="name"]')).toHaveValue("X");
      await expect(page.locator('[name="slug"]')).toHaveValue(
        reserved.data.slug,
      );
      await page
        .getByLabel(
          locale === "fr" ? "Nom de l'institution" : "Institution name",
        )
        .fill("E2E browser institution");
      await page.getByLabel("Slug", { exact: true }).fill(reserved.data.slug);
      await page
        .getByRole("button", {
          name: locale === "fr" ? "Créer l'institution" : "Create institution",
          exact: true,
        })
        .click();
      await expect(page.getByRole("status")).toContainText(
        locale === "fr"
          ? "Ce slug est déjà utilisé"
          : "This slug is already used",
      );
      await expect(page.locator('[name="name"]')).toHaveValue(
        "E2E browser institution",
      );
      await expect(page.locator('[name="slug"]')).toHaveValue(
        reserved.data.slug,
      );
      await expect(page.locator('[name="country"]')).toHaveValue("GH");
      await expect(page.locator('[name="baseCurrency"]')).toHaveValue("GHS");
      await expect(page.locator('[name="timezone"]')).toHaveValue(
        "Africa/Accra",
      );
      await expect(page.locator('[name="defaultLocale"]')).toHaveValue("en");
      const before = await owner.client
        .from("memberships")
        .select("id")
        .eq("user_id", owner.id);
      expect(before.error).toBeNull();
      expect(before.data).toHaveLength(0);
      const slug = `e2e-${randomUUID()}`;
      await page
        .getByLabel(
          locale === "fr" ? "Nom de l'institution" : "Institution name",
        )
        .fill("E2E browser institution");
      await page.getByLabel("Slug", { exact: true }).fill(slug);
      await page
        .getByRole("button", {
          name: locale === "fr" ? "Créer l'institution" : "Create institution",
          exact: true,
        })
        .click();
      await expect(page).toHaveURL(
        new RegExp(`/dashboard${locale === "en" ? "\\?locale=en" : ""}$`),
      );
      await expect(
        page.getByText("E2E browser institution", { exact: true }),
      ).toBeVisible();
      const created = await admin()
        .from("tenants")
        .select("id")
        .eq("slug", slug)
        .eq("created_by", owner.id)
        .single();
      if (created.error) throw new Error("Browser-created tenant missing.");
      tenants.push(created.data.id);
      const permission = await owner.client.rpc("current_user_has_permission", {
        target_tenant_id: created.data.id,
        permission_key: "users.manage_roles",
      });
      expect(permission.error).toBeNull();
      expect(permission.data).toBe(true);
      const settings = await owner.client
        .from("tenant_settings")
        .select("country,base_currency,timezone,default_locale")
        .eq("tenant_id", created.data.id)
        .single();
      expect(settings.error).toBeNull();
      expect(settings.data).toMatchObject({
        country: "GH",
        base_currency: "GHS",
        timezone: "Africa/Accra",
        default_locale: "en",
      });
      const audit = await owner.client
        .from("audit_events")
        .select("actor_user_id")
        .eq("tenant_id", created.data.id)
        .eq("action", "tenant.created");
      expect(audit.error).toBeNull();
      expect(audit.data).toEqual([{ actor_user_id: owner.id }]);
    });
  }
  test("French and English administration pages render real data and localized validation", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const owner = await account();
    await tenant(owner, "E2E bilingual institution");
    await page.goto("/login");
    await page.getByLabel("Adresse e-mail").fill(owner.email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(owner.password);
    await page
      .getByRole("button", { name: "Se connecter", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard$/);
    for (const locale of ["fr", "en"] as const) {
      await page.goto(`/dashboard/users?locale=${locale}`);
      await expect(
        page.getByRole("heading", {
          name:
            locale === "fr"
              ? "Administration des membres"
              : "Member administration",
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("row").filter({ hasText: owner.email }),
      ).toContainText(locale === "fr" ? "Actif" : "Active");
      await expect(
        page.getByRole("checkbox", {
          name: locale === "fr" ? "Administrateur" : "Administrator",
          exact: true,
        }),
      ).toBeChecked();
      await page.goto(`/dashboard/settings?locale=${locale}`);
      await expect(
        page.getByRole("heading", {
          name:
            locale === "fr"
              ? "Paramètres de l’institution"
              : "Institution settings",
        }),
      ).toBeVisible();
      const country = page.getByLabel(
        locale === "fr" ? "Pays ISO-2" : "ISO-2 country",
      );
      await expect(country).toHaveValue("TG");
      await page
        .getByLabel(locale === "fr" ? "Fuseau horaire" : "Time zone")
        .fill("Invalid/Zone");
      await page
        .getByRole("button", {
          name:
            locale === "fr" ? "Enregistrer les paramètres" : "Save settings",
        })
        .click();
      await expect(page.getByRole("status")).toContainText(
        locale === "fr" ? "Vérifiez les champs" : "Check the fields",
      );
    }
    await page.goto("/dashboard/project");
    const checkpoint = page.getByRole("region", {
      name: "État de validation — Sprint 0",
    });
    await expect(
      checkpoint.getByText("6 jalons livrés sur 6", { exact: true }),
    ).toBeVisible();
    await expect(checkpoint.getByRole("listitem")).toHaveCount(0);
    await expect(
      checkpoint.getByRole("link", { name: "Clôture de Sprint 0 (PR #11)" }),
    ).toHaveAttribute("href", "https://github.com/Edleben/ScoGes_App/pull/11");
    await expect(checkpoint).toContainText("Checklist manuelle");
    await expect(checkpoint).toContainText("acceptation du propriétaire");
    await page.goto("/dashboard/users?page=9999");
    await expect(
      page.getByRole("cell", { name: "Aucun membre à afficher.", exact: true }),
    ).toBeVisible();
  });
  test("foundation language switches and navigation preserve the document and access boundaries", async ({
    page,
  }) => {
    test.setTimeout(90_000);
    const owner = await account();
    const target = await tenant(owner, "E2E locale institution");
    await page.goto("/dashboard?locale=en");
    await expect(page).toHaveURL(/\/login\?locale=en$/);
    await page.getByLabel("Email address").fill(owner.email);
    await page.getByLabel("Password", { exact: true }).fill(owner.password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard\?locale=en$/);
    for (const locale of ["fr", "en"] as const) {
      await page
        .getByRole("link", {
          name: locale === "fr" ? "Français" : "English",
          exact: true,
        })
        .click();
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(
        page.getByRole("heading", {
          name:
            locale === "fr" ? "Tableau de bord Sprint 0" : "Sprint 0 dashboard",
          exact: true,
        }),
      ).toBeVisible();
      const nav = page.getByRole("navigation", {
        name: locale === "fr" ? "Navigation principale" : "Main navigation",
      });
      await nav
        .getByRole("link", {
          name: locale === "fr" ? "Tracker projet" : "Project tracker",
        })
        .click();
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(
        page.getByRole("heading", {
          name:
            locale === "fr"
              ? "Tracker des sprints et fonctionnalités"
              : "Sprint and feature tracker",
        }),
      ).toBeVisible();
      await expect(page.getByRole("progressbar").first()).toHaveAttribute(
        "aria-label",
        new RegExp(locale === "fr" ? "Progression" : "Progress"),
      );
      await expect(
        page.getByRole("region", {
          name:
            locale === "fr"
              ? "État de validation — Sprint 0"
              : "Validation status — Sprint 0",
        }),
      ).toContainText(locale === "fr" ? "reste ouverte" : "remains open");
      const closure = page.getByRole("link", {
        name:
          locale === "fr"
            ? "Clôture de Sprint 0 (PR #11)"
            : "Sprint 0 closure (PR #11)",
      });
      await expect(closure).toHaveAttribute(
        "href",
        "https://github.com/Edleben/ScoGes_App/pull/11",
      );
      for (const [fr, en, title] of [
        [
          "Paramètres",
          "Settings",
          locale === "fr"
            ? "Paramètres de l’institution"
            : "Institution settings",
        ],
        [
          "Utilisateurs",
          "Users",
          locale === "fr"
            ? "Administration des membres"
            : "Member administration",
        ],
      ] as const) {
        await nav
          .getByRole("link", { name: locale === "fr" ? fr : en, exact: true })
          .click();
        await expect(
          page.getByRole("heading", { name: title, exact: true }),
        ).toBeVisible();
        if (locale === "en") await expect(page).toHaveURL(/locale=en/);
      }
      await nav
        .getByRole("link", {
          name: locale === "fr" ? "Tableau de bord" : "Dashboard",
          exact: true,
        })
        .click();
      await expect(
        page.getByRole("heading", {
          name:
            locale === "fr" ? "Tableau de bord Sprint 0" : "Sprint 0 dashboard",
          exact: true,
        }),
      ).toBeVisible();
    }
    // The live membership remains authoritative after locale navigation.
    const member = await owner.client
      .from("memberships")
      .select("id,updated_at")
      .eq("tenant_id", target)
      .single();
    expect(member.error).toBeNull();
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page).toHaveURL(/\/login\?locale=en$/);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.goto("/dashboard/settings?locale=en");
    await expect(page).toHaveURL(/\/login\?locale=en$/);
    await page.goto("/missing-foundation-page?locale=en");
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
  });
  test("stale settings forms cannot overwrite a more recent committed change", async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const owner = await account();
    const target = await tenant(owner, "E2E stale settings institution");
    await page.goto("/login");
    await page.getByLabel("Adresse e-mail").fill(owner.email);
    await page.getByLabel("Mot de passe", { exact: true }).fill(owner.password);
    await page
      .getByRole("button", { name: "Se connecter", exact: true })
      .click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto("/dashboard/settings?locale=en");
    const snapshot = await owner.client
      .from("tenant_settings")
      .select("updated_at")
      .eq("tenant_id", target)
      .single();
    if (snapshot.error) throw new Error("Settings snapshot unavailable.");
    const updated = await owner.client.rpc("update_tenant_settings", {
      target_tenant_id: target,
      expected_updated_at: snapshot.data.updated_at,
      new_country: "US",
      new_base_currency: "USD",
      new_timezone: "UTC",
      new_default_locale: "en",
    });
    expect(updated.error).toBeNull();
    expect(updated.data).toBe(true);
    await page
      .getByRole("button", { name: "Save settings", exact: true })
      .click();
    await expect(page.getByRole("status")).toContainText(
      "details have changed",
    );
    await page.reload();
    await expect(page.getByLabel("ISO-2 country")).toHaveValue("US");
    await expect(page.getByLabel("ISO-3 currency")).toHaveValue("USD");
    const audit = await owner.client
      .from("audit_events")
      .select("id")
      .eq("tenant_id", target)
      .eq("action", "tenant.settings.updated");
    expect(audit.error).toBeNull();
    expect(audit.data).toHaveLength(1);
  });
});
