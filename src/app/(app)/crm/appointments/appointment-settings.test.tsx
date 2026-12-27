// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AppointmentSettings } from "./appointment-settings";

vi.mock("@/app/dashboard/jalali-date-picker", () => ({ JalaliDatePicker: () => null }));
afterEach(cleanup);

it("submits Persian appointment numbers as integers and distinguishes an empty price from zero", () => {
  const save = vi.fn();
  render(<AppointmentSettings item={{ kind: "service" }} zone="Asia/Tehran" resources={[]} saving={false} save={save} />);
  const duration = screen.getByLabelText(/مدت خدمت/) as HTMLInputElement;
  const price = screen.getByLabelText(/قیمت نمایشی/) as HTMLInputElement;
  fireEvent.change(duration, { target: { value: "۴۵" } });
  fireEvent.change(price, { target: { value: "۱۲۵۰۰۰۰" } });
  expect(price.value).toBe("۱٬۲۵۰٬۰۰۰");
  fireEvent.submit(duration.form!);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ duration: 45, price_rial: 1250000 }));
  fireEvent.change(price, { target: { value: "۰" } });
  fireEvent.submit(duration.form!);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ price_rial: 0 }));
  fireEvent.change(price, { target: { value: "" } });
  fireEvent.submit(duration.form!);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ price_rial: null }));
});
