const mysql = (engine) => ["mysql", "mariadb", "tidb"].includes(engine);
const documents = (engine) => ["mongodb", "ferretdb"].includes(engine);
const hashes = (engine) => ["redis", "valkey"].includes(engine);
const quote = (value) => "'" + value.replaceAll("'", "''") + "'";

export function extension(engine) {
  if (documents(engine)) return "js";
  if (hashes(engine)) return "resp";
  return "sql";
}

function sqlType(engine, kind) {
  if (kind === "boolean" && engine === "mssql") return "BIT";
  if (kind === "string" && engine === "mssql") return "NVARCHAR(180)";
  return { integer: "INT", string: "VARCHAR(180)", date: "DATE",
    money: "DECIMAL(12,2)", boolean: "BOOLEAN", status: "VARCHAR(32)" }[kind];
}

function literal(engine, value, kind) {
  if (value === null) return "NULL";
  if (kind === "money") return value.toFixed(2);
  if (typeof value === "boolean") {
    return engine === "mssql" ? String(Number(value)) : String(value).toUpperCase();
  }
  if (typeof value === "string") {
    return (engine === "mssql" && kind !== "date" ? "N" : "") + quote(value);
  }
  return String(value);
}

function sql(engine, tables) {
  const ms = engine === "mssql";
  const sqlite = engine === "sqlite";
  const lines = [];
  if (sqlite) lines.push("PRAGMA foreign_keys = ON;", "BEGIN IMMEDIATE;");
  if (ms) lines.push("SET XACT_ABORT ON;", "BEGIN TRANSACTION;");
  if (engine === "tidb") lines.push("SET SESSION foreign_key_checks = 1;");
  for (const { name } of [...tables].reverse()) lines.push(`DROP TABLE IF EXISTS ${name};`);
  if (ms) lines.push("GO");
  for (const { name, columns } of tables) {
    const definitions = columns.map(({ key, kind, choices }) => {
      if (key === "id") return sqlite ? "id INTEGER PRIMARY KEY" : "id INT NOT NULL PRIMARY KEY";
      const type = sqlType(engine, kind);
      if (key === "notes") return `${key} ${type} NULL`;
      const check = choices ? ` CHECK (${key} IN (${choices.map(quote).join(", ")}))` : "";
      return `${key} ${type} NOT NULL${check}`;
    });
    for (const { key, reference } of columns) {
      if (reference) definitions.push(`FOREIGN KEY (${key}) REFERENCES ${reference}(id)`);
    }
    lines.push(`CREATE TABLE ${name} (\n  ${definitions.join(",\n  ")}\n);`);
  }
  if (ms) lines.push("GO");
  if (mysql(engine)) lines.push("START TRANSACTION;");
  if (["postgres", "cockroach"].includes(engine)) lines.push("BEGIN;");
  for (const { name, columns, rows } of tables) {
    for (let offset = 0; offset < rows.length; offset += 100) {
      const values = rows.slice(offset, offset + 100).map(row =>
        "(" + columns.map(({ key, kind }) => literal(engine, row[key], kind)).join(", ") + ")");
      lines.push(`INSERT INTO ${name} (${columns.map(({ key }) => key).join(", ")}) VALUES\n${values.join(",\n")};`);
    }
  }
  lines.push("COMMIT;");
  if (ms) lines.push("GO");
  return lines.join("\n") + "\n";
}

function mongo(tables) {
  const lines = ["const target = db.getSiblingDB('asapdata');"];
  for (const { name, columns, rows } of tables) {
    lines.push(`target.getCollection(${JSON.stringify(name)}).drop();`);
    for (let offset = 0; offset < rows.length; offset += 100) {
      const values = rows.slice(offset, offset + 100).map(({ id, ...fields }) => {
        const document = { _id: id, ...fields };
        const properties = Object.entries(document).map(([key, value]) => {
          const isDate = columns.some(column => column.key === key && column.kind === "date");
          return `${JSON.stringify(key)}:${isDate ? `ISODate("${value}T00:00:00Z")` : JSON.stringify(value)}`;
        });
        return "{" + properties.join(",") + "}";
      });
      lines.push(`target.getCollection(${JSON.stringify(name)}).insertMany([\n${values.join(",\n")}\n]);`);
    }
  }
  return lines.join("\n") + "\n";
}

function resp(args) {
  return `*${args.length}\r\n` +
    args.map(arg => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join("");
}

function redis(tables) {
  const commands = [resp(["FLUSHDB", "SYNC"])];
  for (const { name, rows } of tables) {
    for (const { id, ...fields } of rows) {
      const pairs = Object.entries(fields).filter(([, value]) => value !== null);
      commands.push(resp(["HSET", `api-key:local:${name}:${id}`,
        ...pairs.flatMap(([key, value]) => [key, String(value)])]));
    }
  }
  return commands.join("");
}

export function format(engine, tables) {
  if (documents(engine)) return mongo(tables);
  if (hashes(engine)) return redis(tables);
  return sql(engine, tables);
}
