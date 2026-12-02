import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { CAT_THEMES } from "../lib/cats";
import { allDicts, keysOf, translate } from "./index";

/** Every source file of the window, for the keys it asks for. */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".test.ts") ? [readFileSync(path, "utf8")] : [];
  });
}

describe("i18n", () => {
  it("has the same keys in both languages", () => {
    expect(keysOf(allDicts.en).sort()).toEqual(keysOf(allDicts.tr).sort());
  });

  it("has every key the window uses", () => {
    const known = new Set(keysOf(allDicts.tr));
    const used = new Set<string>();
    for (const text of sources(fileURLToPath(new URL("..", import.meta.url)))) {
      for (const m of text.matchAll(/\bt\(\s*"([a-zA-Z.]+)"/g)) used.add(m[1]);
    }
    for (const cat of CAT_THEMES) used.add(`cats.${cat}`);
    for (const code of ["PASSWORD", "BROKEN", "UNSUPPORTED", "ENCRYPTED", "EMPTY", "WRITE", "UNKNOWN"]) used.add(`error.${code}`);
    for (const key of ["save.suffix", "save.pagesSuffix", "save.done", "save.pagesDone"]) used.add(key);
    expect([...used].filter((k) => !known.has(k))).toEqual([]);
  });

  it("fills in values", () => {
    expect(translate("en", "pages.of", { n: 2, count: 5 })).toBe("Page 2 / 5");
  });
});
