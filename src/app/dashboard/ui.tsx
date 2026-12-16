"use client";

/** Small shared UI pieces for dashboard pages (menu management, POS). */
import { CircleAlertIcon, InfoIcon } from "lucide-react";
import { narrowSupportingTextClass } from "./typography";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { recordApiFailure } from "@/lib/error-report";
import { recordRouteStage, type RouteTimingOutcome } from "@/lib/route-instrumentation";
import { FIXED_ASSET_ERROR_TRANSLATIONS } from "@/lib/fixed-assets-errors";
import { RETAIL_RETURN_ERROR_TRANSLATIONS } from "@/lib/retail-return-errors";

/**
 * How long a dashboard request may stay unanswered before `api()` gives up on
 * it itself (issue #909 §13 — "no read deadline/timeout"). Before this, a
 * stalled connection — a sleeping laptop waking back up mid-request, a proxy
 * that accepted the connection and then never answered — left the caller's
 * `!data` branch rendering a skeleton forever, with no path back to a Retry
 * button because the promise the UI was waiting on simply never settled.
 * Generous on purpose: the slowest legitimate dashboard reads (a big report,
 * an export) are well inside it, matching the wizard's own
 * `SETUP_REQUEST_TIMEOUT_MS` in `setup/ui.tsx`. Override per call with
 * `init.timeoutMs` for a route known to need longer (or shorter, e.g. a
 * type-ahead search).
 */
export const API_REQUEST_TIMEOUT_MS = 60_000;

/**
 * The dashboard's fetch wrapper.
 *
 * Never rejects. A screen that calls this inside `void api(…).then(…)` — which
 * is most of them — would otherwise turn a dropped connection, a closed laptop
 * lid or a component that unmounted mid-request into an unhandled promise
 * rejection, and the caller's `.then` would never run to clear its loading
 * state. So a transport failure comes back as `ok: false` carrying
 * `error: "network_error"`, which `errorMessage` renders in Persian and every
 * caller already handles as "the server said no".
 *
 * `aborted` is the one case a caller must *not* treat as an error: it means the
 * request was cancelled deliberately (a newer search replaced it, the section
 * unmounted), so there is nobody left to show a message to and no state worth
 * writing. It carries no `network_error`, because a superseded request is the
 * normal path rather than a failure. Callers that pass `init.signal` should
 * check it before touching state; callers that do not can ignore the field.
 *
 * Two issue #909 additions, both additive to the contract above:
 *
 * - **Read deadline.** `api()` now owns its own `AbortController` and races it
 *   against `API_REQUEST_TIMEOUT_MS` (or `init.timeoutMs`), *composed* with a
 *   caller-supplied `init.signal` rather than replacing it — many sections
 *   already pass their own signal to cancel a stale, superseded request
 *   (changed filters, changed date range), and that scope-cancellation
 *   contract must keep working unchanged. A deadline firing is reported to
 *   the caller as an ordinary `ok:false` failure (`code: "timeout"`), never as
 *   `aborted:true` — nobody deliberately cancelled it, so it is exactly the
 *   kind of failure a Retry button exists for, unlike a superseded request.
 * - **Malformed-200 detection.** A response in the 2xx range whose body is
 *   present but is not valid JSON (an HTML error page from a reverse proxy, a
 *   body cut off mid-stream while `res.ok` had already been decided) used to
 *   come back as `ok:true, data:{}` — a silent, undetectable failure that
 *   looked to every caller like "the server said yes, with nothing to report",
 *   not "the response is unreadable". That is now `ok:false` with
 *   `code: "malformed_response"`. A *genuinely* empty body on a 2xx (the 204 a
 *   handful of DELETE routes return, or any 200 that legitimately says
 *   nothing) is unaffected: an empty body has always meant `data: {}`, and
 *   still does.
 *
 * Three more issue #909 additions:
 *
 * - **Mutations and streaming calls are exempt from the read deadline by
 *   default.** The 60s deadline exists so a *read* can always reach a Retry
 *   button instead of hanging forever — retrying a GET is always safe. A
 *   mutation (`POST`/`PUT`/`PATCH`/`DELETE`) is different: aborting the
 *   client's connection after 60s does not tell the server to stop, so a
 *   slow-but-succeeding write would be reported to the user as a failure
 *   while it actually lands — exactly the ambiguous state the security
 *   requirement ("do not auto-retry a financial mutation") exists to avoid,
 *   since a person told "that failed, try again" after a write that in fact
 *   succeeded is the one path to a duplicate. So a non-GET/HEAD request gets
 *   no deadline unless the caller explicitly asks for one via `timeoutMs`,
 *   and `init.stream: true` opts *any* method out the same way, for a
 *   long-lived connection (a streaming AI response, a future SSE endpoint)
 *   that is long by design rather than stuck. `timeoutMs`, when given,
 *   always wins over both defaults — an explicit ask is never second-guessed.
 * - **Slow-read notice.** `init.onSlow`, when given, fires once if the
 *   request has not settled within five seconds (independent of, and far
 *   short of, the 60s deadline — this is the UX "still working" threshold
 *   issue #909 asks every slow read to surface, not a failure). It never
 *   fires for a request that settles sooner, never fires twice, and is
 *   cleared on every exit path including a caller cancellation — a stale
 *   "still working" notice after the screen has already moved on is exactly
 *   the single-announcement-owner violation the shared resource-state hook
 *   (`resource-state.ts`) exists to prevent. `onSlow` fires for a mutation or
 *   a streamed call too, independent of whether the deadline itself applies:
 *   "this is taking a while" is honest information regardless of method.
 * - **401/403 classification.** A server's 401/403 should already answer
 *   `{ error: "unauthorized" | "forbidden" }`, but an upstream proxy's own
 *   401 page, or a route that only sets the status and not a body, used to
 *   reach the caller as an empty `data` with no code — `ERROR_MESSAGES`
 *   had nothing to key off and every caller fell back to a generic failure
 *   string instead of the specific "you are signed out" / "not permitted"
 *   one. `api()` now fills in that code itself whenever the status says 401
 *   or 403 and the body did not already carry a string `error` — a pure
 *   normalization that changes no behavior when the server already answers
 *   correctly, and never touches session/permission handling itself (that
 *   stays entirely server-side, per issue #909's security requirements).
 */
export async function api<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit & {
    /** Overrides the default read deadline for this one call — including enabling one for a mutation, or disabling one for a GET. */
    timeoutMs?: number;
    /** This call is a long-lived/streaming connection: never apply a default read deadline. `timeoutMs`, if also given, still wins. */
    stream?: boolean;
    /** Fires once, at most, if the request has not settled within ~5s. Never fires for a cancelled/superseded request. */
    onSlow?: () => void;
  },
): Promise<{ ok: boolean; status: number; data: T; aborted: boolean }> {
  const method = init?.method ?? "GET";
  const callerSignal = init?.signal;
  const isSafeMethod = method === "GET" || method === "HEAD";
  // Explicit always wins; otherwise a mutation or a streamed call gets no
  // deadline, and an ordinary read gets the platform default. See the
  // "Mutations and streaming calls are exempt..." block above.
  const effectiveTimeoutMs =
    init?.timeoutMs ?? (init?.stream ? null : isSafeMethod ? API_REQUEST_TIMEOUT_MS : null);
  // The deadline aborts its own controller rather than touching the caller's
  // — a caller's AbortController is often reused as the *identity* a screen
  // checks later (`controller.signal.aborted`), and a timeout must never
  // make that look like the caller's own doing. `AbortSignal.any` composes
  // the two without a custom listener to register/clean up: the signal that
  // reaches `fetch` stays correctly "aborted" for as long as anything holds
  // it, including after this call has already settled and a caller aborts
  // its own controller later — unlike a manually-removed `addEventListener`,
  // which would silently stop propagating once this function's own cleanup
  // ran.
  const timeoutController = new AbortController();
  // Distinguishes *why* the fetch's signal fired: a caller-driven
  // cancellation must keep reporting `aborted:true` with no message (the
  // existing contract every section already relies on); a deadline firing
  // must not — there was nobody to deliberately cancel it, so it is a
  // failure a Retry button should offer, exactly like a dropped connection.
  let timedOut = false;
  const timer =
    effectiveTimeoutMs === null
      ? null
      : setTimeout(() => {
          timedOut = true;
          timeoutController.abort();
        }, effectiveTimeoutMs);
  const onSlow = init?.onSlow;
  // Issue #909 — redacted timing instrumentation (route-instrumentation.ts):
  // the slow-read notice always records a "slow" sample (by route family,
  // not the raw URL), whether or not this particular caller wired up an
  // `onSlow` UI affordance, so "which route families feel slow" is visible
  // app-wide, not only on the screens that happen to render a notice for it.
  const startedAt = performance.now();
  const slowTimer = setTimeout(() => {
    recordRouteStage({ method, url, stage: "slow", durationMs: performance.now() - startedAt });
    onSlow?.();
  }, 5_000);
  const signal = callerSignal ? AbortSignal.any([callerSignal, timeoutController.signal]) : timeoutController.signal;
  // Helper to detect abort at any point: AbortController can fire between
  // `await fetch(...)` resolving and our next `await res.json()`, or even
  // mid-stream during JSON parsing, in which case the json() catch block would
  // otherwise surface as a spurious ok:true/empty-body (issue #824 review
  // item 3). Check the signal explicitly on every exit path.
  const isAborted = () => callerSignal?.aborted === true;
  // Every exit path below returns through here, so the "settled" timing
  // sample — issue #909's instrumentation "by route family and stage" — can
  // never be forgotten on a new return added later, and the `outcome` enum
  // passed in is exactly the same vocabulary `recordApiFailure`'s `code`
  // already uses, never the response body or a free-text message.
  const settle = (
    result: { ok: boolean; status: number; data: T; aborted: boolean },
    outcome: RouteTimingOutcome,
  ) => {
    recordRouteStage({ method, url, stage: "settled", durationMs: performance.now() - startedAt, outcome, status: result.status });
    return result;
  };
  try {
    const res = await fetch(url, {
      headers: init?.body instanceof FormData ? undefined : { "Content-Type": "application/json" },
      ...init,
      signal,
    });
    // Abort can fire between headers arriving and body consumption.
    if (isAborted()) {
      return settle({ ok: false, status: 0, data: {} as T, aborted: true }, "aborted");
    }
    if (timedOut) {
      recordApiFailure({ method, url, status: 0, code: "timeout", force: true });
      return settle({ ok: false, status: 0, data: { error: "timeout" } as T, aborted: false }, "timeout");
    }
    let data: T;
    let malformed = false;
    // A real `fetch()` Response (or any double that bothers to implement
    // `clone()`) can only have its body read once — `res.json()` on a
    // non-empty, non-JSON body consumes the stream and throws, with no way
    // to go back and ask "was that actually empty, or just unreadable?". So
    // for anything `clone`-capable, read via `.text()` on a clone and parse
    // it ourselves, which can tell the two apart. Plenty of this codebase's
    // tests hand `api()` a minimal `{ ok, status, json() }` object with no
    // `clone()` (and often no `text()` either) — those keep the exact
    // pre-#909 behavior of `res.json()` alone, so this stays additive rather
    // than asking ~200 existing test doubles to grow a method they have no
    // reason to implement.
    if (typeof (res as { clone?: unknown }).clone === "function") {
      try {
        const text = await res.clone().text();
        if (text === "") {
          data = {} as T;
        } else {
          try {
            data = JSON.parse(text) as T;
          } catch {
            data = {} as T;
            malformed = true;
          }
        }
      } catch {
        // The body stream itself was aborted mid-read (order matters — see
        // the comment on the equivalent check in the outer catch below).
        if (isAborted()) {
          return settle({ ok: false, status: 0, data: {} as T, aborted: true }, "aborted");
        }
        if (timedOut) {
          recordApiFailure({ method, url, status: 0, code: "timeout", force: true });
          return settle({ ok: false, status: 0, data: { error: "timeout" } as T, aborted: false }, "timeout");
        }
        data = {} as T;
      }
    } else {
      try {
        data = (await res.json()) as T;
      } catch {
        if (isAborted()) {
          return settle({ ok: false, status: 0, data: {} as T, aborted: true }, "aborted");
        }
        if (timedOut) {
          recordApiFailure({ method, url, status: 0, code: "timeout", force: true });
          return settle({ ok: false, status: 0, data: { error: "timeout" } as T, aborted: false }, "timeout");
        }
        // A 204, or a test double's mock body that is not valid JSON — the
        // pre-#909 behaviour for anything that cannot prove otherwise.
        data = {} as T;
      }
    }
    if (isAborted()) {
      return settle({ ok: false, status: 0, data: {} as T, aborted: true }, "aborted");
    }
    if (timedOut) {
      recordApiFailure({ method, url, status: 0, code: "timeout", force: true });
      return settle({ ok: false, status: 0, data: { error: "timeout" } as T, aborted: false }, "timeout");
    }
    if (malformed && res.ok) {
      // A "successful" response nobody can actually read. Forced: a 2xx
      // status is not `isNotableApiFailure` on its own, but an unreadable
      // 2xx body is unambiguously a bug worth the technical report.
      recordApiFailure({ method, url, status: res.status, code: "malformed_response", force: true });
      return settle({ ok: false, status: res.status, data: { error: "malformed_response" } as T, aborted: false }, "malformed_response");
    }
    // 401/403 classification (issue #909 §13) — fill in the code only when
    // the body did not already carry one, so a server that already answers
    // `{ error: "unauthorized" }` or a more specific reason (a route that
    // distinguishes "session expired" from "wrong role", say) is never
    // overwritten. This is read-side normalization only: it does not redirect,
    // sign anyone out, or otherwise act on the session — every one of those
    // stays the server's decision, exactly as issue #909's security
    // requirements ask.
    if ((res.status === 401 || res.status === 403) && typeof (data as { error?: unknown })?.error !== "string") {
      data = { ...data, error: res.status === 401 ? "unauthorized" : "forbidden" };
    }
    // Expired-session path (issue #909 §13 follow-up; coordinates with, but
    // does not fold in, #885/#889's own login/session work). The block above
    // never *acts* on a 401/403 — it only normalizes the word. Left there,
    // every caller still just printed that word as an inert Persian label
    // ("وارد نشده‌اید.") with nothing a member could do about it short of
    // typing `/login` by hand. This does not add a new judgment of its own:
    // `error === "unauthorized"` is the server's own, already-normalized
    // statement that the session is gone (never emitted for a merely wrong
    // password/code — those use their own codes, e.g. `invalid_credentials` —
    // so this cannot misfire during an ordinary login/OTP/MFA step). A 403
    // ("forbidden") is deliberately excluded: that session is still valid,
    // just short a permission, and forcing a logout over it would be wrong.
    // Dispatched as an event, not a direct redirect, so this stays read-side
    // normalization with one additive, opt-in listener
    // (SessionExpiryListener, mounted only in the authenticated shell) rather
    // than this shared fetch helper reaching into routing/session state
    // itself; every existing caller that does not listen is unaffected.
    if (
      res.status === 401 &&
      typeof window !== "undefined" &&
      (data as { error?: unknown })?.error === "unauthorized"
    ) {
      window.dispatchEvent(new CustomEvent("biza:session-expired"));
    }
    // Section 12 (professional error handling) follow-up: a 5xx is the
    // server itself failing, not a validation rejection — worth capturing in
    // the same exportable log a render error uses, without changing what the
    // caller sees on screen. See error-report.ts's isNotableApiFailure.
    if (!res.ok) {
      recordApiFailure({
        method,
        url,
        status: res.status,
        code: typeof (data as { error?: unknown })?.error === "string" ? (data as { error: string }).error : undefined,
      });
    }
    return settle({ ok: res.ok, status: res.status, data, aborted: false }, res.ok ? "ok" : "http_error");
  } catch (err) {
    // Consumers use the result to release their busy state. Letting a dropped
    // connection reject instead left forms permanently disabled and effects
    // with an unhandled rejection, with no Persian explanation for the user.
    //
    // A deliberate cancellation is reported separately rather than as an error:
    // `network_error` would put «ارتباط با سرور برقرار نشد» on screen every time
    // a newer search superseded an older one, which is the normal path, not a
    // failure. Callers that pass `init.signal` check `aborted` and return.
    // Order matters: our own controller fires `AbortError` for *both* a
    // caller cancellation and a deadline, and only `isAborted()` (the
    // caller's own signal) and `timedOut` (our timer) know which one it
    // actually was. A bare `AbortError` neither of those two explains cannot
    // happen in practice (nothing else ever calls `controller.abort()`), but
    // falls through to the ordinary network-error case rather than being
    // misreported as a silent, message-less cancellation.
    if (isAborted()) {
      return settle({ ok: false, status: 0, data: {} as T, aborted: true }, "aborted");
    }
    if (timedOut) {
      recordApiFailure({ method, url, status: 0, code: "timeout", force: true });
      return settle({ ok: false, status: 0, data: { error: "timeout" } as T, aborted: false }, "timeout");
    }
    recordApiFailure({ method, url, status: 0, code: "network_error" });
    return settle(
      {
        ok: false,
        status: 0,
        data: { error: "network_error" } as T,
        aborted: false,
      },
      "network_error",
    );
  } finally {
    if (timer) clearTimeout(timer);
    clearTimeout(slowTimer);
  }
}

