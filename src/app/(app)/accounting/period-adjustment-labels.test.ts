import { readFileSync } from "node:fs";
import ts from "typescript";
import { expect, it } from "vitest";
import {
  ADJUSTMENT_ACCOUNT_SLOT_LABELS,
  ADJUSTMENT_FREQUENCY_LABELS,
  ADJUSTMENT_OCCURRENCE_STATUS_LABELS,
  ADJUSTMENT_SCHEDULE_STATUS_LABELS,
  ADJUSTMENT_TYPE_LABELS,
} from "@/lib/period-adjustments";
import { accountingSectionHeading } from "./accounting-headings";

// Persian uses ی and ک, and Persian rather than Arabic-Indic digits. Shared
// letters, punctuation, diacritics (for example in «موقتاً»), and ZWNJ are valid.
const foreignCopy = /\p{Script=Hebrew}|[\u0643\u0649\u064A\u0660-\u0669]/u;
const mistranslatedCopy = /melanjutkan|استراحت|درآمد مندرج|هزینه مندرج|رویش|کالیندر|نبذ[هة]|درآمد(?:های)?[\s\u200c]+پس[\s\u200c]*انداز|بازوی انتخاب|برنامه‌های دسته/iu;

function copyLeaks(labels: string[]): string[] {
  return labels.filter((label) => foreignCopy.test(label) || mistranslatedCopy.test(label));
}

it("uses Persian labels and accounting terminology in the shared period-adjustment copy", () => {
  expect(copyLeaks([
    ...Object.values(accountingSectionHeading("period-adjustments")),
    ...Object.values(ADJUSTMENT_ACCOUNT_SLOT_LABELS),
    ...Object.values(ADJUSTMENT_FREQUENCY_LABELS),
    ...Object.values(ADJUSTMENT_OCCURRENCE_STATUS_LABELS),
    ...Object.values(ADJUSTMENT_SCHEDULE_STATUS_LABELS),
    ...Object.values(ADJUSTMENT_TYPE_LABELS),
  ])).toEqual([]);
});

it("keeps mistranslations and non-Persian spellings out of the adjustment screen", () => {
  const filename = "period-adjustments-section.tsx";
  const source = ts.createSourceFile(
    filename,
    readFileSync(new URL(`./${filename}`, import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
  );
  const labels: string[] = [];
  // Visit static JSX, props, notices and template fragments without scanning
  // comments or identifiers. API keys, routes and CSS may use Latin letters.
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) {
      labels.push(node.text.trim());
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(labels.some((label) => /[پچژگکی]/u.test(label))).toBe(true);
  expect(copyLeaks(labels)).toEqual([]);
});
