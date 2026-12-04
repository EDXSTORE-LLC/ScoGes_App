import { expect, it, vi } from "vitest";
const { page } = vi.hoisted(() => ({ page: vi.fn(() => null) }));
vi.mock("@/components/auth/auth-page", () => ({ AuthPage: page }));
import ForgotPasswordPage from "./page";

it("GET rendering only selects the recovery UI and does not submit an action", () => {
  const searchParams = Promise.resolve({ locale: "en" });
  const element = ForgotPasswordPage({ searchParams });
  expect(element.type).toBe(page);
  expect(element.props).toEqual({ mode: "recovery", searchParams });
  expect(page).not.toHaveBeenCalled();
});