/** Persian messages for the API's error codes. */
const ERROR_MESSAGES: Record<string, string> = {
  invalid_vendor: "تأمین‌کننده باید شخص فعال همین کسب‌وکار با نقش تأمین‌کننده باشد؛ انتخاب را دوباره بررسی کنید.",
    // The fixed-asset register's domain errors live in their own dictionary
    // (fixed-assets-errors.ts) — spread here so every screen shares them.
    ...FIXED_ASSET_ERROR_TRANSLATIONS,
    // Issue #918 — the retail supplier-return voucher's domain errors, same
    // single-dictionary pattern (retail-return-errors.ts).
    ...RETAIL_RETURN_ERROR_TRANSLATIONS,
    unauthorized: "وارد نشده‌اید.",
    forbidden: "دسترسی مجاز نیست.",
    bad_request: "درخواست نامعتبر بود.",
    // The synthetic code `api()` answers when fetch itself dies — offline, or
    // the server unreachable — so screens can say *why* instead of the generic
    // fallback.
    network_error: "ارتباط با سرور برقرار نشد. اتصال اینترنت را بررسی کنید و دوباره تلاش کنید.",
    // Issue #909 — api()'s own read deadline and malformed-200 detection.
    timeout: "پاسخ سرور بیش از حد معمول طول کشید. دوباره تلاش کنید.",
    malformed_response: "پاسخ سرور قابل خواندن نبود. دوباره تلاش کنید.",
    missing_fields: "فیلدهای الزامی را پر کنید.",
    no_location: "شعبه‌ای ثبت نشده است.",
    invalid_rate: "نرخ مالیات باید بین ۰ و ۱۰۰ باشد.",
    // خطاهای فروش (order-cart.ts / order-line-modifiers.ts /
    // menu-modifier-integrity.ts). سایر کدهای فروش — item_not_found،
    // invalid_item، invalid_modifier، invalid_modifier_selection و
    // feature_disabled — بالاتر در همین جدول تعریف شده‌اند.
    duplicate_modifier: "این افزودنی قبلاً برای همین آیتم انتخاب شده است.",
    item_not_available: "این آیتم یا دستهٔ آن در منو فعال نیست.",
    modifier_group_unsatisfiable:
      "این گروه افزودنی با گزینه‌های فعال فعلی قابل انتخاب نیست؛ با مدیر منو تماس بگیرید.",
    campaign_audience_limit_exceeded:
      "این بخش بیش از سقف ارسال یک‌باره مخاطب دارد. برای ارسال کامل، بخش مشتریان را کوچک‌تر کنید.",
    campaign_has_no_recipients:
      "در این بخش، مشتریِ دارای رضایت و راه ارتباطیِ قابل‌ارسال وجود ندارد.",
    // لیست قیمت‌ها
    duplicate_name: "لیستی با همین نام وجود دارد.",
    scope_items_not_in_branch:
      "یکی از کالاهای انتخاب‌شده در این شعبه نیست؛ فهرست را دوباره بارگذاری کنید و انتخاب را تکرار کنید.",
    invalid_quick_update_value:
      "مقدار تغییر معتبر نیست؛ درصد باید بین ‎−۱۰۰ تا ۱۰٬۰۰۰ باشد و مبلغ، عددی صحیح و در محدودهٔ مجاز.",
    // F03 — the scope a quick update names. Each rejection is its own sentence:
    // a single generic error left the operator unable to tell "nothing was
    // selected" from "the selection had a stale id", and the whole point of the
    // explicit scope is that the wrong one is refused *visibly*.
    missing_scope:
      "مشخص کنید تغییر روی همهٔ کالاها اعمال شود یا فقط کالاهای انتخاب‌شده.",
    invalid_scope: "محدودهٔ تغییر معتبر نیست.",
    invalid_scope_kind: "نوع محدودهٔ تغییر معتبر نیست؛ «همه» یا «انتخاب‌شده» را انتخاب کنید.",
    selected_scope_requires_ids: "برای تغییر انتخابی، دست‌کم یک کالا انتخاب کنید.",
    selected_scope_too_large: "تعداد کالاهای انتخاب‌شده از سقف ۲٬۰۰۰ مورد بیشتر است؛ محدوده را کوچک‌تر کنید.",
    empty_itemIds:
      "فهرست کالاهای انتخاب‌شده خالی است و به‌جای اعمال به همه، رد شد. برای تغییر همهٔ کالاها «همه» را انتخاب کنید.",
    invalid_itemIds_not_array: "فهرست کالاهای انتخاب‌شده معتبر نیست؛ صفحه را تازه کنید.",
    invalid_item_id: "شناسهٔ یکی از کالاهای انتخاب‌شده معتبر نیست؛ صفحه را تازه کنید.",
    duplicate_item_id: "فهرست کالاهای انتخاب‌شده تکراری است؛ صفحه را تازه کنید و دوباره انتخاب کنید.",
    // Price-cell refusals, shown next to the cell that was refused.
    sale_price_must_be_positive: "قیمت فروش باید بزرگ‌تر از صفر باشد.",
    clear_not_supported:
      "خالی‌کردن این قیمت پشتیبانی نمی‌شود؛ برای بی‌اثرکردن کالا آن را غیرقابل فروش کنید.",
    purchase_cost_locked_with_stock:
      "قیمت خرید کالای دارای موجودی قابل تغییر نیست؛ ابتدا موجودی را صفر کنید یا از سند خرید اصلاح کنید.",
    invalid_price_list_id: "لیست قیمت انتخاب‌شده معتبر نیست.",
    invalid_range: "بازهٔ تاریخ نامعتبر است؛ «از تاریخ» باید پیش از «تا تاریخ» باشد.",
    invalid_margin: "درصد حاشیه سود باید از ۰ تا کمتر از ۱۰۰ باشد.",
    invalid_overhead: "درصد سربار برآوردی باید از ۰ تا کمتر از ۱۰۰۰ باشد.",
    invalid_overhead_mode: "روش محاسبهٔ سربار معتبر نیست.",
    manual_overhead_required: "برای روش دستی، درصد سربار را وارد کنید.",
    invalid_drift_threshold: "آستانهٔ تغییر بها باید بیشتر از ۰ و کمتر از ۱۰۰۰ باشد.",
    invalid_fixed_overhead: "سربار ثابت باید مبلغی صفر یا بیشتر باشد.",
    invalid_percent_overhead: "درصد سربار باید از ۰ تا ۱۰۰۰ باشد.",
    invalid_overhead_base: "مبنای سربار درصدی معتبر نیست.",
    invalid_profit_mode: "روش سود هدف معتبر نیست.",
    invalid_profit_percent:
      "سود هدف معتبر نیست؛ نشانه‌گذاری تا ۱۰٬۰۰۰ درصد و حاشیهٔ سود از ۰ تا کمتر از ۱۰۰ درصد پذیرفته می‌شود.",
    invalid_rounding: "روش گردکردن معتبر نیست.",
    invalid_round_step: "مبلغ گردکردن باید عددی صحیح و بزرگ‌تر از صفر باشد.",
    invalid_tax_mode: "مبنای مالیات معتبر نیست.",
    invalid_commission_percent: "درصد کارمزد باید بین ۰ و ۱۰۰ باشد.",
    invalid_category_rate: "نرخ یکی از دسته‌ها معتبر نیست.",
    invalid_accounts: "ساختار سرفصل حساب‌ها معتبر نیست.",
    accounts_in_use: "به‌دلیل وجود اسناد حسابداری، جایگزین‌کردن سرفصل‌ها ممکن نیست.",
    code_required: "کد حساب الزامی است.",
    invalid_code: "کد حساب باید فقط شامل عدد باشد (مثل ۶۱۰۰).",
    code_in_use: "این کد حساب قبلاً استفاده شده است.",
    parent_not_found: "حساب والد پیدا نشد.",
    parent_cycle: "حساب نمی‌تواند والد خودش یا زیرمجموعه‌اش باشد.",
    parent_too_deep: "حساب والد از سطح «تفصیلی» است و نمی‌تواند زیرمجموعه داشته باشد.",
    hierarchy_too_deep: "این جابه‌جایی باعث می‌شود ساختار حساب از سطح «تفصیلی» عمیق‌تر شود.",
    well_known_account: "این حساب برای عملکرد سیستم لازم است و قابل غیرفعال یا حذف نیست.",
    account_not_found: "حساب پیدا نشد.",
    account_has_postings: "این حساب سند خورده و قابل حذف نیست؛ می‌توانید آن را غیرفعال کنید.",
    account_has_draft_postings: "این حساب در یک پیش‌نویس استفاده شده و قابل حذف نیست.",
    account_has_children: "ابتدا زیرمجموعه‌های این حساب را جابه‌جا یا حذف کنید.",
    parent_has_active_children: "نمی‌توان حسابی را که زیرمجموعهٔ فعال دارد بایگانی کرد؛ ابتدا زیرمجموعه‌ها را بایگانی یا جابه‌جا کنید.",
    ancestor_archived: "نمی‌توان این حساب را فعال کرد؛ یکی از حساب‌های والد در زنجیره هنوز بایگانی است.",
    parent_type_mismatch: "نوع حساب زیرمجموعه باید با نوع شاخهٔ والد یکسان باشد.",
    parent_archived: "نمی‌توان حساب را زیر یک حساب بایگانی‌شده ایجاد یا جابه‌جا کرد.",
    missing_file: "فایل را انتخاب کنید.",
    file_too_large: "حجم فایل بیش از حد مجاز است.",
    unsupported_format: "فرمت فایل پشتیبانی نمی‌شود. CSV یا XLSX استفاده کنید.",
    parse_failed: "خواندن فایل ممکن نشد.",
    nothing_to_import: "آیتمی برای ورود پیدا نشد.",
    invalid_import: "فایل برای ورود آماده نیست.",
    invalid_printer: "اطلاعات چاپگر معتبر نیست؛ نام و اطلاعات اتصال (IP و پورت، نام چاپگر ویندوز یا مسیر USB) را بررسی کنید.",
    printer_save_failed: "ذخیرهٔ چاپگر در سرور انجام نشد. گزارش سرور را بررسی و دوباره تلاش کنید.",
    printer_list_failed: "خواندن چاپگرهای ذخیره‌شده از سرور انجام نشد.",
    // چاپ و فاکتور — the print template designer and the business logo.
    invalid_template: "قالب معتبر نیست؛ نام، کاغذ و بخش‌های قالب را بررسی کنید.",
    duplicate_template_name: "قالبی با این نام از قبل وجود دارد.",
    template_not_available: "این قالب برای نوع کسب‌وکار یا قابلیت‌های فعلی مجاز نیست.",
    business_type_unavailable: "نوع کسب‌وکار شعبه برای تعیین قالب‌های مجاز قابل‌تشخیص نیست؛ چاپ قالب متوقف شد.",
    template_not_found: "قالب پیدا نشد یا قبلاً حذف شده است.",
    invalid_logo: "فایل لوگو معتبر نیست؛ تصویر PNG، JPEG، WebP یا SVG با حجم مجاز انتخاب کنید.",
    invalid_label: "نام دستگاه باید بین ۱ تا ۸۰ کاراکتر باشد.",
    device_already_paired: "این مرورگر هم‌اکنون به‌عنوان یک دستگاه ثبت‌شده شناخته می‌شود.",
    device_not_found: "دستگاه پیدا نشد یا ثبت آن قبلاً لغو شده است.",
    employee_not_found: "کارمند پیدا نشد.",
    // کارت هدیه (gift cards) — Growth › Gift Cards
    gift_card_not_found: "کارت هدیه‌ای با این کد پیدا نشد.",
    gift_card_failed: "صدور کارت هدیه ناموفق بود.",
    redeem_failed: "مصرف کارت هدیه ناموفق بود.",
    session_required: "برای شروع شیفت باید دوباره وارد شوید.",
    shift_already_open: "شیفتی از قبل باز است.",
    no_active_shift: "شیفت بازی برای پایان دادن پیدا نشد.",
    // روز کاری (business day)
    invalid_start_time: "ساعت شروع روز کاری معتبر نیست؛ به شکل ۱۸:۰۰ وارد کنید.",
    location_not_found: "شعبه پیدا نشد.",
    business_day_not_configured: "برای این شعبه روز کاری تعریف نشده است.",
    business_day_already_closed: "روز کاری جاری قبلاً بسته شده است.",
    business_day_not_closed: "روز کاری جاری بسته نشده است.",
    category_exists: "دسته‌ای با این نام وجود دارد.",
    category_not_found: "دسته پیدا نشد.",
    item_not_found: "آیتم پیدا نشد.",
    group_not_found: "گروه افزودنی پیدا نشد.",
    modifier_not_found: "افزودنی پیدا نشد.",
    // Menu manager (issue #844) — canonical menu service codes.
    sku_exists: "کد کالا (SKU) تکراری است؛ کد دیگری وارد کنید.",
    group_name_exists: "گروه افزودنی دیگری با این نام وجود دارد.",
    modifier_exists: "افزودنی دیگری با این نام در این گروه وجود دارد.",
    reorder_mismatch:
      "ترتیب ارسال‌شده با فهرست فعلی همخوان ندارد؛ فهرست را تازه کنید و دوباره مرتب کنید.",
    invalid_media:
      "تصویر انتخاب‌شده معتبر نیست؛ تصویر را از کتابخانهٔ رسانهٔ همین کسب‌وکار انتخاب کنید.",
    no_suggestion:
      "برای این آیتم قیمت پیشنهادی محاسبه نشده است؛ ابتدا دستورعمل یا حاشیهٔ سود را کامل کنید.",
    table_exists: "میزی با این نام وجود دارد.",
    table_not_found: "میز پیدا نشد.",
    table_required: "برای سفارش حضوری انتخاب میز الزامی است.",
    table_occupied: "این میز سفارش باز دیگری دارد.",
    invalid_order_type: "نوع سفارش نامعتبر است.",
    no_items: "حداقل یک قلم لازم است.",
    // انتقال بین انبارها — transfer-service.ts / /api/inventory/transfers.
    invalid_transfer: "اطلاعات انتقال کامل نیست؛ انبار مبدأ و مقصد و حداقل یک ردیف لازم است.",
    transfer_location_not_found: "انبار مبدأ یا مقصد پیدا نشد.",
    transfer_inventory_item_not_found:
      "قلم انتخاب‌شده در انبار مبدأ یا مقصد پیدا نشد؛ فهرست اقلام را دوباره بارگذاری کنید.",
    transfer_not_found: "این انتقال پیدا نشد.",
    transfer_already_shipped: "این انتقال قبلاً ارسال شده است.",
    transfer_already_received: "این انتقال قبلاً دریافت شده است.",
    transfer_already_cancelled: "این انتقال قبلاً لغو شده است.",
    invalid_transfer_status: "وضعیت انتقال برای این عملیات معتبر نیست.",
    insufficient_transfer_stock: "موجودی انبار مبدأ برای این انتقال کافی نیست.",
    insufficient_transfer_layers: "لایه‌های بهای تمام‌شدهٔ کافی برای این مقدار وجود ندارد.",
    received_transfer_requires_reverse_transfer:
      "انتقال دریافت‌شده قابل لغو نیست؛ برای بازگرداندن، انتقال معکوس ثبت کنید.",
    // سیستم ادواری — periodic-closing-service.ts / consumeInventoryExact guard.
    periodic_system_unsupported:
      "این عملیات در سیستم ادواری در دسترس نیست؛ بهای تمام‌شده در «بستن دوره» محاسبه می‌شود.",
    not_periodic_system: "این کسب‌وکار سیستم ادواری ندارد؛ بستن دوره فقط برای سیستم ادواری است.",
    invalid_period_end: "تاریخ پایان دوره معتبر نیست.",
    period_end_not_after_previous: "تاریخ پایان دوره باید بعد از آخرین دورهٔ بسته‌شده باشد.",
    count_line_missing: "برای همهٔ اقلامی که موجودی اول دوره یا خرید داشته‌اند باید شمارش ثبت شود (حتی صفر).",
    invalid_item: "تعداد یکی از اقلام معتبر نیست.",
    invalid_modifier: "یکی از افزودنی‌های انتخابی معتبر نیست.",
    invalid_modifier_selection: "انتخاب افزودنی‌ها با محدودیت گروه هم‌خوانی ندارد.",
    invalid_discount: "مقدار تخفیف معتبر نیست.",
    order_not_found: "سفارش پیدا نشد.",
    order_not_open: "این سفارش دیگر باز نیست و قابل ویرایش نیست.",
    manager_approval_required:
      "این تغییر نیازمند تأیید مدیر است؛ از مدیر بخواهید آن را انجام دهد یا دسترسی «ویرایش سفارش پس از شروع آشپزخانه» را برای شما فعال کند.",
    // POS #1461 / ESH-250 — real order-change approval queue.
    approval_requested:
      "درخواست تأیید ثبت شد و در انتظار تأیید مدیر است. پس از تأیید مدیر، تغییر به‌طور خودکار روی سفارش اعمال می‌شود.",
    approval_request_not_found: "درخواست تأیید پیدا نشد یا به این شعبه تعلق ندارد.",
    approval_not_pending: "این درخواست قبلاً بررسی شده است و دوباره قابل تأیید یا رد نیست.",
    approval_manager_role_required: "فقط مالک، مدیر کل یا مدیر می‌تواند درخواست تغییر سفارش را تأیید یا رد کند.",
    self_approval_forbidden: "نمی‌توانید درخواست تأیید خودتان را تأیید یا رد کنید؛ آن را لغو کنید یا از مدیر دیگری بخواهید.",
    approval_cancel_forbidden: "فقط ثبت‌کنندهٔ درخواست یا مدیر می‌تواند این درخواست را لغو کند.",
    approval_stale: "سفارش از زمان ثبت درخواست تغییر کرده است؛ درخواست منقضی شد. تغییر را دوباره ثبت کنید.",
    approval_expired: "این درخواست منقضی شده است؛ تغییر را دوباره ثبت کنید.",
    approval_reason_too_long: "توضیح درخواست بیش از حد مجاز طولانی است.",
    approval_request_conflict: "ثبت درخواست تأیید با تعارض هم‌زمان روبه‌رو شد؛ دوباره تلاش کنید.",
    approval_requester_required: "برای ثبت درخواست تأیید باید با حساب کاربری وارد شده باشید.",
    invalid_approval_action: "نوع تغییر برای ثبت درخواست تأیید معتبر نیست.",
    invalid_approval_decision: "تصمیم درخواست تأیید معتبر نیست.",
    invalid_approval_status: "وضعیت درخواست تأیید معتبر نیست.",
    order_approvals_load_failed: "فهرست درخواست‌های تأیید بارگذاری نشد؛ دوباره تلاش کنید.",
    order_approval_decision_failed: "ثبت تصمیم درخواست تأیید انجام نشد؛ دوباره تلاش کنید.",
    approval_change_not_applicable: "این تغییر دیگر روی سفارش قابل اعمال نیست؛ درخواست منقضی شد.",
    order_not_completed: "فقط سفارش تسویه‌شده را می‌توان اصلاح یا حذف کرد.",
    order_has_returns: "برای این سفارش مرجوعی مشتری ثبت شده است؛ ابتدا مرجوعی را برگشت بزنید.",
    reason_required: "ثبت دلیل اصلاح الزامی است.",
    reason_too_long: "دلیل اصلاح بیش از حد طولانی است.",
    duplicate_item: "یک قلم دوبار در فهرست اصلاح آمده است.",
    consumption_layer_settled: "کسری موجودی این فروش با خرید یا شمارش بعدی تسویه شده و برگشت دقیق آن ممکن نیست.",
    consumption_reversal_inconsistent: "برگشت موجودی این فروش با ارزش ثبت‌شدهٔ آن هم‌خوانی ندارد.",
    item_already_voided: "این قلم قبلاً باطل شده است.",
    not_found: "پیدا نشد.",
    // Phase 3 — tables, sessions, reservations
    section_exists: "بخشی با این نام وجود دارد.",
    section_not_found: "بخش پیدا نشد.",
    section_has_tables: "این بخش هنوز میز فعال دارد؛ ابتدا میزها را به بخش دیگری منتقل کنید یا حذف بدون بخش را تأیید کنید.",
    section_not_assigned: "این میز در بخش اختصاص‌یافته به شما نیست.",
    waiter_not_found: "همکار انتخاب‌شده برای این شعبه معتبر نیست.",
    table_unavailable: "این میز در دسترس نیست (نظافت یا خارج از سرویس).",
    table_in_use: "این میز نشست یا سفارش فعال دارد؛ ابتدا آن را به میز دیگری منتقل کنید یا ببندید.",
    table_has_future_reservations: "برای این میز رزرو آینده ثبت شده است؛ ابتدا رزروها را منتقل یا آزاد کنید.",
    table_exists_archived: "میزی با این نام در بایگانی وجود دارد؛ می‌توانید همان میز بایگانی‌شده را بازیابی کنید.",
    invalid_target_table: "میز مقصد برای انتقال معتبر نیست.",
    invalid_geometry: "مختصات یا ابعاد واردشده برای میز معتبر نیست.",
    invalid_status: "وضعیت میز نامعتبر است.",
    invalid_transition: "این تغییر وضعیت میز مجاز نیست.",
    seat_via_session: "برای نشاندن مهمان از «باز کردن میز» استفاده کنید.",
    session_not_found: "نشست میز پیدا نشد.",
    session_already_closed: "این نشست قبلاً بسته شده است.",
    employee_session_not_found: "نشست پیدا نشد یا قبلاً پایان یافته است.",
    invalid_guests: "فهرست مهمان‌های میز معتبر نیست.",
    duplicate_table_ids: "یک میز نمی‌تواند بیش از یک‌بار در نشست انتخاب شود.",
    upcoming_reservation_conflict: "این میز به‌زودی رزرو ثبت‌شده دارد.",
    session_has_active_orders:
      "این میز سفارش باز دارد.",
    reservation_conflict: "این میز در این بازهٔ زمانی رزرو دیگری دارد.",
    table_already_reserved: "این میز در این بازهٔ زمانی رزرو دیگری دارد.",
    reservation_not_found: "رزرو پیدا نشد.",
    reservation_not_booked: "این رزرو دیگر در وضعیت رزرو نیست.",
    reservation_not_bookable: "این رزرو دیگر قابل نشاندن نیست (قبلاً نشانده یا لغو شده است).",
    reservation_already_seated: "مهمان این رزرو قبلاً سر میز نشسته است و امکان لغو یا عدم حضور ندارد.",
    no_table_assigned: "ابتدا یک میز برای این رزرو انتخاب کنید.",
    invalid_time: "زمان واردشده معتبر نیست.",
    time_in_past: "زمان رزرو نمی‌تواند در گذشته باشد.",
    invalid_party_size: "تعداد نفرات باید عدد صحیح بزرگ‌تر از صفر باشد.",
    no_tables: "حداقل یک میز لازم است.",
    // Phase 5 — offline queue, payments, hardware
    invalid_payment_method: "روش پرداخت نامعتبر است.",
    // Retail invoice history filters (مدیریت فاکتورها).
    invalid_invoice_status: "وضعیت فاکتور نامعتبر است.",
    invalid_date_range: "بازهٔ تاریخ نامعتبر است؛ تاریخ شروع باید قبل از تاریخ پایان باشد.",
    // Splitting a bill across payment ways (migration 0091).
    no_payment: "روش دریافت وجه انتخاب نشده است.",
    payment_total_mismatch: "مجموع مبالغ روش‌های پرداخت باید دقیقاً برابر مبلغ فاکتور باشد.",
    too_many_tenders: "تعداد روش‌های پرداخت یک فاکتور بیش از حد مجاز است.",
    too_many_open_tenders: "فقط یکی از روش‌های پرداخت می‌تواند بدون مبلغ (باقی‌مانده) باشد.",
    payment_reference_required: "برای این روش پرداخت، شمارهٔ پیگیری الزامی است.",
    // Paying part of a bill with campaign cashback (issue #901). Each one is a
    // refusal the server makes and the till has to say in Persian.
    invalid_cashback_amount: "مبلغ بازگشت وجه کمپین معتبر نیست یا از مبلغ فاکتور بیشتر است.",
    reward_balance_insufficient:
      "بازگشت وجه کمپین این مشتری برای این مبلغ کافی نیست. مبلغ کمتری وارد کنید یا بقیه را با روش‌های پرداخت دریافت کنید.",
    reward_tender_conflict:
      "این فاکتور قبلاً با مبلغ دیگری از بازگشت وجه کمپین پرداخت شده است. صفحه را تازه کنید و مبلغ را بررسی کنید.",
    tip_requires_payment_tender:
      "برای ثبت انعام، باید بخشی از فاکتور با نقدی یا کارت‌خوان دریافت شود.",
    payment_reference_too_long: "شمارهٔ پیگیری بیش از حد طولانی است.",
    invalid_settlement: "نحوهٔ تسویه نامعتبر است.",
    invalid_payment_method_order: "ترتیب روش‌های پرداخت معتبر نیست؛ فهرست را تازه‌سازی و دوباره تلاش کنید.",
    builtin_payment_method: "روش‌های پیش‌فرض حذف نمی‌شوند؛ می‌توانید آن‌ها را غیرفعال کنید.",
    builtin_settlement_locked: "نحوهٔ تسویهٔ روش‌های پیش‌فرض قابل تغییر نیست.",
    payment_method_in_use: "با این روش پرداخت قبلاً وجهی دریافت شده است؛ به‌جای حذف، آن را غیرفعال کنید.",
    payment_method_settlement_locked: "با این روش قبلاً وجهی دریافت شده و نحوهٔ تسویهٔ آن دیگر قابل تغییر نیست. روش فعلی را غیرفعال و روش تازه‌ای اضافه کنید.",
    last_active_payment_method: "حداقل یک روش پرداخت باید فعال بماند.",
    payment_method_not_found: "روش پرداخت پیدا نشد.",
    conflict: "این تغییر با یک عملیات دیگر تداخل دارد و باید دستی بررسی شود.",
    printer_not_found: "چاپگر پیدا نشد.",
    printer_inactive: "این چاپگر غیرفعال است.",
    reconnect_required: "این چاپگر باید دوباره متصل شود.",
    // Phase 7 — ledger
    ledger_account_missing: "یکی از حساب‌های مورد نیاز سیستم در سرفصل حساب‌ها یافت نشد. سرفصل حساب‌ها را بررسی کنید.",
    fiscal_period_locked: "دورهٔ مالی این تاریخ قفل شده و ثبت یا ویرایش سند در آن ممکن نیست.",
    fiscal_period_soft_closed: "دورهٔ مالی این تاریخ بستهٔ موقت است؛ برای ثبت در آن، مجوز «بستن دورهٔ مالی» لازم است.",
    fiscal_period_not_defined: "این تاریخ در هیچ دورهٔ مالیِ تعریف‌شده‌ای قرار نمی‌گیرد. در حسابداری، بخش «سال‌ها و دوره‌های مالی»، سال شمسیِ مربوط را تعریف کنید؛ تا آن زمان ثبت سند پذیرفته نمی‌شود.",
    // Phase 16 — سند دستی (manual journal: draft → review → post, and reversal).
    // These reach this shared map whenever a screen shows a manual-journal
    // failure through `errorMessage` rather than the accounting manager's own
    // copy — «رد کردن» a draft in the review queue is the live example, and
    // without them a real answer («این پیش‌نویس را کس دیگری تأیید یا رد کرده»)
    // arrived as the generic «خطای غیرمنتظره».
    memo_required: "شرح سند الزامی است.",
    memo_too_long: "شرح سند بیش از حد طولانی است؛ آن را کوتاه‌تر بنویسید.",
    no_lines: "حداقل یک سطر با مبلغ لازم است.",
    too_few_lines: "سند باید حداقل دو ردیف داشته باشد.",
    too_many_lines: "تعداد ردیف‌های سند بیش از حد مجاز است.",
    single_account_entry: "سند باید حداقل به دو حساب متفاوت بخورد.",
    invalid_line: "یکی از سطرها معتبر نیست (حساب، یا فقط بدهکار یا بستانکار).",
    invalid_entry_date: "تاریخ سند معتبر نیست.",
    not_balanced: "مجموع بدهکار و بستانکار برابر نیست.",
    unknown_account: "یکی از حساب‌های انتخاب‌شده معتبر نیست.",
    not_a_leaf_account: "به حساب گروه یا کل نمی‌توان سند زد؛ حساب معین یا تفصیلی را انتخاب کنید.",
    draft_not_found: "این پیش‌نویس پیدا نشد؛ ممکن است کس دیگری آن را تأیید یا رد کرده باشد.",
    entry_not_found: "سند پیدا نشد.",
    not_reversible: "فقط اسناد دستی قابل برگشت هستند.",
    cannot_reverse_a_reversal: "سند برگشتی را نمی‌توان دوباره برگشت زد.",
    already_reversed: "این سند قبلاً برگشت خورده است.",
    entry_has_no_lines: "این سند ردیف حسابداری ندارد و قابل برگشت نیست.",
    fiscal_period_overlap: "بازهٔ سال مالی با یک دورهٔ موجود هم‌پوشانی دارد؛ دوره‌ها را بررسی کنید.",
    periods_incomplete: "فهرست دوره‌های سال مالی کامل نیست و سال قابل بستن نیست.",
    negative_ingredient_requirement: "یکی از افزودنی‌ها مقدار مادهٔ اولیه را منفی می‌کند. دستور پخت آن افزودنی را اصلاح کنید.",
    inventory_costing_conflict: "بهای مواد اولیهٔ این سفارش قابل محاسبه نیست. قیمت خرید و موجودی موادی که این سفارش مصرف می‌کند را بررسی کنید.",
    // Phase 11 — delivery
    address_required: "برای سفارش ارسالی، آدرس الزامی است.",
    invalid_delivery_fee: "هزینهٔ ارسال معتبر نیست.",
    courier_not_found: "پیک انتخاب‌شده معتبر نیست.",
    courier_required: "برای این وضعیت باید ابتدا پیک تخصیص یابد.",
    name_required: "نام الزامی است.",
    name_too_long: "نام بیش از حد طولانی است.",
    phone_too_long: "شمارهٔ تلفن بیش از حد طولانی است.",
    address_too_long: "آدرس بیش از حد طولانی است.",
    notes_too_long: "یادداشت بیش از حد طولانی است.",
    field_too_long: "یکی از فیلدها بیش از حد طولانی است.",
    item_name_too_long: "نام آیتم بیش از حد طولانی است.",
    invalid_guest_count: "تعداد مهمان معتبر نیست.",
    delivery_not_found: "سفارش ارسالی پیدا نشد.",
    delivery_already_closed: "این ارسال بسته شده و قابل تغییر نیست.",
    invalid_delivery_transition: "این تغییر وضعیت ارسال مجاز نیست.",
    invalid_delivery_status: "وضعیت ارسال نامعتبر است.",
    // Phase 13 — teams & permissions
    invalid_role: "نقش انتخاب‌شده معتبر نیست.",
    invalid_email: "ایمیل معتبر نیست.",
    invalid_pin: "رمز عددی باید ۴ تا ۱۲ رقم باشد.",
    // Phase 42 — the member's login phone
    invalid_phone: "شمارهٔ موبایل معتبر نیست. نمونه: ۰۹۱۲۱۲۳۴۵۶۷",
    phone_taken: "این شمارهٔ موبایل قبلاً برای عضو دیگری ثبت شده است.",
    email_taken: "این ایمیل قبلاً در این کسب‌وکار ثبت شده است.",
    email_required: "برای این نقش ایمیل الزامی است.",
    pin_required: "برای این نقش رمز عددی الزامی است.",
    weak_password: "رمز عبور باید حداقل ۸ نویسه باشد.",
    // Issue #1005 — recovery/verification refusals and owner email edits.
    authentication_required:
      "برای این ایمیل حساب کاربری از قبل وجود دارد؛ رمز عبور فعلی آن را وارد کنید.",
    invalid_credentials: "ایمیل یا رمز عبور نادرست است.",
    identity_inactive:
      "حساب کاربری این ایمیل غیرفعال شده است؛ با پشتیبانی تماس بگیرید.",
    not_offboarded:
      "این عضو در وضعیت «قطع همکاری» نیست؛ لینک بازگشت به کار قابل استفاده نیست.",
    email_managed_by_member:
      "ایمیل ورود این عضو به حساب کاربری خودش متصل است و فقط خود عضو می‌تواند آن را تغییر دهد.",
    custom_role_not_found:
      "نقش سفارشی انتخاب‌شده در این کسب‌وکار فعال نیست.",
    // Phase 24 — the Owner's second factor is texted to this number as the
    // business is created, so provisioning cannot proceed without a valid one.
    invalid_owner_phone: "شمارهٔ موبایل مالک معتبر نیست. نمونه: ۰۹۱۲۱۲۳۴۵۶۷",
    already_a_member: "این شخص هم‌اکنون عضو این کسب‌وکار است.",
    role_not_invitable: "این نقش با رمز عددی ساخته می‌شود و قابل دعوت نیست.",
    owner_only: "فقط مالک کسب‌وکار می‌تواند مالک دیگری اضافه کند یا حساب یک مالک را تغییر دهد.",
    login_managed_by_cloud: "این دستگاه به نسخهٔ ابری متصل است؛ رمز عبور و ورود دومرحله‌ای را در نسخهٔ ابری تغییر دهید تا روی همهٔ دستگاه‌ها یکسان بماند.",
    last_owner: "این تنها مالک فعال کسب‌وکار است؛ ابتدا مالک دیگری اضافه کنید.",
    invalid_invitation: "این لینک دعوت معتبر نیست.",
    invitation_accepted: "این دعوت قبلاً پذیرفته شده است.",
    invitation_revoked: "این دعوت لغو شده است.",
    invitation_expired: "این دعوت منقضی شده است.",
    invalid_current_password: "رمز عبور فعلی درست نیست.",
    // Issue #755 §14 — owner activation. The link is the credential, so every
    // refusal has to say which way it failed.
    invalid_activation: "این لینک فعال‌سازی معتبر نیست.",
    activation_accepted: "این لینک فعال‌سازی قبلاً استفاده شده است.",
    activation_revoked: "این لینک فعال‌سازی لغو شده است.",
    activation_expired: "این لینک فعال‌سازی منقضی شده است. از پشتیبانی بخواهید لینک تازه‌ای صادر کند.",
    // The link travels through the operator, so the texted code is what proves
    // control of the owner's own mobile — each refusal has to say which half
    // failed, or the owner cannot tell "ask for a new code" from "ask for a new
    // link".
    activation_code_required: "کد پیامک‌شده را وارد کنید. برای دریافت کد، دکمهٔ «ارسال کد» را بزنید.",
    activation_code_invalid: "کد پیامک‌شده درست نیست. دوباره بررسی کنید یا کد تازه بگیرید.",
    activation_code_expired: "کد پیامک‌شده منقضی شده است؛ کد تازه بگیرید.",
    activation_code_attempts_exceeded:
      "تلاش‌های ناموفق زیاد بود و این کد دیگر پذیرفته نمی‌شود؛ کد تازه بگیرید.",
    activation_phone_missing: "برای این فعال‌سازی شماره‌ای ثبت نشده است؛ با پشتیبانی تماس بگیرید.",
    sms_not_configured: "سامانهٔ پیامک این نصب تنظیم نشده است، پس کد فعال‌سازی فرستاده نمی‌شود.",
    email_already_registered:
      "این ایمیل از قبل حساب کاربری پلتفرم دارد. با تأیید، این کسب‌وکار به همان حساب اضافه می‌شود و رمز عبور فعلی او تغییر نمی‌کند.",
    no_login: "این عضو حساب ورود با ایمیل ندارد.",
    nothing_to_change: "تغییری برای ذخیره وجود ندارد.",
    business_suspended: "دسترسی این کسب‌وکار موقتاً معلق شده است.",
    // Phase 14 — branches
    last_active_branch: "این تنها شعبهٔ فعال کسب‌وکار است و قابل غیرفعال‌سازی نیست.",
    branch_has_open_orders: "این شعبه سفارش باز دارد و قابل غیرفعال‌سازی نیست. ابتدا سفارش‌های باز را تسویه یا باطل کنید.",
    branch_has_open_sessions: "این شعبه نشست میز باز دارد و قابل غیرفعال‌سازی نیست. ابتدا میزهای باز را ببندید.",
    source_branch_not_found: "شعبهٔ مبدأ برای کپی منو پیدا نشد.",
    missing_location: "شعبه‌ای انتخاب نشده است.",
    branch_name_taken: "شعبهٔ دیگری با این نام وجود دارد. نام متفاوتی انتخاب کنید.",
    branch_already_active: "این شعبه از قبل فعال است.",
    branch_already_inactive: "این شعبه از قبل غیرفعال است.",
    invalid_timezone: "منطقهٔ زمانی معتبر نیست.",
    invalid_color: "رنگ انتخاب‌شده معتبر نیست.",
    // Phase 22 Wave 4 (tip capture) — issue #160 §4
    invalid_tip_amount: "مبلغ انعام معتبر نیست.",
    // Phase 16 — AR subledger
    customer_required: "برای پرداخت نسیه انتخاب مشتری الزامی است.",
    customer_not_found: "مشتری انتخاب‌شده معتبر نیست.",
    customer_role_required:
      "طرف انتخاب‌شده نقش «مشتری» ندارد و نمی‌تواند به فروش متصل شود. ابتدا نقش مشتری را برای او فعال کنید.",
    invalid_amount: "مبلغ معتبر نیست.",
    // Issue #913 item 7 — the «مبلغ دریافتی» box held text that is not a
    // usable amount; the whole bill is NOT silently taken instead.
    invalid_received_amount:
      "مبلغ دریافتی معتبر نیست. عدد را کامل و بدون حروف وارد کنید (مثلاً ۵۰٬۰۰۰)؛ صفر یا عدد منفی پذیرفته نمی‌شود.",
    // Issue #913 item 1 — the same request key arrived with a different
    // payload: two different purchases must not be collapsed into one.
    request_conflict:
      "این درخواست قبلاً با اطلاعات دیگری ثبت شده است. پیش از پرداخت دوباره، سفارش/فاکتور ثبت‌شده را بررسی کنید.",
    invalid_client_request_id:
      "کلید درخواست نامعتبر است؛ صفحه را تازه کنید و دوباره تلاش کنید.",
    invalid_method: "روش دریافت معتبر نیست.",
    // Not a usable YYYY-MM-DD calendar date — what the ledger's aging and
    // voucher routes answer a malformed date parameter with.
    invalid_date: "تاریخ واردشده معتبر نیست.",
    // A wrong-typed memo off the wire (a number, an object) — rejected as a
    // 400, never trimmed into a TypeError 500.
    invalid_memo: "شرح واردشده معتبر نیست.",
    // پروفایل کسب‌وکار و پروژه‌های AEC (issue #799، موج ۲)
    industry_mismatch: "این بخش فقط برای کسب‌وکارهای عمران، معماری و پیمانکاری است.",
    invalid_operating_profile: "پروفایل کسب‌وکار انتخابی معتبر نیست.",
    invalid_coordinate: "مختصات جغرافیایی معتبر نیست.",
    invalid_area: "متراژ باید عددی نامنفی باشد.",
    invalid_floor_count: "تعداد طبقات باید عددی بین ۰ و ۵۰۰ باشد.",
    invalid_progress: "درصد پیشرفت باید عددی بین ۰ و ۱۰۰ باشد.",
    invalid_reference: "یکی از موارد انتخاب‌شده معتبر نیست.",
    role_not_allowed:
      "این نقش با پروفایل کسب‌وکار شما سازگار نیست؛ برای فعال‌کردن آن، قابلیت مربوط را در تنظیمات روشن کنید.",
    participant_exists: "این طرف با همین نقش از قبل برای این پروژه ثبت شده است.",
    participant_not_found: "طرف پروژه پیدا نشد یا قبلاً حذف شده است.",
    project_not_found: "پروژه پیدا نشد.",
    end_before_start: "تاریخ پایان نمی‌تواند پیش از تاریخ شروع باشد.",
    // AEC registers — registration, document control, RFIs, submittals and the
    // site (issue #799, waves 4–7). The API answers these codes and the AEC
    // panels render them through `workspaceError`, so a code with no sentence
    // here reached the user as `submittal_revision_not_editable`. The Wave 7
    // entries are the bottom block.
    capability_disabled:
      "این قابلیت برای کسب‌وکار شما روشن نیست؛ از «تنظیمات ← کسب‌وکار» می‌توانید آن را روشن کنید.",
    estimate_not_found: "برآورد پیدا نشد.",
    estimate_version_not_found: "نسخهٔ برآورد پیدا نشد.",
    version_not_editable: "این نسخه دیگر قابل ویرایش نیست.",
    invalid_estimate_transition: "این تغییر وضعیت برای نسخهٔ برآورد مجاز نیست.",
    estimate_has_approved_version: "این برآورد نسخهٔ تأییدشده دارد و قابل حذف نیست.",
    estimate_empty: "برآورد خالی است؛ ابتدا ردیف‌های متره را ثبت کنید.",
    boq_total_out_of_range: "مبلغ برآورد از سقف مجاز بیشتر است.",
    drawing_not_found: "نقشه یا سند پیدا نشد.",
    revision_not_found: "بازنگری پیدا نشد.",
    transmittal_not_found: "برگهٔ ارسال پیدا نشد.",
    document_number_taken: "این شمارهٔ سند قبلاً ثبت شده است.",
    voucher_number_taken: "شمارهٔ سند انبار تکراری است؛ یک لحظه بعد دوباره ثبت کنید.",
    revision_code_taken: "این کد بازنگری قبلاً ثبت شده است.",
    transmittal_number_taken: "این شمارهٔ برگهٔ ارسال قبلاً ثبت شده است.",
    revision_not_editable: "این بازنگری دیگر قابل تغییر نیست.",
    transmittal_not_editable: "این برگهٔ ارسال دیگر قابل تغییر نیست.",
    drawing_has_issued_revisions: "این سند بازنگری صادرشده دارد و قابل حذف نیست.",
    transmittal_empty: "برگهٔ ارسال بدون ردیف قابل صدور نیست.",
    transmittal_has_no_recipients: "برگهٔ ارسال بدون گیرنده قابل صدور نیست.",
    transmittal_not_issued: "این برگهٔ ارسال هنوز صادر نشده است.",
    recipient_already_acknowledged: "این دریافت قبلاً ثبت شده است.",
    rfi_not_found: "استعلام پیدا نشد.",
    submittal_not_found: "سابمیتال پیدا نشد.",
    submittal_revision_not_found: "بازنگری سابمیتال پیدا نشد.",
    media_not_found: "فایل انتخاب‌شده در کتابخانهٔ رسانه پیدا نشد.",
    rfi_number_taken: "این شمارهٔ استعلام قبلاً ثبت شده است.",
    submittal_number_taken: "این شمارهٔ سابمیتال قبلاً ثبت شده است.",
    rfi_not_editable: "این استعلام در این وضعیت قابل ویرایش نیست.",
    submittal_not_editable: "این سابمیتال در این وضعیت قابل ویرایش نیست.",
    submittal_revision_not_editable: "این بازنگری دیگر قابل تغییر نیست.",
    submittal_has_submitted_revisions: "این سابمیتال بازنگری ارسال‌شده دارد و قابل حذف نیست.",
    submittal_first_revision_required: "سابمیتال باید دست‌کم یک بازنگری داشته باشد.",
    invalid_rfi_transition: "این تغییر وضعیت برای استعلام مجاز نیست.",
    invalid_submittal_transition: "این تغییر وضعیت برای سابمیتال مجاز نیست.",
    // Issue #799 Wave 7 — the daily log and §14's register.
    site_log_not_found: "گزارش روزانه پیدا نشد.",
    site_issue_not_found: "مورد کارگاه پیدا نشد.",
    checklist_not_found: "چک‌لیست پیدا نشد.",
    site_log_exists: "برای این تاریخ قبلاً گزارش روزانه ثبت شده است؛ همان را ویرایش کنید.",
    site_issue_number_taken: "این شمارهٔ مورد قبلاً در پروژه ثبت شده است.",
    checklist_name_taken: "چک‌لیستی با همین نام قبلاً ثبت شده است.",
    site_log_not_editable: "این گزارش در این وضعیت قابل ویرایش نیست.",
    site_issue_not_editable: "این مورد در این وضعیت قابل تغییر نیست.",
    invalid_site_log_transition: "این تغییر وضعیت برای گزارش روزانه مجاز نیست.",
    invalid_site_issue_transition: "این تغییر وضعیت برای مورد کارگاه مجاز نیست.",
    site_log_work_required: "شرح کارهای انجام‌شده را بنویسید؛ گزارش خالی ثبت نمی‌شود.",
    site_issue_title_required: "عنوان مورد الزامی است.",
    site_issue_resolution_required: "شرح اقدام انجام‌شده را بنویسید.",
    site_issue_result_required: "برای بستن بازرسی، نتیجهٔ آن (قبول/قبول با تذکر/رد) را ثبت کنید.",
    site_issue_verifier_is_assignee:
      "تأیید نهایی را نمی‌تواند کسی ثبت کند که خودش مسئول رفع نقص بوده است؛ فرد دیگری آن را تأیید کند.",
    checklist_not_for_kind: "چک‌لیست فقط برای بازرسی و تحویل به‌کار می‌رود.",
    invalid_site_log_line: "یکی از ردیف‌های گزارش روزانه کامل یا معتبر نیست.",
    invalid_site_issue_kind: "نوع مورد کارگاه نامعتبر است.",
    invalid_site_check: "یکی از ردیف‌های چک‌لیست معتبر نیست.",
    invalid_site_issue_result: "نتیجهٔ بازرسی نامعتبر است.",
    invalid_category: "دستهٔ انتخاب‌شده معتبر نیست.",
    invalid_severity: "شدت انتخاب‌شده معتبر نیست.",
    invalid_checklist_kind: "نوع چک‌لیست نامعتبر است.",
    // Wave 5's drawing register raises this too; it had no sentence because only
    // the picker could reach it, and the picker is built from the catalogue.
    invalid_discipline: "رشتهٔ انتخاب‌شده معتبر نیست.",
    checklist_name_required: "نام چک‌لیست الزامی است.",
    checklist_item_required: "عنوان هر ردیف چک‌لیست الزامی است.",
    // Issue #799 Wave 8 — the commercial controls: change orders, payment
    // certificates and the contract's commercial block. Every sentence is a
    // refusal an accountant has to act on, so each says what to do next rather
    // than only what went wrong.
    variation_not_found: "تغییر پیدا نشد.",
    certificate_not_found: "صورت‌وضعیت پیدا نشد.",
    contract_not_found: "قرارداد پیدا نشد.",
    contract_project_mismatch: "قرارداد انتخاب‌شده به این پروژه تعلق ندارد.",
    rfi_project_mismatch: "استعلام انتخاب‌شده به این پروژه تعلق ندارد.",
    boq_item_not_found: "ردیف متره انتخاب‌شده پیدا نشد.",
    boq_item_project_mismatch: "ردیف متره انتخاب‌شده به این پروژه تعلق ندارد.",
    invalid_variation_source: "منشأ تغییر نامعتبر است.",
    invalid_certificate_kind: "نوع صورت‌وضعیت نامعتبر است.",
    variation_description_required: "شرح تغییر الزامی است.",
    variation_not_editable:
      "این تغییر در این وضعیت قابل ویرایش نیست؛ برای اصلاح، ابتدا آن را بازگشایی کنید.",
    certificate_not_editable:
      "این صورت‌وضعیت در این وضعیت قابل ویرایش نیست؛ برای اصلاح، ابتدا آن را به پیش‌نویس برگردانید.",
    invalid_variation_transition: "این تغییر وضعیت برای تغییر مجاز نیست.",
    invalid_certificate_transition: "این تغییر وضعیت برای صورت‌وضعیت مجاز نیست.",
    variation_estimate_required:
      "برای قیمت‌گذاری تغییر، ابتدا برآورد داخلی آن را ثبت کنید.",
    variation_submitted_amount_required: "برای ارسال تغییر، مبلغ پیشنهادی را ثبت کنید.",
    variation_approved_amount_required: "برای تأیید تغییر، مبلغ توافق‌شده را ثبت کنید.",
    certificate_period_required: "دورهٔ اندازه‌گیری (شروع و پایان) الزامی است.",
    invalid_certificate_period: "تاریخ پایان دوره نباید پیش از شروع آن باشد.",
    certificate_line_label_required: "برای هر ردیف اندازه‌گیری، شرح الزامی است.",
    certificate_deductions_exceed_gross:
      "جمع کسورات از مبلغ کار انجام‌شده بیشتر است؛ ارقام را بازبینی کنید.",
    certificate_lines_mismatch:
      "جمع ردیف‌های اندازه‌گیری با مبلغ ناخالص صورت‌وضعیت برابر نیست؛ یکی را اصلاح کنید.",
    approved_amount_exceeds_net: "مبلغ تأییدشده نمی‌تواند از مبلغ خالص صورت‌وضعیت بیشتر باشد.",
    advance_over_recovery:
      "بازیافت پیش‌پرداخت از ماندهٔ پیش‌پرداخت قرارداد بیشتر است؛ پیش‌پرداخت پرداخت‌شده را بررسی کنید.",
    supplier_required: "انتخاب تأمین‌کننده الزامی است.",
    supplier_not_found: "تأمین‌کننده انتخاب‌شده معتبر نیست.",
    supplier_location_mismatch: "تأمین‌کننده به شعبهٔ دیگری تعلق دارد؛ شعبهٔ درست را انتخاب کنید.",
    supplier_record_missing: "برای این شخص در شعبهٔ انتخاب‌شده، پروندهٔ تأمین‌کننده وجود ندارد.",
    installment_location_required: "این برنامهٔ پرداختنی به شعبه مشخصی وابسته نیست و چند پروندهٔ تأمین‌کننده دارد؛ ابتدا شعبهٔ آن را تعیین کنید.",
    idempotency_key_required: "شناسهٔ یکتای درخواست پرداخت معتبر نیست؛ فرم را تازه‌سازی و دوباره تلاش کنید.",
    idempotency_conflict: "شناسهٔ درخواست قبلاً با جزئیات دیگری استفاده شده است؛ برای این پرداخت درخواست تازه‌ای بسازید.",
    payment_not_found: "پرداخت موردنظر پیدا نشد.",
    payment_not_reversible: "این پرداخت سند قابل برگشت ندارد یا از این مسیر قابل برگشت نیست.",
    // Phase 22 — fixed assets & depreciation
    salvage_value_invalid: "ارزش اسقاط باید کمتر از بهای تمام‌شده باشد.",
    // Issue #833 — fixed-asset lifecycle
    location_required: "انتخاب شعبه الزامی است.",
    // Phase 16 — bank & cash reconciliation
    invalid_account: "حساب انتخاب‌شده معتبر نیست.",
    statement_date_required: "تاریخ صورتحساب الزامی است.",
    invalid_statement_date: "تاریخ صورتحساب معتبر نیست؛ تاریخ را از تقویم انتخاب کنید.",
    statement_date_already_reconciled:
      "برای این حساب، تطبیقی با تاریخ مساوی یا جدیدتر قبلاً قفل شده است؛ تاریخ صورتحساب باید بعد از آخرین تطبیق قفل‌شده باشد.",
    reconciliation_in_progress:
      "یک تطبیق ناتمام برای این حساب وجود دارد؛ ابتدا آن را تکمیل یا حذف کنید.",
    reconciliation_not_found: "تطبیق پیدا نشد.",
    reconciliation_completed: "این تطبیق قبلاً قفل شده و قابل تغییر نیست.",
    negative_statement_balance:
      "مانده صورتحساب صندوق یا کارت‌خوان نمی‌تواند منفی باشد؛ مانده پایانی را وارد کنید، نه گردش دوره.",
    journal_line_not_found: "سند انتخاب‌شده معتبر نیست.",
    journal_line_required: "هیچ سندی انتخاب نشده است.",
    journal_line_already_reconciled: "این سند در یک تطبیق قفل‌شدهٔ دیگر ثبت شده و دوباره قابل تطبیق نیست.",
    balance_mismatch: "مانده محاسبه‌شده با مانده صورتحساب برابر نیست.",
    // A future statement would lock the account against every real statement
    // after it, so the server refuses it rather than warning about it.
    statement_date_in_future:
      "تاریخ صورتحساب نمی‌تواند در آینده باشد؛ تاریخ پایان صورتحسابی را وارد کنید که دریافت کرده‌اید.",
    // Phase 17 — plan limits / feature gating
    feature_disabled: "این امکان برای کسب‌وکار شما فعال نیست.",
    branch_limit_exceeded: "به سقف تعداد شعبه در پلن فعلی رسیده‌اید. برای افزودن شعبهٔ بیشتر، پلن را ارتقا دهید.",
    member_limit_exceeded: "به سقف تعداد اعضای پلن فعلی رسیده‌اید. برای افزودن عضو بیشتر، پلن را ارتقا دهید.",
    monthly_order_limit_exceeded:
      "به سقف تعداد سفارش‌های این ماه در پلن فعلی رسیده‌اید. برای ثبت سفارش بیشتر، پلن را ارتقا دهید.",
    // Phase 23 Wave 1 — server sync config & typable tokens (issue #174).
    // invalid_url / unknown_location predate this wave but had no Persian
    // string, so they fell through to the raw English code.
    invalid_url: "آدرس سرور معتبر نیست؛ باید با http:// یا https:// شروع شود.",
    unknown_location: "شعبهٔ فرستاده‌شده در این سرور شناخته نشد.",
    bad_prefix: "این توکن همگام‌سازی نیست؛ توکن معتبر با POS1 شروع می‌شود.",
    bad_length: "طول توکن درست نیست؛ احتمالاً کامل کپی نشده است.",
    bad_charset: "توکن شامل نویسه‌های نامعتبر است. حروف O و I و رقم‌های ۰ و ۱ در توکن به کار نمی‌روند.",
    bad_checksum: "توکن معتبر نیست؛ یک نویسه اشتباه تایپ یا جابه‌جا شده است.",
    // Phase 23 Wave 2 — deployment role
    central_server: "این سرور، سرور مرکزی است و تنظیمات اتصال برای آن معنا ندارد.",
    // Phase 28/40 — technical Connections and WP Manager integration actions.
    // Their vocabularies of failure are named here rather than falling through
    // to «خطای غیرمنتظره».
    not_central_server: "این نصب محلی است و کد اتصال صادر نمی‌کند؛ کد را از حساب ابری بگیرید.",
    code_not_found: "این کد پیدا نشد یا دیگر معتبر نیست.",
    api_key_not_found: "این کلید پیدا نشد یا قبلاً باطل شده است.",
    invalid_scopes: "حداقل یک دسترسی را برای کلید انتخاب کنید.",
    invalid_expiry: "مدت اعتبار کلید معتبر نیست.",
    invalid_base_url: "آدرس فروشگاه معتبر نیست.",
    missing_credentials: "کلیدهای REST ووکامرس را وارد کنید.",
    invalid_currency_unit: "واحد قیمت فروشگاه معتبر نیست.",
    invalid_order_status: "وضعیت انتخاب‌شده برای سفارش ووکامرس معتبر نیست.",
    invalid_refund_amount: "مبلغ برگشت وجه باید عددی مثبت در واحد فروشگاه باشد.",
    connection_paused: "این اتصال در حالت توقف است؛ سلامت اتصال بررسی می‌شود اما جابه‌جایی داده انجام نمی‌شود.",
    invalid_media_url: "نشانی فایل معتبر نیست؛ یک نشانی کامل http یا https بدون نام کاربری و رمز وارد کنید.",
    media_title_too_long: "عنوان رسانه بلندتر از حد مجاز است.",
    media_rest_unsupported:
      "در اتصال REST افزودن رسانه از راه دور ممکن نیست؛ این قابلیت فقط با افزونهٔ وردپرس بیزامیز در دسترس است.",
    plugin_media_unsupported: "نسخهٔ نصب‌شدهٔ افزونهٔ وردپرس از افزودن رسانه پشتیبانی نمی‌کند؛ ابتدا افزونه را به‌روزرسانی کنید.",
    plugin_content_unsupported:
      "نسخهٔ نصب‌شدهٔ افزونهٔ وردپرس از ویرایش نوشته و برگه پشتیبانی نمی‌کند؛ ابتدا افزونه را به‌روزرسانی کنید.",
    plugin_content_export_unsupported:
      "نسخهٔ نصب‌شدهٔ افزونهٔ وردپرس از همگام‌سازی محتوا پشتیبانی نمی‌کند؛ برای فعال‌شدن این قابلیت افزونه را به‌روزرسانی کنید.",
    content_edit_in_flight_retry:
      "این نوشته در حال پردازش افزونه است؛ چند لحظه صبر کنید و دوباره ذخیره کنید تا تغییر شما جایگزین نشود.",
    content_version_changed:
      "نسخهٔ وردپرس پس از بازشدن ویرایشگر تغییر کرده است؛ نسخهٔ تازه را بارگیری و تغییرات را بازبینی کنید.",
    missing_or_invalid_create_request_id: "شناسهٔ یکتای درخواست ایجاد نامعتبر است؛ ویرایشگر را دوباره باز کنید.",
    content_export_requires_plugin_connection: "همگام‌سازی صف فقط برای اتصال افزونهٔ وردپرس پشتیبانی می‌شود.",
    sync_products_disabled: "همگام‌سازی محصولات برای این فروشگاه از تنظیمات اتصال غیرفعال است.",
    sync_orders_disabled: "همگام‌سازی سفارش‌ها برای این فروشگاه از تنظیمات اتصال غیرفعال است.",
    sync_customers_disabled: "همگام‌سازی مشتریان برای این فروشگاه از تنظیمات اتصال غیرفعال است.",
    invalid_web_service_url: "آدرس وب‌سرویس هلو معتبر نیست.",
    missing_web_service_credentials: "برای نوشتن از وب‌سرویس، آدرس و نام کاربری و رمز وب‌سرویس هلو را وارد کنید.",
    no_web_service_credentials: "اطلاعات وب‌سرویس هلو برای این اتصال ثبت نشده است.",
    no_sql_credentials: "اطلاعات SQL Server هلو برای این اتصال ثبت نشده است.",
    confirmation_mismatch: "عبارت تأیید دقیقاً مطابق متن خواسته‌شده نیست.",
    unknown_profile: "ابتدا اتصال هلو را تست کنید تا پروفایل ساختار دیتابیس شناسایی شود.",
    holoo_direct_sql_profile_not_pinned: "پروفایل فعلی با پروفایل پین‌شده برای SQL مستقیم هم‌خوان نیست؛ دوباره تست و مسلح‌سازی کنید.",
    direct_sql_not_supported: "هیچ‌یک از پروفایل‌های فعلی هلو نوشتن مستقیم SQL را مجاز نمی‌کند؛ وب‌سرویس را انتخاب کنید.",
    holoo_owned: "این ردیف از هلو آمده و در حالت همراه مالکیت آن با هلو است.",
    opening_inventory_exists: "موجودی افتتاحیه قبلاً ثبت شده است.",
    missing_manifest: "فایل/مانیفست مهاجرت ارسال نشده است.",
    not_plugin_mode: "این اتصال از نوع «افزونهٔ وردپرس» نیست، پس توکن افزونه ندارد.",
    plugin_never_connected: "افزونهٔ وردپرس هنوز به این سامانه وصل نشده است.",
    missing_connection: "فروشگاه انتخاب نشده است.",
    invalid_json: "درخواست ناقص یا نامعتبر است؛ صفحه را تازه‌سازی و دوباره تلاش کنید.",
    invalid_content_type: "نوع محتوای وردپرس معتبر نیست.",
    invalid_id: "شناسهٔ محتوای وردپرس معتبر نیست.",
    invalid_field: "مقدار یکی از فیلدهای محتوا معتبر نیست.",
    empty_patch: "تغییری برای ذخیره ارسال نشده است.",
    post_not_found: "نوشته یا برگه در نسخهٔ همگام‌شده پیدا نشد.",
    title_too_long: "عنوان بیش از ۵۰۰ نویسه است.",
    slug_too_long: "نامک بیش از ۲۰۰ نویسه است.",
    excerpt_too_long: "خلاصه بیش از حد طولانی است.",
    content_too_long: "متن محتوا بیش از حد طولانی است.",
    wordpress_content_page_limit: "تعداد محتوای سایت از سقف یک همگام‌سازی بیشتر است؛ با پشتیبانی تماس بگیرید.",
    invalid_wordpress_response: "پاسخ وردپرس پس از ذخیره کامل نبود؛ پیش از تلاش دوباره، نتیجه را در خود سایت بررسی کنید.",
    // Errors the connection routes and the auth/isolation middleware can
    // return but that had no Persian string, so they fell through to the
    // generic «خطای غیرمنتظره» instead of naming what actually failed.
    invalid_name: "نام فروشگاه باید بین ۱ تا ۱۲۰ نویسه باشد.",
    wrong_origin: "این آدرس با نشست فعلی شما همخوانی ندارد؛ دوباره از آدرس خود کسب‌وکار وارد شوید.",
    rate_limited: "تعداد درخواست‌ها بیش از حد مجاز است؛ چند لحظه بعد دوباره تلاش کنید.",
    module_unavailable: "این بخش برای نوع کسب‌وکار شما فعال نیست.",
    impersonation_read_only: "در حالت مشاهدهٔ فقط‌خواندنی امکان تغییر وجود ندارد.",
    support_policy_owner_only: "سیاست دسترسی پشتیبانی را فقط خود کسب‌وکار می‌تواند تغییر دهد.",
    support_session_mismatch: "این برگه به نشست پشتیبانی قدیمی‌تری تعلق دارد؛ صفحه را تازه کنید.",
    // Phase 36 — the CRM app. Each code names the thing the person has to fix,
    // not the constraint that fired: «نام بخش را بنویسید» is actionable,
    // «segment_name_required» is not.
    segment_not_found: "بخش پیدا نشد.",
    segment_name_required: "برای بخش یک نام بنویسید.",
    segment_definition_invalid: "قاعده‌های این بخش کامل نیستند؛ فیلد و شرط هر ردیف را بررسی کنید.",
    segment_purpose_invalid: "هدف برآورد بخش نامعتبر است؛ مشاهده، پیامک یا ایمیل را انتخاب کنید.",
    campaign_channel_invalid: "کانال ارسال نامعتبر است؛ پیامک یا ایمیل را انتخاب کنید.",
    segment_or_definition_required: "برای محاسبهٔ مخاطبان، یک بخش مشتریان یا مجموعه قاعده انتخاب کنید.",
    note_body_required: "متن یادداشت را بنویسید.",
    note_body_too_long: "متن یادداشت خیلی طولانی است؛ آن را کوتاه‌تر کنید.",
    tag_required: "برچسب را بنویسید.",
    tag_action_invalid: "عملیات برچسب باید افزودن یا برداشتن باشد.",
    note_not_found: "یادداشت پیدا نشد.",
    consent_channel_invalid: "کانال ارتباط باید پیامک یا ایمیل باشد.",
    consent_state_required: "وضعیت رضایت (دادن یا پس‌گرفتن) مشخص نشده است.",
    consent_source_invalid: "منبع ثبت رضایت معتبر نیست.",
    merge_same_customer: "یک مشتری را نمی‌توان با خودش ادغام کرد.",
    deal_not_found: "معامله پیدا نشد.",
    deal_title_required: "برای معامله یک عنوان بنویسید.",
    deal_stage_invalid: "مرحلهٔ معامله معتبر نیست.",
    deal_value_invalid: "مبلغ معامله معتبر نیست.",
    deal_probability_invalid: "احتمال موفقیت باید بین ۰ تا ۱۰۰ باشد.",
    activity_not_found: "کار یا پیگیری پیدا نشد.",
    activity_subject_required: "برای این کار یک عنوان بنویسید.",
    activity_kind_invalid: "نوع کار معتبر نیست.",
    activity_subject_too_long: "عنوان کار بیش از حد طولانی است؛ کوتاه‌ترش کنید.",
    activity_body_too_long: "توضیح کار بیش از حد طولانی است؛ کوتاه‌ترش کنید.",
    activity_assignee_too_long: "نام مسئول بیش از حد طولانی است.",
    activity_due_invalid: "تاریخ موعد معتبر نیست.",
    case_not_found: "تیکت پیدا نشد.",
    case_subject_required: "موضوع تیکت را بنویسید.",
    case_status_invalid: "وضعیت تیکت معتبر نیست.",
    case_priority_invalid: "اولویت تیکت معتبر نیست.",
    // Website manager (Eshobe headless CMS) — issue #378
    invalid_cms_base_url: "آدرس سرور CMS معتبر نیست؛ باید با https:// شروع شود.",
    invalid_domain: "دامنهٔ سایت معتبر نیست؛ فقط میزبان — مثل acme.ir.",
    invalid_api_key: "کلید API معتبر نیست؛ باید با eshobe_live_ شروع شود.",
    invalid_type: "نوع سایت معتبر نیست.",
    connection_failed: "اتصال برقرار نشد؛ آدرس، دامنه یا کلید را بررسی کنید.",
    cms_unreachable: "سرور CMS در دسترس نیست. بعداً دوباره تلاش کنید.",
    cms_old_version: "نسخهٔ CMS از این اتصال پشتیبانی نمی‌کند؛ سرور را به‌روزرسانی کنید.",
    cms_site_missing: "سایت متصل روی سایت‌ساز پیدا نشد؛ اتصال سایت را از «تنظیمات و همگام‌سازی» بازبینی کنید.",
    cms_frame_blocked:
      "سایت‌ساز اجازهٔ نمایش ویرایشگر را درون این داشبورد نمی‌دهد. نشانی این داشبورد باید در ADMIN_EMBED_ORIGINS سرور سایت‌ساز ثبت شود؛ با مدیر سیستم تماس بگیرید.",
    domain_mismatch: "کلید متعلق به دامنهٔ دیگری است؛ دامنهٔ سایت را بررسی کنید.",
    cms_not_configured: "اتصال به پلتفرم سایت هنوز پیکربندی نشده است؛ با مدیر سیستم تماس بگیرید.",
    provision_failed: "ساخت سایت ناموفق بود؛ اطلاعات را بررسی و دوباره تلاش کنید.",
    key_issue_failed: "صادرکردن کلید سایت ناموفق بود.",
    not_connected: "هنوز اتصالی به سایت برقرار نشده است.",
    cms_config_error: "مشکل در دادهٔ ذخیره‌شدهٔ اتصال؛ دوباره متصل شوید.",
    cms_error: "خطا از سمت سرور سایت؛ بعداً دوباره تلاش کنید.",
    // Post/product/domain management from the Website app (post-#378 CRUD)
    title_required: "عنوان الزامی است.",
    content_required: "متن نوشته الزامی است.",
    invalid_price: "قیمت باید عدد صحیح و غیرمنفی باشد.",
    invalid_inventory: "موجودی باید عدد صحیح و غیرمنفی باشد.",
    domain_taken: "این دامنه قبلاً برای سایت دیگری ثبت شده است.",
    // «ساخت سایت» (the four-step wizard) and the site services behind it.
    // Without these, a refused build or a rejected quote rendered the generic
    // «خطای غیرمنتظره», which tells an owner nothing about which step to fix.
    not_ready: "گام‌های قبلی کامل نیست؛ دامنه، CDN و نوع سایت را تمام کنید.",
    already_connected: "این حساب از قبل به یک سایت وصل است؛ برای ساخت سایت تازه، اول اتصال فعلی را قطع کنید.",
    already_built: "سایت قبلاً ساخته شده است؛ تغییرها را از «میز کار سایت» انجام دهید.",
    invalid_domain_mode: "نوع تأمین دامنه معتبر نیست.",
    invalid_cdn_provider: "ارائه‌دهندهٔ CDN معتبر نیست.",
    invalid_cdn_status: "وضعیت CDN معتبر نیست.",
    invalid_operation: "نوع عملیات دامنه معتبر نیست.",
    // `invalid_status` is already mapped above (the floor-plan's table status)
    // and the CMS order select only ever submits one of its four options, so
    // that code stays a server-side guard rather than a second message here.
    tld_not_sold: "پسوند این دامنه از طریق پلتفرم فروخته نمی‌شود.",
    quote_failed: "استعلام قیمت دامنه ناموفق بود؛ بعداً دوباره تلاش کنید.",
    registrar_disabled: "خرید دامنه از طریق پلتفرم فعلاً فعال نیست.",
    domain_registered: "این دامنه قبلاً ثبت شده است؛ اگر مالک آن هستید از حالت «دامنه دارم» استفاده کنید.",
    domain_reserved: "این دامنه در گردش‌کار دیگری پلتفرم رزرو شده است.",
    domain_pending: "برای این دامنه یک درخواست فعال وجود دارد؛ وضعیت آن را در بخش دامنه‌ها ببینید.",
    unsupported_currency: "قیمت این دامنه به ارز دیگری اعلام شده و از این‌جا قابل خرید نیست.",
    insufficient_credit: "اعتبار پلتفرم برای این خرید کافی نیست؛ ابتدا اعتبار را افزایش دهید.",
    cdn_purge_failed: "خالی‌کردن حافظهٔ CDN ناموفق بود؛ بعداً دوباره تلاش کنید.",
    // Parties (the shared «اشخاص» record every app reads) — src/app/api/parties.
    // `validation_failed` is the collection's answer to a body the form rules
    // reject; the message per field comes from `partyFieldErrorMessage` in
    // src/lib/parties.ts, which is why this one stays general.
    validation_failed: "اطلاعات شخص کامل یا معتبر نیست؛ فیلدهای مشخص‌شده را بررسی کنید.",
    party_not_found: "این شخص پیدا نشد یا در همین کسب‌وکار نیست.",
    // Promotions/campaigns — src/app/api/promotions. Returned when a pause or
    // resume names a campaign that was deleted, or belongs to another business.
    promotion_not_found: "این کمپین پیدا نشد؛ ممکن است حذف شده باشد. فهرست را تازه کنید.",
    display_name_required: "نام نمایشی شخص الزامی است.",
    // `invalid_role` and `category_not_found` above already cover the party
    // routes' versions of those two codes; only the party-specific ones are added.
    invalid_person_type: "نوع شخص باید حقیقی یا حقوقی باشد.",
    accounting_code_required: "در حالت دستی، کد حسابداری شخص الزامی است.",
    accounting_code_taken: "این کد حسابداری برای شخص دیگری در همین کسب‌وکار استفاده شده است.",
    accounting_code_namespace_full: "فضای شماره‌گذاری کدهای حسابداری کارکنان پر شده است؛ با مدیر حسابداری تماس بگیرید.",
    assign_codes_failed: "تخصیص کد حسابداری انجام نشد؛ دوباره تلاش کنید.",
    personnel_file_creation_failed: "پروندهٔ حسابداری کارمند ساخته نشد؛ هیچ عضوی ثبت نشد. دوباره تلاش کنید.",
    invalid_national_id: "کد ملی معتبر نیست.",
    national_id_taken: "این کد ملی قبلاً برای شخص دیگری ثبت شده است.",
    economic_code_invalid: "کد اقتصادی معتبر نیست (۱۱ رقم با رقم کنترلی).",
    iban_invalid: "شمارهٔ شبا معتبر نیست.",
    too_long: "مقدار یکی از فیلدها بلندتر از حد مجاز است.",
    email_too_long: "ایمیل بلندتر از حد مجاز است.",
    accounting_fields_forbidden: "فیلدهای حسابداری شخص (کد، نرخ مالیات، بانک) فقط با دسترسی «مشاهدهٔ دفتر» قابل ویرایش‌اند.",
    category_name_required: "نام دسته الزامی است.",
    category_name_too_long: "نام دسته بیش از ۸۰ نویسه است.",
    category_in_use: "این دسته در حال استفاده است و فقط غیرفعال می‌شود.",
    // Installments (کارت اقساط) — src/lib/installments-service.ts.
    invalid_down_payment: "پیش‌پرداخت نمی‌تواند منفی باشد.",
    down_payment_exceeds_principal: "پیش‌پرداخت از مبلغ کل بیشتر است.",
    invalid_installment_count: "تعداد اقساط معتبر نیست.",
    invalid_interval: "فاصله اقساط معتبر نیست.",
    invalid_due_date: "تاریخ اولین بازپرداخت را انتخاب کنید.",
    invalid_percent: "درصد سود/جریمه باید بین ۰ تا ۱۰۰ باشد.",
    invoice_required: "فاکتور را انتخاب کنید.",
    invoice_not_found: "فاکتور انتخاب‌شده پیدا نشد.",
    invoice_has_no_customer: "این فاکتور مشتری ندارد؛ اقساط فاکتوری فقط برای فاکتورهای دارای مشتری است.",
    invoice_not_on_credit: "این فاکتور نسیه نیست و بدهی‌ای برای قسط‌بندی ندارد؛ فقط فاکتورهای نسیه قابل قسط‌بندی‌اند.",
    invoice_already_scheduled: "برای این فاکتور قبلاً برنامهٔ اقساط ثبت شده است؛ همان برنامه را از فهرست باز کنید.",
    invalid_direction: "نوع اقساط معتبر نیست.",
    invalid_source: "منبع اقساط با نوع انتخاب‌شده سازگار نیست.",
    party_required: "شخص را انتخاب کنید.",
    plan_not_found: "برنامه قسطی پیدا نشد.",
    plan_has_no_party: "این برنامه شخص طرف‌حساب ندارد.",
    already_paid: "این قسط قبلاً تسویه شده است.",
    already_voided: "این تعهد قبلاً ابطال شده است.",
    run_voided: "این تعهد ابطال شده و قابل پرداخت نیست.",
    run_not_found: "تعهد حقوق پیدا نشد.",
    no_wages_set: "هیچ عضو فعالی حقوق تعیین‌شده ندارد.",
    invalid_accrual_date: "تاریخ تعهد معتبر نیست.",
    invalid_paid_date: "تاریخ پرداخت معتبر نیست.",
    // «حقوق ماهانه» is saved through ui.tsx's own errorMessage, so the wage
    // screen's 404 needs a message here too — without it a wage saved against
    // a member who was just deactivated reported «خطای غیرمنتظره».
    user_not_found: "عضو موردنظر پیدا نشد.",
    installment_amount_too_small: "مبلغ هر قسط بسیار کم است؛ تعداد اقساط را کاهش دهید.",
    item_required: "قسط را انتخاب کنید.",
    // Team & access — src/lib/iam/roles-service.ts and the membership writers.
    //
    // Issue #947 (TEAM-F08): retiring or editing a custom role answers with these
    // codes, and none of them was in any message table, so a refused archive read
    // «خطای غیرمنتظره» — the same sentence a genuine crash gets, which tells the
    // owner nothing about the revision they are holding or the members still on
    // the role. `revision_conflict` in particular is ordinary and recoverable
    // (two tabs, or an edit after the role changed on another device) and must say
    // so instead of implying the change was lost.
    revision_conflict:
      "این نقش از زمانی که این صفحه را باز کردید تغییر کرده است؛ صفحه را تازه کنید و تغییر را دوباره اعمال کنید.",
    role_in_use:
      "این نقش به یک یا چند عضو فعال تخصیص داده شده است؛ ابتدا اعضای آن را به نقش دیگری منتقل کنید.",
    role_name_taken: "نقشی با همین نام در این کسب‌وکار وجود دارد.",
    invalid_permissions: "دسترسی‌های انتخاب‌شده معتبر نیستند؛ فهرست دسترسی‌ها را تازه کنید.",
    privilege_escalation: "نمی‌توانید دسترسی‌ای بدهید که خودتان آن را ندارید.",
    actor_inactive: "حساب شما فعال نیست؛ دوباره وارد شوید.",
    cloud_confirmation_required:
      "این تغییر باید از فضای ابری انجام شود؛ روی این سایت فقط محدودسازی دسترسی ممکن است.",
    // Branch policy of a membership or invitation (issue #947, TEAM-F03): the
    // membership writers refuse an impossible scope instead of silently widening
    // it to «همهٔ شعبه‌ها», and these three sentences are what the form shows.
    invalid_location_scope: "سیاست دسترسی شعبه معتبر نیست؛ یکی از گزینه‌های فهرست را انتخاب کنید.",
    selected_locations_required: "برای «شعبه‌های انتخابی» حداقل یک شعبه را انتخاب کنید.",
    home_location_required: "برای «فقط شعبهٔ اصلی»، شعبهٔ اصلی را انتخاب کنید.",
    // پایگاه دانش (issue #938) — the console editor and member search.
    invalid_slug: "نامک معتبر نیست؛ فقط حروف کوچک انگلیسی، عدد و خط تیره.",
    missing_title: "عنوان راهنما الزامی است.",
    invalid_parent_id: "دستهٔ والد معتبر نیست.",
    invalid_category_id: "دستهٔ انتخاب‌شده معتبر نیست.",
    invalid_tag_id: "برچسب انتخاب‌شده معتبر نیست.",
    invalid_sort_order: "ترتیب باید عددی بین ‎−۱۰۰٬۰۰۰ تا ۱۰۰٬۰۰۰ باشد.",
    invalid_video_url:
      "آدرس ویدیو پشتیبانی نمی‌شود؛ فایل mp4/webm یا صفحهٔ یوتیوب، آپارات یا ویمئو وارد کنید.",
    invalid_cover_url: "آدرس تصویر کاور باید با http یا https شروع شود.",
    invalid_version: "نسخهٔ ارسالی معتبر نیست؛ ویرایشگر را تازه کنید.",
    too_many_tags: "حداکثر ۲۰ برچسب برای هر راهنما مجاز است.",
    too_many_section_keys: "تعداد صفحه‌های انتخاب‌شده بیش از حد مجاز است.",
    unknown_category: "دستهٔ انتخاب‌شده پیدا نشد؛ فهرست را تازه کنید.",
    unknown_tag: "برچسب انتخاب‌شده پیدا نشد؛ فهرست را تازه کنید.",
    unknown_reference: "یکی از ارجاع‌ها (دسته یا برچسب) پیدا نشد؛ فهرست را تازه کنید.",
    version_conflict:
      "این راهنما هم‌زمان توسط فرد دیگری ویرایش شده است؛ نسخهٔ تازه را باز کنید و تغییرات را دوباره اعمال کنید.",
    category_cycle: "دسته نمی‌تواند زیرمجموعهٔ خودش یا یکی از زیرمجموعه‌هایش شود.",
    category_has_children: "ابتدا زیرمجموعه‌های این دسته را جابه‌جا یا حذف کنید.",
    category_has_articles: "ابتدا راهنماهای این دسته را جابه‌جا کنید.",
    query_too_long: "عبارت جست‌وجو بیش از حد بلند است؛ آن را کوتاه‌تر کنید.",
    invalid_data: "دادهٔ ارسالی معتبر نیست.",
};

