// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
const { signup, recovery } = vi.hoisted(() => ({
  signup: vi.fn(),
  recovery: vi.fn(),
}));
vi.mock("@/modules/identity/actions", () => ({
  signUpAction: signup,
  signInAction: vi.fn(),
  requestPasswordResetAction: recovery,
  updatePasswordAction: vi.fn(),
}));
vi.mock("@/modules/identity/invitation-actions", () => ({
  acceptInvitationAction: vi.fn(),
  captureInvitationAction: vi.fn(),
}));
import { AuthForm } from "./auth-form";
import { authText } from "@/modules/identity/auth-messages";
afterEach(cleanup);

it("submits recovery once, disables pending submission and does not resend on success rerender", async () => {
  recovery.mockClear();
  let complete!: (value: { ok: boolean; message: string }) => void;
  recovery.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const { rerender } = render(<AuthForm mode="recovery" locale="en" />);
  expect(recovery).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText(authText("en", "email")), {
    target: { value: "synthetic@example.invalid" },
  });
  fireEvent.click(
    screen.getByRole("button", { name: authText("en", "submit") }),
  );
  await waitFor(() => expect(recovery).toHaveBeenCalledTimes(1));
  expect(screen.getByRole("button")).toBeDisabled();
  fireEvent.click(screen.getByRole("button"));
  expect(recovery).toHaveBeenCalledTimes(1);
  complete({ ok: true, message: authText("en", "checkEmail") });
  await waitFor(() => expect(screen.getByRole("button")).not.toBeDisabled());
  rerender(<AuthForm mode="recovery" locale="en" />);
  expect(recovery).toHaveBeenCalledTimes(1);
});

for (const locale of ["fr", "en"] as const) {
  it.each(["signup", "reset"] as const)(
    `shows accessible ${locale} new-password requirements for %s`,
    (mode) => {
      render(<AuthForm mode={mode} locale={locale} />);
      for (const label of ["password", "confirm"] as const) {
        const field = screen.getByLabelText(authText(locale, label), {
          exact: true,
        });
        expect(field).toHaveAttribute("minlength", "12");
        expect(field).toHaveAttribute("maxlength", "128");
        expect(field).toHaveAttribute("autocomplete", "new-password");
        expect(field).toHaveAccessibleDescription(
          authText(locale, "passwordHint"),
        );
      }
    },
  );
  it(`keeps ${locale} legacy login fields free of new-password requirements`, () => {
    render(<AuthForm mode="login" locale={locale} />);
    const password = screen.getByLabelText(authText(locale, "password"), {
      exact: true,
    });
    expect(password).toHaveAttribute("minlength", "8");
    expect(password).toHaveAttribute("autocomplete", "current-password");
    expect(password).not.toHaveAttribute("aria-describedby");
    expect(
      screen.queryByText(authText(locale, "passwordHint")),
    ).not.toBeInTheDocument();
  });
  it(`keeps the entered email and clears passwords after a ${locale} provider failure`, async () => {
    signup.mockResolvedValue({
      ok: false,
      message: authText(locale, "emailRateLimited"),
    });
    const { container } = render(<AuthForm mode="signup" locale={locale} />);
    const email = screen.getByLabelText(authText(locale, "email"));
    fireEvent.change(email, { target: { value: "synthetic@example.invalid" } });
    fireEvent.change(
      screen.getByLabelText(authText(locale, "password"), { exact: true }),
      { target: { value: "Synthetic-PasswordAa1!" } },
    );
    fireEvent.change(screen.getByLabelText(authText(locale, "confirm")), {
      target: { value: "Synthetic-PasswordAa1!" },
    });
    fireEvent.submit(container.querySelector("form")!);
    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent(
        authText(locale, "emailRateLimited"),
      ),
    );
    expect(email).toHaveValue("synthetic@example.invalid");
    expect(
      screen.getByLabelText(authText(locale, "password"), { exact: true }),
    ).toHaveValue("");
    expect(screen.getByLabelText(authText(locale, "confirm"))).toHaveValue("");
  });
}
