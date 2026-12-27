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

it("keeps end-of-day distinct from 23:59 and submits localized time selections in minutes", () => {
  const save = vi.fn();
  const value = { id: "r1", revision: 1, label: "اتاق", capacity: 1, active: true,
    weekdays: [1], closed_dates: [], opens: 547, closes: 1440 };
  render(<AppointmentSettings item={{ kind: "resource", value }} zone="Asia/Tehran" resources={[]} saving={false} save={save} />);
  const hour = screen.getByLabelText("ساعت آغاز کار") as HTMLSelectElement;
  const minute = screen.getByLabelText("دقیقه آغاز کار") as HTMLSelectElement;
  expect(hour.selectedOptions[0].textContent).toBe("۰۹");
  expect(minute.selectedOptions[0].textContent).toBe("۰۷");
  fireEvent.change(hour, { target: { value: "8" } });
  fireEvent.change(minute, { target: { value: "59" } });
  fireEvent.change(screen.getByLabelText("ظرفیت هم‌زمان"), { target: { value: "۱۲" } });
  fireEvent.submit(hour.form!);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ opens: 539, closes: 1440, capacity: 12 }));
  fireEvent.click(screen.getByLabelText("تا پایان همین روز"));
  fireEvent.submit(hour.form!);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ closes: 1439 }));
  fireEvent.change(screen.getByLabelText("ساعت پایان کار"), { target: { value: "17" } });
  fireEvent.change(screen.getByLabelText("دقیقه پایان کار"), { target: { value: "1" } });
  fireEvent.submit(hour.form!);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ closes: 1021 }));
});
