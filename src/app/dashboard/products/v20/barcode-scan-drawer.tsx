"use client";

/**
 * «اسکن بارکد» — the barcode scanner offcanvas from
 * `docs/design/bizamiz-products-new-v20.html`.
 *
 * Covers the three ways a retail user brings a code in: the phone/laptop
 * camera (`getUserMedia` + the browser `BarcodeDetector` when available,
 * with an honest explanation when it is not), a photo/screenshot of the
 * barcode, and a USB/Bluetooth wedge scanner or manual typing (a scanner types
 * like a keyboard and ends with Enter, so the text field handles it directly).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { CameraIcon, ImageIcon, ScanBarcodeIcon, ShieldIcon } from "lucide-react";
import { V18SlideOver } from "../../v18/v18-ui";
import styles from "./products-v20.module.css";

export type ScannerTarget =
  | { kind: "product" }
  | { kind: "variant"; id: string; label?: string };

interface DetectorLike {
  detect(source: CanvasImageSource | ImageBitmap): Promise<{ rawValue?: string }[]>;
}

interface DetectorConstructor {
  new (options?: { formats?: string[] }): DetectorLike;
  getSupportedFormats?: () => Promise<string[]>;
}

const SCAN_FORMATS = [
  "ean_13",
  "ean_8",
  "upc_a",
  "upc_e",
  "code_128",
  "code_39",
  "code_93",
  "itf",
  "codabar",
  "qr_code",
  "data_matrix",
];

function lookupCode(value: string): string {
  return String(value || "").replace(/[\r\n\t]/g, "").trim().slice(0, 256);
}

function sourceLabel(source: string): string {
  switch (source) {
    case "camera":
      return "دوربین";
    case "photo":
      return "عکس";
    case "scanner":
      return "بارکدخوان";
    default:
      return "ورود دستی";
  }
}

async function makeDetector(): Promise<DetectorLike | null> {
  const ctor = (window as unknown as { BarcodeDetector?: DetectorConstructor }).BarcodeDetector;
  if (!ctor) return null;
  try {
    const supported = typeof ctor.getSupportedFormats === "function" ? await ctor.getSupportedFormats() : SCAN_FORMATS;
    const formats = SCAN_FORMATS.filter((format) => (supported || []).includes(format));
    try {
      return formats.length ? new ctor({ formats }) : new ctor();
    } catch {
      try {
        return new ctor();
      } catch {
        return null;
      }
    }
  } catch {
    try {
      return new ctor();
    } catch {
      return null;
    }
  }
}

export function BarcodeScanDrawer({
  open,
  target,
  onClose,
  onApply,
}: {
  open: boolean;
  target: ScannerTarget;
  onClose: () => void;
  onApply: (code: string) => void;
}) {
  const [manual, setManual] = useState("");
  const [found, setFound] = useState("");
  const [source, setSource] = useState("");
  const [camState, setCamState] = useState(
    "دوربین هنوز روشن نشده است. «روشن کردن دوربین و اسکن» را بزنید یا از عکس بارکد/کادر ورود استفاده کنید.",
  );
  const [live, setLive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [message, setMessage] = useState<{ kind: "ok" | "warn" | ""; text: string }>({
    kind: "",
    text: "",
  });
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const manualRef = useRef<HTMLInputElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const detectorRef = useRef<DetectorLike | null>(null);
  const liveRef = useRef(false);

  const stopCamera = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    liveRef.current = false;
    const stream = streamRef.current;
    streamRef.current = null;
    if (stream) {
      try {
        stream.getTracks().forEach((track) => track.stop());
      } catch {
        // Stopping an ended stream is harmless.
      }
      const video = videoRef.current;
      if (video) {
        try {
          video.pause();
        } catch {
          // ignore
        }
        try {
          video.srcObject = null;
        } catch {
          // ignore
        }
      }
    }
    setLive(false);
    setStarting(false);
  }, []);

  // Reset every time the drawer opens; release the camera whenever it closes.
  useEffect(() => {
    if (open) {
      setManual("");
      setFound("");
      setSource("");
      setMessage({ kind: "", text: "" });
      setCamState(
        "دوربین هنوز روشن نشده است. «روشن کردن دوربین و اسکن» را بزنید یا از عکس بارکد/کادر ورود استفاده کنید.",
      );
    } else {
      stopCamera();
    }
  }, [open, stopCamera]);

  useEffect(() => () => stopCamera(), [stopCamera]);

  const setFoundCode = useCallback((code: string, from: string) => {
    const clean = lookupCode(code);
    setFound(clean);
    setSource(from);
    setManual(clean);
    if (clean.length >= 3) {
      setMessage({
        kind: "ok",
        text: `بارکد آماده است: ${clean} · منبع: ${sourceLabel(from)}. حالا «ثبت بارکد در محصول» را بزنید.`,
      });
    } else {
      setMessage({ kind: "", text: "" });
    }
  }, []);

  const startCamera = useCallback(async () => {
    setMessage({ kind: "", text: "" });
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCamState(
        "این مرورگر یا این صفحه به دوربین دسترسی ندارد. از عکس بارکد یا کادر ورود دستی استفاده کنید، یا همین صفحه را روی نشانی امن (https یا localhost) باز کنید.",
      );
      setMessage({
        kind: "warn",
        text: "دوربین در این محیط در دسترس نیست؛ عکس بارکد را انتخاب کنید یا بارکد را دستی وارد کنید یا با بارکدخوان بکشید.",
      });
      return;
    }
    setStarting(true);
    setCamState("در حال درخواست اجازهٔ دوربین… اگر مرورگر پرسید «اجازه دادن» را بزنید.");
    const detector = await makeDetector();
    if (!detector) {
      setStarting(false);
      setCamState(
        "این مرورگر بارکد را از تصویر دوربین نمی‌خواند. Chrome، Edge یا مرورگر گوشی اندروید را باز کنید؛ در همین حال می‌توانید با بارکدخوان دستی بکشید یا عکس بارکد را انتخاب کنید.",
      );
      setMessage({
        kind: "warn",
        text: "خواندن خودکار بارکد در این مرورگر پشتیبانی نمی‌شود. بارکدخوان USB/بلوتوث یا کادر ورود دستی کار می‌کند.",
      });
      return;
    }
    detectorRef.current = detector;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (video) {
        video.srcObject = stream;
        try {
          await video.play();
        } catch {
          // The detect loop still waits for frames.
        }
      }
    } catch (error) {
      const name = (error as { name?: string })?.name || "";
      let text = "دوربین روشن نشد. دوباره تلاش کنید یا از عکس بارکد یا کادر ورود دستی استفاده کنید.";
      if (name === "NotAllowedError" || name === "SecurityError") {
        text = "اجازهٔ دوربین داده نشد. از نوار آدرس مرورگر دوربین را برای این صفحه مجاز کنید و دوباره بزنید، یا از عکس بارکد/ورود دستی استفاده کنید.";
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        text = "دوربینی روی این دستگاه پیدا نشد. عکس بارکد را انتخاب کنید یا بارکد را دستی وارد کنید.";
      } else if (name === "NotReadableError") {
        text = "دوربین در حال استفاده توسط برنامهٔ دیگری است یا در دسترس نیست. آن برنامه را ببندید یا از عکس/ورود دستی استفاده کنید.";
      }
      setStarting(false);
      stopCamera();
      setCamState(text);
      setMessage({ kind: "warn", text });
      return;
    }
    setLive(true);
    liveRef.current = true;
    setStarting(false);
    setMessage({ kind: "", text: "" });
    manualRef.current?.focus({ preventScroll: true });
    timerRef.current = window.setInterval(async () => {
      if (!liveRef.current || !detectorRef.current || !streamRef.current) return;
      const video = videoRef.current;
      if (!video || video.readyState < 2) return;
      try {
        const codes = await detectorRef.current.detect(video);
        const first = (codes || []).map((code) => code.rawValue ?? "").find((value) => lookupCode(value));
        if (first) {
          liveRef.current = false;
          stopCamera();
          setFoundCode(first, "camera");
        }
      } catch {
        // Keep trying on the next tick.
      }
    }, 260);
  }, [setFoundCode, stopCamera]);

  const scanFromImage = useCallback(
    async (file: File | null | undefined) => {
      if (!file) return;
      const detector = await makeDetector();
      if (!detector) {
        setMessage({
          kind: "warn",
          text: "این مرورگر خواندن بارکد از روی عکس را پشتیبانی نمی‌کند. عکس را در Chrome یا Edge باز کنید، یا کد را دستی وارد کنید یا با بارکدخوان بکشید.",
        });
        return;
      }
      try {
        const bitmap = await createImageBitmap(file);
        const codes = await detector.detect(bitmap);
        const first = (codes || []).map((code) => code.rawValue ?? "").find((value) => lookupCode(value));
        if (first) {
          setFoundCode(first, "photo");
          setCamState("بارکد از روی عکس خوانده شد.");
        } else {
          setMessage({ kind: "warn", text: "در این عکس بارکدی پیدا نشد. عکس واضح‌تری بگیرید یا کد را دستی وارد کنید." });
        }
      } catch {
        setMessage({ kind: "warn", text: "خواندن از روی عکس ممکن نشد. عکس واضح‌تری امتحان کنید یا کد را دستی وارد کنید." });
      }
    },
    [setFoundCode],
  );

  const apply = useCallback(() => {
    const code = lookupCode(found || manual);
    if (code.length < 3) {
      setMessage({
        kind: "warn",
        text: "بارکد معتبر نیست؛ کد دست‌کم ۳ رقم یا نویسه دارد. دوباره اسکن کنید یا دستی وارد کنید.",
      });
      manualRef.current?.focus();
      return;
    }
    onApply(code);
    onClose();
  }, [found, manual, onApply, onClose]);

  const title = target.kind === "variant" ? "اسکن بارکد تنوع" : "اسکن بارکد محصول";
  const targetText =
    target.kind === "variant"
      ? `بارکد ${target.label ? `تنوع «${target.label}»` : "تنوع انتخاب‌شده"} را با دوربین گوشی یا بارکدخوان اسکن کنید یا دستی وارد کنید.`
      : "بارکد محصول اصلی را با دوربین گوشی یا بارکدخوان اسکن کنید یا دستی وارد کنید.";
  const canUse = lookupCode(found || manual).length >= 3;
  const footNote = found
    ? `بارکد پیدا شد: ${found} (از ${sourceLabel(source)})`
    : "هنوز بارکدی ثبت نشده است.";

  return (
    <V18SlideOver
      open={open}
      onClose={onClose}
      width="sm"
      eyebrow="بارکدخوان محصول"
      title={title}
      description={targetText}
      footer={
        <>
          <p className={styles.fieldHint} style={{ textAlign: "center" }} aria-live="polite">
            {footNote}
          </p>
          <div className={styles.drawerFootRow}>
            <button type="button" className={`${styles.btn} ${styles.btnGhost}`} onClick={onClose}>
              انصراف
            </button>
            <button
              type="button"
              className={`${styles.btn} ${styles.btnPrimary}`}
              disabled={!canUse}
              onClick={apply}
            >
              ثبت بارکد در محصول
            </button>
          </div>
        </>
      }
    >
      <div className={styles.root}>
        <div className={`${styles.scanCam} ${live ? styles.scanCamLive : ""}`}>
          <video
            ref={videoRef}
            className={styles.scanVideo}
            playsInline
            muted
            aria-label="پیش‌نمایش دوربین برای اسکن بارکد"
          />
          <div className={styles.scanFrame} aria-hidden="true">
            <i />
          </div>
          <div className={styles.scanCamState} aria-live="polite">
            <CameraIcon aria-hidden="true" />
            <span>{camState}</span>
          </div>
        </div>
        <p
          className={`${styles.scanMsg} ${message.kind === "ok" ? styles.scanMsgOk : message.kind === "warn" ? styles.scanMsgWarn : ""}`}
          role="status"
          aria-live="polite"
        >
          {message.text}
        </p>
        <div className={styles.scanActions}>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={starting || live}
            onClick={() => void startCamera()}
          >
            <CameraIcon size={15} aria-hidden="true" />
            {starting ? "در حال روشن کردن دوربین…" : live ? "دوربین روشن است؛ بارکد را داخل کادر بگیرید" : "روشن کردن دوربین و اسکن"}
          </button>
          <button type="button" className={styles.btn} disabled={!live} onClick={stopCamera}>
            خاموش کردن دوربین
          </button>
        </div>
        <div className={styles.scanAlt}>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnDashed} ${styles.btnFull}`}
            onClick={() => fileRef.current?.click()}
          >
            <ImageIcon size={15} aria-hidden="true" />
            اسکن از روی عکس یا اسکرین‌شات
          </button>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            className={styles.srOnly}
            tabIndex={-1}
            aria-hidden="true"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              void scanFromImage(file);
            }}
          />
          <p className={styles.fieldHint}>
            دوربین گوشی یا لپ‌تاپ کار نمی‌کند؟ عکس بارکد را انتخاب کنید تا از روی آن خوانده شود.
          </p>
        </div>
        <div className={styles.scanManual}>
          <label className={styles.fieldLabel} htmlFor="products-scan-manual">
            یا بارکد را وارد کنید / با بارکدخوان بکشید
          </label>
          <input
            ref={manualRef}
            id="products-scan-manual"
            className={`${styles.input} ${styles.ltr}`}
            dir="ltr"
            maxLength={256}
            autoComplete="off"
            spellCheck={false}
            placeholder="مثلاً 6260101234567"
            value={manual}
            onChange={(event) => {
              const value = event.target.value;
              setManual(value);
              const clean = lookupCode(value);
              setFound(clean);
              setSource("manual");
              if (clean.length >= 3) {
                setMessage({
                  kind: "ok",
                  text: `بارکد آماده است: ${clean} · منبع: ورود دستی. حالا «ثبت بارکد در محصول» را بزنید.`,
                });
              } else {
                setMessage({ kind: "", text: "" });
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                if (lookupCode(manual).length >= 3) apply();
              }
            }}
          />
          <p className={styles.fieldHint}>
            بارکدخوان‌های USB و بلوتوث مثل صفحه‌کلید تایپ می‌کنند: نشانگر را در همین کادر بگذارید و دستگیره را بکشید؛ کد خودش اینجا نوشته و ثبت می‌شود.
          </p>
        </div>
        <div className={styles.drawerNote}>
          <ShieldIcon size={14} aria-hidden="true" />
          <span>
            <b>فقط همین دستگاه:</b> تصویر دوربین جایی ارسال یا ذخیره نمی‌شود. اگر مرورگر اجازهٔ دوربین را نداد یا دوربین نبود، از عکس بارکد یا کادر ورود دستی استفاده کنید.
          </span>
        </div>
      </div>
    </V18SlideOver>
  );
}

export { ScanBarcodeIcon };
