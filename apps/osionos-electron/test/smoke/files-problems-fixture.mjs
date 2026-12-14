// The files the Problems smoke opens (files-steps-problems.mjs), written by files-disk-fixture.mjs
// into the granted folder: one JSON file with exactly one error, its fixed text, and ten valid
// TypeScript modules that use no global and no import, so Monaco's TS worker reports nothing.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export const BROKEN_JSON = "broken.json";
// One trailing comma, on line 3: Monaco's JSON service reports it as its single error.
export const BROKEN_LINE = 3;
export const BROKEN_TEXT = `{\n  "name": "smoke",\n  "items": [1, 2,]\n}\n`;
export const FIXED_TEXT = `{\n  "name": "smoke",\n  "items": [1, 2]\n}\n`;
export const TS_FILES = Array.from({ length: 10 }, (_, index) => `ts-${String(index + 1).padStart(2, "0")}.ts`);

// About 150 lines per file, typed so the semantic checker has real work: interfaces, generics, a class.
function moduleText(index) {
  const lines = [`export interface Item${index} { id: number; name: string; tags: readonly string[] }`];
  for (let n = 0; n < 30; n++) {
    lines.push(
      `export function pick${index}_${n}<T extends Item${index}>(items: readonly T[], id: number): T | undefined {`,
      `  return items.find((item) => item.id === id + ${n});`,
      `}`,
      `export const label${index}_${n} = (item: Item${index}): string => \`\${item.name}:\${item.tags.join(",")}\`;`,
    );
  }
  lines.push(
    `export class Store${index} {`,
    `  private readonly items = new Map<number, Item${index}>();`,
    `  put(item: Item${index}): void { this.items.set(item.id, item); }`,
    `  get(id: number): Item${index} | undefined { return this.items.get(id); }`,
    `}`,
  );
  return `${lines.join("\n")}\n`;
}

export function writeProblemFiles(root) {
  writeFileSync(join(root, BROKEN_JSON), BROKEN_TEXT);
  TS_FILES.forEach((name, index) => writeFileSync(join(root, name), moduleText(index + 1)));
}
