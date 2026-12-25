export const billingEnrollmentColumns =
  "id,year_id,students(code,name),academic_years(name),enrollment_billing_categories(billing_categories(label_fr,label_en))";

export type BillingEnrollment = {
  id: string;
  year_id: string;
  students: { code: string; name: string } | null;
  academic_years: { name: string } | null;
  enrollment_billing_categories: {
    billing_categories: { label_fr: string; label_en: string } | null;
  } | null;
};
