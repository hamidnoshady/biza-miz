// @vitest-environment jsdom

/**
 * GitHub #1586 — the inline setup assistant's contract:
 *  - it sits below the ordinary form in the same column,
 *  - an answer is posted to the shared wizard runtime and the returned
 *    schema-sanitized patch fills the visible form immediately,
 *  - the next missing question appears without clicking Next,
 *  - a completed step shows an explicit review + confirm button that invokes the
 *    form's canonical save (nothing is written merely from conversation),
 *  - AI failures leave the manual form usable.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { SetupInlineAssistant } from "./setup-inline-assistant";
import { schemaForServiceWizardStep, type SetupFieldMeta } from "@/lib/setup-fields";

let fetchMock: ReturnType<typeof vi.fn>;

function draftResponse(draft: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(draft), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function doneStream(payload: Record<string, unknown>) {
  const body = `event: done\ndata: ${JSON.stringify(payload)}\n\n`;
  return new Response(body, {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  });
}

function stub(handler: (url: string, init?: RequestInit) => Response) {
  fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    return handler(String(input), init);
  });
  vi.stubGlobal("fetch", fetchMock);
}

function calls(urlFragment: string) {
  return fetchMock.mock.calls.filter(([input]) => String(input).includes(urlFragment));
}

function Harness({
  initialValues = {},
  onConfirmedSave,
}: {
  initialValues?: Record<string, unknown>;
  onConfirmedSave?: () => Promise<boolean>;
}) {
  const [values, setValues] = useState<Record<string, unknown>>(initialValues);
  const [meta, setMeta] = useState<Record<string, SetupFieldMeta>>({});
  return (
    <div>
      <form aria-label="فرم مرحله">
        <input
          aria-label="نام کسب‌وکار"
          data-setup-field="businessName"
          value={String(values.businessName ?? "")}
          onChange={(event) => setValues((current) => ({ ...current, businessName: event.target.value }))}
        />
        <input
          aria-label="نام شعبه"
          data-setup-field="locationName"
          value={String(values.locationName ?? "")}
          onChange={(event) => setValues((current) => ({ ...current, locationName: event.target.value }))}
        />
      </form>
      <SetupInlineAssistant
        step="business"
        values={values}
        fieldMeta={meta}
        onApplyPatch={(fields, nextMeta) => {
          setValues((current) => ({ ...current, ...fields }));
          setMeta((current) => ({ ...current, ...nextMeta }));
        }}
        onConfirmedSave={onConfirmedSave}
      />
    </div>
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("SetupInlineAssistant", () => {
  it("sits below the existing form and fills the visible field from a sanitized AI patch", async () => {
    stub((url, init) => {
      if (url.startsWith("/api/setup/draft") && (init?.method ?? "GET") === "GET") {
        return draftResponse({ draft: { step: "business", revision: 0, values: {}, fieldMeta: {} } });
      }
      if (url === "/api/ai/chat") {
        return doneStream({
          content: "نام کسب‌وکار ثبت شد. نام شعبهٔ اول چه باشد؟",
          setupPatch: {
            step: "business",
            conflict: false,
            accepted: { businessName: "کافه بهار" },
            rejected: [],
            needsReview: [],
            summary: "نام کسب‌وکار",
            draft: {
              step: "business",
              revision: 1,
              values: { businessName: "کافه بهار" },
              fieldMeta: {
                businessName: {
                  source: "ai",
                  updatedAt: "2026-12-15T10:00:00.000Z",
                  updatedBy: "user-1",
                },
              },
            },
          },
          setupState: {
            step: "business",
            revision: 1,
            complete: false,
            nextQuestion: "نام شعبهٔ اول چه باشد؟",
            nextField: "locationName",
          },
        });
      }
      return draftResponse({});
    });

    const { container } = render(<Harness />);
    await waitFor(() => expect(screen.getByText(/نام کسب‌وکار شما چیست؟/)).toBeTruthy());

    const form = container.querySelector("form")!;
    const assistant = container.querySelector("[data-setup-assistant='inline']")!;
    expect(form.compareDocumentPosition(assistant) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText("پاسخ خود را این‌جا بنویسید…"), {
      target: { value: "نام کافه بهار است" },
    });
    fireEvent.click(screen.getByRole("button", { name: /ارسال پاسخ/ }));

    await waitFor(() => expect((screen.getByLabelText("نام کسب‌وکار") as HTMLInputElement).value).toBe("کافه بهار"));
    expect(screen.getByLabelText("نام کسب‌وکار").getAttribute("data-setup-field")).toBe("businessName");
    // Auto-next question appears right away, no Next click.
    await waitFor(() => expect(screen.getAllByText(/نام شعبهٔ اول چه باشد؟/).length).toBeGreaterThan(0));

    const chatCall = calls("/api/ai/chat")[0];
    const body = JSON.parse(String((chatCall?.[1] as RequestInit | undefined)?.body));
    expect(body).toMatchObject({
      mode: "wizard",
      currentStep: "business",
      setupRevision: 0,
      allowActions: false,
    });
    // No domain write is ever made by the assistant component.
    expect(calls("/api/setup/business")).toHaveLength(0);
  });

  it("requires an explicit confirm click before invoking the form's canonical save", async () => {
    const onConfirmedSave = vi.fn(async () => true);
    stub((url, init) => {
      if (url.startsWith("/api/setup/draft") && (init?.method ?? "GET") === "GET") {
        return draftResponse({ draft: { step: "business", revision: 1, values: {}, fieldMeta: {} } });
      }
      return draftResponse({});
    });

    render(
      <Harness
        initialValues={{
          businessName: "کافه بهار",
          locationName: "شعبه مرکزی",
          currencyDisplay: "toman",
        }}
        onConfirmedSave={onConfirmedSave}
      />,
    );

    await waitFor(() =>
      expect(screen.getByText("اطلاعات لازم این مرحله کامل است")).toBeTruthy(),
    );
    expect(onConfirmedSave).not.toHaveBeenCalled();
    expect(screen.getByText(/هیچ چیزی تا زدن دکمهٔ تأیید ثبت نمی‌شود/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "تأیید و ذخیره و ادامه" }));
    await waitFor(() => expect(onConfirmedSave).toHaveBeenCalledTimes(1));
  });

  it("surfaces an AI credit/provider failure without breaking manual entry", async () => {
    stub((url, init) => {
      if (url.startsWith("/api/setup/draft") && (init?.method ?? "GET") === "GET") {
        return draftResponse({ draft: { step: "business", revision: 0, values: {}, fieldMeta: {} } });
      }
      if (url === "/api/ai/chat") {
        return new Response(
          JSON.stringify({ error: "ai_credit_required", message: "اعتبار هوش مصنوعی کافی نیست." }),
          { status: 402, headers: { "Content-Type": "application/json" } },
        );
      }
      return draftResponse({});
    });

    render(<Harness />);
    await waitFor(() => expect(screen.getByText(/نام کسب‌وکار شما چیست؟/)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText("پاسخ خود را این‌جا بنویسید…"), {
      target: { value: "کافه بهار" },
    });
    fireEvent.click(screen.getByRole("button", { name: /ارسال پاسخ/ }));
    await waitFor(() => expect(screen.getAllByText(/اعتبار هوش مصنوعی کافی نیست/).length).toBeGreaterThan(0));

    // Manual input stays usable and is not overwritten.
    const manual = screen.getByLabelText("نام کسب‌وکار");
    fireEvent.change(manual, { target: { value: "دستی" } });
    expect((manual as HTMLInputElement).value).toBe("دستی");
  });

  it("can be collapsed and restored by the user", async () => {
    stub(() => draftResponse({ draft: { step: "business", revision: 0, values: {}, fieldMeta: {} } }));
    render(<Harness />);
    await waitFor(() => expect(screen.getByText(/نام کسب‌وکار شما چیست؟/)).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "پنهان‌کردن دستیار راه‌اندازی" }));
    expect(screen.getByText(/دستیار راه‌اندازی پنهان است/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "نمایش دستیار راه‌اندازی" }));
    await waitFor(() => expect(screen.getByText(/نام کسب‌وکار شما چیست؟/)).toBeTruthy());
  });

  it("shows a conflict review instead of overwriting a newer draft", async () => {
    stub((url, init) => {
      if (url.startsWith("/api/setup/draft") && (init?.method ?? "GET") === "GET") {
        return draftResponse({ draft: { step: "business", revision: 3, values: {}, fieldMeta: {} } });
      }
      if (url === "/api/ai/chat") {
        return doneStream({
          content: "اعمال نشد.",
          setupPatch: {
            step: "business",
            conflict: true,
            accepted: {},
            rejected: [],
            draft: {
              step: "business",
              revision: 4,
              values: { businessName: "نسخهٔ زبانهٔ دیگر" },
              fieldMeta: {},
            },
          },
          setupState: null,
        });
      }
      return draftResponse({});
    });

    render(<Harness />);
    await waitFor(() => expect(screen.getByText(/نام کسب‌وکار شما چیست؟/)).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText("پاسخ خود را این‌جا بنویسید…"), {
      target: { value: "نام من" },
    });
    fireEvent.click(screen.getByRole("button", { name: /ارسال پاسخ/ }));
    await waitFor(() => expect(screen.getByText(/پیش‌نویس در زبانهٔ دیگری تغییر کرده است/)).toBeTruthy());
    expect(screen.getByRole("button", { name: "بارگذاری نسخهٔ جدیدتر" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "ذخیرهٔ نسخهٔ من" })).toBeTruthy();
    // Stale patch was not applied to the visible form.
    expect((screen.getByLabelText("نام کسب‌وکار") as HTMLInputElement).value).toBe("");
  });

  it("restores a persisted draft, overlays it on the form, and autosaves manual edits with the revision", async () => {
    stub((url, init) => {
      if (url.startsWith("/api/setup/draft") && (init?.method ?? "GET") === "GET") {
        return draftResponse({
          draft: {
            step: "business",
            revision: 2,
            values: { businessName: "از پیش‌نویس" },
            fieldMeta: { businessName: { source: "ai", updatedAt: "2026-12-15T10:00:00.000Z" } },
          },
        });
      }
      if (url === "/api/setup/draft" && init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        return draftResponse({
          draft: {
            step: "business",
            revision: body.expectedRevision + 1,
            values: body.patch,
            fieldMeta: { businessName: { source: "manual", updatedAt: "2026-12-15T10:01:00.000Z" } },
          },
          accepted: body.patch,
          rejected: [],
          needsReview: [],
        });
      }
      return draftResponse({});
    });

    render(<Harness />);
    await waitFor(() =>
      expect((screen.getByLabelText("نام کسب‌وکار") as HTMLInputElement).value).toBe("از پیش‌نویس"),
    );
    fireEvent.change(screen.getByLabelText("نام کسب‌وکار"), { target: { value: "دستی" } });
    await waitFor(() => expect(calls("/api/setup/draft").some(([, init]) => (init as RequestInit | undefined)?.method === "PUT")).toBe(true));
    const putCall = calls("/api/setup/draft").find(([, init]) => (init as RequestInit | undefined)?.method === "PUT")!;
    const body = JSON.parse(String((putCall[1] as RequestInit).body));
    expect(body).toMatchObject({
      step: "business",
      expectedRevision: 2,
      source: "manual",
      patch: { businessName: "دستی" },
    });
  });

  it("supports a dynamic service-step schema without the generic draft endpoints", async () => {
    stub((url) => {
      if (url === "/api/ai/chat") {
        return doneStream({
          content: "سال مالی ثبت شد.",
          setupPatch: {
            step: "app_setup",
            conflict: false,
            accepted: { fiscalYear: "1404" },
            rejected: [],
            needsReview: [],
            draft: {
              step: "app_setup",
              revision: 0,
              values: { fiscalYear: "1404" },
              fieldMeta: { fiscalYear: { source: "ai", updatedAt: "2026-12-15T10:00:00.000Z" } },
            },
          },
          setupState: {
            step: "app_setup",
            revision: 0,
            complete: false,
            nextQuestion: "واحد پایش چیست؟",
            nextField: "moneyUnit",
          },
        });
      }
      return draftResponse({});
    });
    const schema = schemaForServiceWizardStep({
      key: "fiscal",
      title: "سال مالی",
      description: "x",
      fields: [
        { key: "fiscalYear", label: "سال مالی", kind: "number", required: true },
        {
          key: "moneyUnit",
          label: "واحد",
          kind: "select",
          required: true,
          options: [{ value: "toman", label: "تومان" }],
        },
      ],
    });
    function DynamicHarness() {
      const [values, setValues] = useState<Record<string, unknown>>({});
      return (
        <SetupInlineAssistant
          step="app_setup"
          schema={schema}
          persistDraft={false}
          values={values}
          onApplyPatch={(fields) => setValues((current) => ({ ...current, ...fields }))}
          extraChatBody={{
            setupServiceApp: "accounting",
            setupServiceStep: "fiscal",
            setupValues: values,
          }}
        />
      );
    }
    render(<DynamicHarness />);
    await waitFor(() => expect(screen.getByText("سال مالی چیست؟")).toBeTruthy());
    fireEvent.change(screen.getByPlaceholderText("پاسخ خود را این‌جا بنویسید…"), {
      target: { value: "۱۴۰۴" },
    });
    fireEvent.click(screen.getByRole("button", { name: /ارسال پاسخ/ }));
    await waitFor(() => expect(screen.getByText("واحد چیست؟")).toBeTruthy());
    expect(calls("/api/setup/draft")).toHaveLength(0);
    const body = JSON.parse(String((calls("/api/ai/chat")[0][1] as RequestInit).body));
    expect(body).toMatchObject({
      currentStep: "app_setup",
      setupServiceApp: "accounting",
      setupServiceStep: "fiscal",
    });
  });
});
