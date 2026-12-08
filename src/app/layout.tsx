import type { Metadata, Viewport } from "next";
import { headers } from "next/headers";
import localFont from "next/font/local";
import "./globals.css";
import { ThemeProvider } from "@/components/theme-provider";
import { Toaster } from "@/components/ui/sonner";
import { PrintJobModal } from "@/app/dashboard/print-job-modal";
import { PwaRegister } from "@/components/pwa-register";
import { NativeProvider } from "@/components/native/native-provider";
import { PersistentTenantAiProvider } from "@/components/ai/persistent-tenant-ai";
import { CLOUD_EMBED_MARKER_SCRIPT } from "@/lib/cloud-embed";
import { BRAND_NAME_EN, BRAND_NAME_FA, BRAND_TAGLINE_EN, BRAND_TAGLINE_FA } from "@/lib/brand";

const vazirmatn = localFont({
  src: "./fonts/Vazirmatn-Variable.woff2",
  variable: "--font-vazirmatn",
  display: "swap",
  weight: "100 900",
});

/**
 * V18's technical numerals. The V16 skin never reads this variable, so the
 * font only costs a declaration until the new shell is enabled.
 */
const geistMono = localFont({
  src: "./fonts/GeistMono-Variable.woff2",
  variable: "--font-geist-mono",
  display: "swap",
  weight: "400 600",
});

export const metadata: Metadata = {
  // The app is Persian-first (lang="fa"), so the tab title carries the Persian name.
  title: { default: `${BRAND_NAME_FA} | ${BRAND_TAGLINE_FA}`, template: `%s | ${BRAND_NAME_FA}` },
  description: `${BRAND_NAME_EN} — multi-app platform for business management`,
  // Next 15 auto-links /manifest.webmanifest from manifest.ts; these add the
  // icon + iOS/standalone hints so the installed app looks and launches native.
  applicationName: BRAND_NAME_FA,
  icons: {
    icon: [
      { url: "/icon.svg", type: "image/svg+xml" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
    // iOS ignores manifest icons entirely and only reads this link tag; it also
    // applies its own corner rounding, so this points at the non-rounded source.
    apple: "/apple-touch-icon.png",
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: BRAND_NAME_FA,
  },
};

export const viewport: Viewport = {
  themeColor: "#0f172a",
  width: "device-width",
  initialScale: 1,
  // Zoom is locked on touch devices. A POS is a fixed-layout app driven by
  // thumbs: an accidental pinch or a double-tap on a price used to leave the
  // screen scaled and horizontally scrolled, with the fixed bottom bar and the
  // sticky headers half off-screen and no obvious way back. Desktop zoom
  // (Ctrl+wheel, browser zoom) is untouched — this only governs the visual
  // viewport. iOS Safari ignores `user-scalable` outside standalone mode, so the
  // CSS `touch-action` rule in globals.css and the gesture guard in
  // pwa-register.tsx close that gap; all three exist for one behaviour.
  maximumScale: 1,
  userScalable: false,
};


export default async function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const nonce = (await headers()).get("x-nonce") ?? undefined;
  
  return (
    <html lang="fa" dir="rtl" className={`${vazirmatn.variable} ${geistMono.variable}`} suppressHydrationWarning>
      <body className="font-sans">
        {/* Phase 46: inside the desktop's cloud pane, hide this page's own sidebar before it paints. */}
        {/* Browsers hide the nonce attribute after parsing (script.nonce stays intact).
            Suppress only that expected hydration difference, not page content. */}
        <script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: CLOUD_EMBED_MARKER_SCRIPT }} />
        <ThemeProvider nonce={nonce}>
          <NativeProvider>
            <PersistentTenantAiProvider>{children}</PersistentTenantAiProvider>
            <Toaster position="bottom-center" dir="rtl" />
            <PrintJobModal />
            <PwaRegister />
          </NativeProvider>
        </ThemeProvider>

      </body>
    </html>
  );
}
