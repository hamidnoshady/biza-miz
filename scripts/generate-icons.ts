/**
 * Regenerates every shipped app icon from the brand SVGs in public/:
 *
 *   npx tsx scripts/generate-icons.ts
 *
 * Sources:
 *   - public/icon.svg            PWA "any", Chrome favicon, Electron/NSIS icon
 *   - public/icon-square.svg     PWA maskable (padded for the platform safe zone)
 *   - public/icon-ios.svg        apple-touch-icon
 *   - public/icon-android.svg    legacy Android launcher mipmaps
 *   - public/icon-foreground.svg Android adaptive-icon foreground
 *   - public/icon-notification.svg Android notification icon & Web Push badge
 *
 * The mark is white outline artwork on a black tile. Keeping the tile in the
 * favicon/PWA/desktop icons matters: the previous transparent white mark
 * disappeared against a light browser tab bar. The maskable and Android sources
 * keep the artwork inside each platform's safe zone, and the notification source
 * stays transparent because Android and Web Push tint that silhouette themselves.
 *
 * public/favicon.ico is also the canonical icon used by the Electron/NSIS
 * build. Keeping it under public avoids depending on the removed Docker-era
 * top-level windows directory.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import sharp from "sharp";

const ROOT = join(__dirname, "..");
const ICON_SVG = join(ROOT, "public/icon.svg");
const MASKABLE_SVG = join(ROOT, "public/icon-square.svg");
const IOS_SVG = join(ROOT, "public/icon-ios.svg");
const ANDROID_SVG = join(ROOT, "public/icon-android.svg");
const ANDROID_FOREGROUND_SVG = join(ROOT, "public/icon-foreground.svg");
const ANDROID_NOTIFICATION_SVG = join(ROOT, "public/icon-notification.svg");
const ANDROID_RES = join(ROOT, "android/app/src/main/res");

/**
 * Android's density buckets. Launcher icons are 48dp, adaptive-icon layers are
 * 108dp, and notification small icons are 24dp.
 */
const ANDROID_DENSITIES = {
  mdpi: { launcher: 48, foreground: 108, notification: 24 },
  hdpi: { launcher: 72, foreground: 162, notification: 36 },
  xhdpi: { launcher: 96, foreground: 216, notification: 48 },
  xxhdpi: { launcher: 144, foreground: 324, notification: 72 },
  xxxhdpi: { launcher: 192, foreground: 432, notification: 96 },
} as const;

async function renderPng(svgPath: string, size: number): Promise<Buffer> {
  return sharp(svgPath).resize(size, size).png().toBuffer();
}

/** Minimal ICO container: header + directory entries + raw PNG frames (Windows Vista+). */
function buildIco(frames: { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type: icon
  header.writeUInt16LE(frames.length, 4);

  const dirEntries: Buffer[] = [];
  const imageData: Buffer[] = [];
  let offset = 6 + frames.length * 16;

  for (const { size, png } of frames) {
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0); // width (0 = 256)
    entry.writeUInt8(size >= 256 ? 0 : size, 1); // height (0 = 256)
    entry.writeUInt8(0, 2); // color palette
    entry.writeUInt8(0, 3); // reserved
    entry.writeUInt16LE(1, 4); // color planes
    entry.writeUInt16LE(32, 6); // bits per pixel
    entry.writeUInt32LE(png.length, 8); // image data size
    entry.writeUInt32LE(offset, 12); // offset
    dirEntries.push(entry);
    imageData.push(png);
    offset += png.length;
  }

  return Buffer.concat([header, ...dirEntries, ...imageData]);
}

async function main() {
  const [icon192, icon512, appleTouch180, maskable512, notificationBadge] = await Promise.all([
    renderPng(ICON_SVG, 192),
    renderPng(ICON_SVG, 512),
    renderPng(IOS_SVG, 180),
    renderPng(MASKABLE_SVG, 512),
    renderPng(ANDROID_NOTIFICATION_SVG, 96),
  ]);

  writeFileSync(join(ROOT, "public/icon-192.png"), icon192);
  writeFileSync(join(ROOT, "public/icon-512.png"), icon512);
  writeFileSync(join(ROOT, "public/apple-touch-icon.png"), appleTouch180);
  writeFileSync(join(ROOT, "public/icon-maskable-512.png"), maskable512);
  // Web Push's badge is a monochrome silhouette, unlike the large notification
  // icon: it must stay transparent or Android renders a solid square.
  writeFileSync(join(ROOT, "public/notification-badge.png"), notificationBadge);

  const icoSizes = [16, 32, 48, 64, 128, 256];
  const icoFrames = await Promise.all(
    icoSizes.map(async (size) => ({ size, png: await renderPng(ICON_SVG, size) })),
  );
  const ico = buildIco(icoFrames);
  // Browsers still request /favicon.ico even when the metadata points at the
  // SVG/PNG set; Electron Builder uses this exact file too.
  writeFileSync(join(ROOT, "public/favicon.ico"), ico);

  for (const [density, sizes] of Object.entries(ANDROID_DENSITIES)) {
    const dir = join(ANDROID_RES, `mipmap-${density}`);
    mkdirSync(dir, { recursive: true });
    const [launcher, foreground, notification] = await Promise.all([
      renderPng(ANDROID_SVG, sizes.launcher),
      renderPng(ANDROID_FOREGROUND_SVG, sizes.foreground),
      renderPng(ANDROID_NOTIFICATION_SVG, sizes.notification),
    ]);
    writeFileSync(join(dir, "ic_launcher.png"), launcher);
    writeFileSync(join(dir, "ic_launcher_foreground.png"), foreground);
    writeFileSync(join(dir, "ic_notification.png"), notification);
  }

  console.log("Generated: public/icon-192.png, public/icon-512.png, public/apple-touch-icon.png,");
  console.log("           public/icon-maskable-512.png, public/notification-badge.png, public/favicon.ico");
  console.log("Generated: android/app/src/main/res/mipmap-{mdpi,hdpi,xhdpi,xxhdpi,xxxhdpi}/");
  console.log("           ic_launcher.png, ic_launcher_foreground.png, ic_notification.png");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
