import { mkdirSync, writeFileSync } from "node:fs";
import { counts, domains } from "./lib/domains.mjs";
import { extension, format } from "./lib/formats.mjs";

function prng(seed) {
  let state = seed;
  const integer = (min, max) => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return min + Math.floor(((state >>> 0) / 2 ** 32) * (max - min + 1));
  };
  return { integer, pick: values => values[integer(0, values.length - 1)] };
}

function timestamp(day) {
  return new Date(Date.UTC(2023, 0, 1 + day)).toISOString().slice(0, 10);
}

function dataset(specs, seed) {
  const random = prng(seed);
  const parents = new Map();
  return specs.map(({ name, titles, references, fields, label }, index) => {
    const columns = [
      { key: "id", kind: "integer" },
      { key: label, kind: "string" },
      ...Object.entries(references).map(([key, reference]) => ({ key, kind: "integer", reference })),
      ...Object.entries(fields).map(([key, spec]) => Array.isArray(spec)
        ? { key, kind: "status", choices: spec }
        : { key, kind: spec.kind }),
      { key: "recorded_on", kind: "date" },
      { key: "active", kind: "boolean" },
      { key: "notes", kind: "string" },
    ];
    const rows = Array.from({ length: counts[index] }, (_, offset) => {
      const id = offset + 1;
      const title = typeof titles === "function" ? titles(id, random) : `${random.pick(titles)} ${id}`;
      const row = { id, [label]: title };
      for (const [key, parent] of Object.entries(references)) row[key] = random.pick(parents.get(parent)).id;
      for (const [key, spec] of Object.entries(fields)) {
        if (Array.isArray(spec)) row[key] = random.pick(spec);
        else if (spec.kind === "money") row[key] = random.integer(spec.min * 100, spec.max * 100) / 100;
        else row[key] = random.integer(spec.min, spec.max);
      }
      row.recorded_on = timestamp(index * 180 + random.integer(0, 179));
      row.active = random.integer(1, 10) !== 1;
      row.notes = random.pick([null, null, null, "Imported from legacy records", "Reviewed by staff"]);
      return row;
    });
    parents.set(name, rows);
    return { name, columns, rows };
  });
}

if (process.argv[2] === "--manifest") {
  for (const [engine, tables] of Object.entries(domains)) {
    console.log(engine, ...tables.map(({ name }, index) => `${name}=${counts[index]}`));
  }
} else {
  const directory = new URL("./generated/", import.meta.url);
  mkdirSync(directory, { recursive: true });
  for (const [index, [engine, specs]] of Object.entries(domains).entries()) {
    const seed = dataset(specs, 0x592c7ce1 + index);
    writeFileSync(new URL(`${engine}.${extension(engine)}`, directory), format(engine, seed));
  }
}
