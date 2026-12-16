"use client";

import { useTheme } from "next-themes";
import { MoonIcon, SunIcon } from "lucide-react";
import styles from "./setup-v20.module.css";

/** The V20 topbar's light/dark toggle for the setup wizard. */
export function SetupThemeToggle() {
  const { resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  return (
    <button
      type="button"
      className={styles.iconBtn}
      aria-label="تغییر تم روشن و تیره"
      title="تغییر تم"
      onClick={() => setTheme(isDark ? "light" : "dark")}
    >
      {isDark ? (
        <SunIcon width={16} height={16} aria-hidden="true" />
      ) : (
        <MoonIcon width={16} height={16} aria-hidden="true" />
      )}
    </button>
  );
}