export function errorMessage(code: string | undefined): string {
  return ERROR_MESSAGES[code ?? ""] ?? "خطای غیرمنتظره. دوباره تلاش کنید.";
}

/**
 * The mapped Persian message, or the raw code/message the server sent when it
 * is not in the map. Callers with a real error to show use this instead of
 * `errorMessage`, whose generic fallback would otherwise swallow the actual
 * reason (an unmapped code, or a free-text failure like a WooCommerce
 * connection error) behind «خطای غیرمنتظره».
 */
export function errorMessageOrRaw(code: string | undefined): string {
  if (!code) return "";
  return ERROR_MESSAGES[code] ?? code;
}

export function ErrorBox({ children }: { children: React.ReactNode }) {
  if (!children) return null;
  return (
    <Alert variant="destructive" className="mb-4 border-destructive/30 bg-destructive/5">
      <CircleAlertIcon />
      <AlertDescription className="text-destructive">{children}</AlertDescription>
    </Alert>
  );
}

export function InfoBox({ children }: { children: React.ReactNode }) {
  // Same empty-children contract as ErrorBox: callers that pass a state string
  // directly (e.g. `<InfoBox>{notice}</InfoBox>`) must not get a box with an
  // icon and nothing to say whenever the string is "".
  if (!children) return null;
  return (
    <Alert className="mb-4 border-primary/30 bg-primary/5">
      <InfoIcon className="text-primary" />
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  );
}

export function Field({
  label,
  children,
  hint,
  as = "label",
}: {
  label: string;
  children: React.ReactNode;
  hint?: string;
  /**
   * `label` (the default) is for exactly one control, whose click target the
   * label text becomes. `div` is for a block of *several* controls — a chip or
   * radiogroup picker: a `<label>` forwards a click on its text to its first
   * labelable descendant, so clicking the hint under a picker would press its
   * first option. The group inside should name itself (`aria-label` on the
   * radiogroup, or `aria-labelledby` pointing at the visible label).
   */
  as?: "label" | "div";
}) {
  const Tag = as;
  return (
    <Tag className="mb-4 block">
      <span className="mb-1 block text-sm font-medium text-foreground">{label}</span>
      {children}
      {hint ? <span className={`mt-1 block text-xs text-muted-foreground ${narrowSupportingTextClass}`}>{hint}</span> : null}
    </Tag>
  );
}

/** shadcn <Input>-equivalent classes for raw <input>/<select>/<textarea> elements. */
export const inputClass =
  "h-10 w-full min-w-0 rounded-lg border border-input bg-transparent px-3 py-1 text-sm transition-colors outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring focus-visible:ring-ring/50 disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50";

export function PrimaryButton({
  children,
  disabled,
  onClick,
  type = "submit",
}: {
  children: React.ReactNode;
  disabled?: boolean;
  onClick?: () => void;
  type?: "submit" | "button";
}) {
  return (
    <Button
      type={type}
      onClick={onClick}
      disabled={disabled}
      size="lg"
      className="w-full px-5 font-semibold"
    >
      {children}
    </Button>
  );
}

/**
 * The default is `type="button"` — and it is a default rather than an
 * afterthought because every `<button>` inside a `<form>` submits that form
 * unless something says otherwise. A secondary control («افزودن ردیف»,
 * «انصراف», a pager) that a person reaches for while filling a form must never
 * be the thing that files it; `type` is exposed so a caller can still ask for
 * `submit` explicitly instead of relying on the browser's default.
 */
export function SecondaryButton({
  children,
  onClick,
  disabled,
  className,
  type = "button",
}: {
  children: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  type?: "submit" | "button";
}) {
  return (
    <Button type={type} variant="outline" onClick={onClick} disabled={disabled} className={`px-4 ${className ?? ""}`}>
      {children}
    </Button>
  );
}
