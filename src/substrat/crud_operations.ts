/**
 * The operations Dyad writes for a starter app's entities: an entity with no
 * operation of its own gets the five derived ones (list, get, create, update,
 * delete), in the shape the platform accepts, so the agent never has to get
 * `emits`, row permissions, concurrency or paging right by hand.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { describeModel } from "./generate";
import { humanize, type JsonSchema } from "./screens";
import { isSubstratStarterProject } from "./starter";

const OPERATIONS_FILE = "src/operations.ts";
const ENTITIES_EXPORT = "appEntities";
const OPERATIONS_EXPORT = "appOperations";
const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** `lineItem` and `line_item` → `line-item`. */
export function kebab(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/[_\s]+/g, "-")
    .toLowerCase();
}

/** `line-item` → `line-items`, `category` → `categories`, `box` → `boxes`. */
export function pluralKebab(name: string): string {
  const word = kebab(name);
  if (/[^aeiou]y$/.test(word)) return `${word.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/.test(word)) return `${word}es`;
  return `${word}s`;
}

function quote(text: string): string {
  return `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

function key(name: string): string {
  return IDENTIFIER.test(name) ? name : quote(name);
}

function keySet(names: string[]): string {
  return `{ ${names.map((n) => `${key(n)}: true`).join(", ")} }`;
}

function allowsNull(schema: JsonSchema): boolean {
  if (schema.type === "null") return true;
  if (Array.isArray(schema.type) && schema.type.includes("null")) return true;
  return (schema.anyOf ?? []).some(allowsNull);
}

function withArticle(noun: string): string {
  return `${/^[aeiou]/.test(noun) ? "an" : "a"} ${noun}`;
}

export interface CrudEntity {
  entity: string;
  fields: JsonSchema | null;
  stamps: Record<string, string>;
  /**
   * False for an entity other entities' rows belong to: the platform refuses
   * a derived delete that would orphan them, so it gets no delete.
   */
  deletable?: boolean;
}

/**
 * The five derived operations of one entity, as entries of the
 * `defineOperations(...)({ ... })` object, or the reason they can't be.
 */
export function renderCrudOperations({
  entity,
  fields,
  stamps,
  deletable = true,
  permission,
  prefix,
}: CrudEntity & { permission: string; prefix: string }):
  | { names: string[]; source: string }
  | { problem: string } {
  const properties = fields?.properties ?? {};
  if (!("id" in properties)) {
    return {
      problem: `entity \`${entity}\` has no \`id\` field, so it can't have derived operations`,
    };
  }
  const stampColumns = Object.keys(stamps).filter((c) => c in properties);
  const sortColumn =
    stampColumns.find((c) => stamps[c] === "createdAt") ??
    stampColumns[0] ??
    "id";
  const nullable = Object.entries(properties)
    .filter(
      ([name, schema]) =>
        name !== "id" && !stampColumns.includes(name) && allowsNull(schema),
    )
    .map(([name]) => name);

  const one = kebab(entity);
  const many = pluralKebab(entity);
  const noun = humanize(entity).toLowerCase();
  const nouns = humanize(many).toLowerCase();
  const row = IDENTIFIER.test(entity)
    ? `${ENTITIES_EXPORT}.${entity}.fields`
    : `${ENTITIES_EXPORT}[${quote(entity)}].fields`;
  const rowPermission = `{ key: ${quote(permission)}, entity: ${quote(entity)}, idFrom: 'id' }`;
  const emits = (verb: string, payload: string[]) =>
    `{ entity: ${quote(entity)}, entityIdFrom: 'id', type: ${quote(`${prefix}.${one}-${verb}`)}, schemaVersion: 1, piiClass: 'none', payload: [${payload.map(quote).join(", ")}] }`;
  const recordPayload = ["id", ...stampColumns];

  const createInput =
    `${row}.omit(${keySet(["id", ...stampColumns])})` +
    (nullable.length > 0 ? `.partial(${keySet(nullable)})` : "");
  const updateInput =
    row +
    (stampColumns.length > 0 ? `.omit(${keySet(stampColumns)})` : "") +
    `.partial().required({ id: true })`;

  const names = {
    create: `${prefix}/create-${one}`,
    list: `${prefix}/list-${many}`,
    get: `${prefix}/get-${one}`,
    update: `${prefix}/update-${one}`,
    ...(deletable ? { remove: `${prefix}/delete-${one}` } : {}),
  };
  const entry = (name: string, lines: string[]) =>
    `  ${quote(name)}: {\n${lines.map((l) => `    ${l},`).join("\n")}\n  },`;
  const source = [
    entry(names.create, [
      `summary: ${quote(`Add ${withArticle(noun)}`)}`,
      `permission: ${quote(permission)}`,
      `input: ${createInput}`,
      `output: ${row}`,
      `derive: 'create'`,
      `emits: ${emits("created", recordPayload)}`,
      `http: { method: 'POST', path: ${quote(`/${many}`)} }`,
    ]),
    entry(names.list, [
      `summary: ${quote(`List the ${nouns}`)}`,
      `permission: ${quote(permission)}`,
      `output: ${row}`,
      `paged: { over: { entity: ${quote(entity)}, sortable: [${quote(sortColumn)}], filterable: [] } }`,
      `derive: 'list'`,
      `http: { method: 'GET', path: ${quote(`/${many}`)} }`,
    ]),
    entry(names.get, [
      `summary: ${quote(`Read one ${noun}`)}`,
      `permission: ${quote(permission)}`,
      `input: z.object({ id: z.string() })`,
      `output: ${row}`,
      `derive: 'get'`,
      `http: { method: 'GET', path: ${quote(`/${many}/{id}`)} }`,
    ]),
    entry(names.update, [
      `summary: ${quote(`Change ${withArticle(noun)}`)}`,
      `permission: ${rowPermission}`,
      `concurrency: { over: ${quote(entity)}, idFrom: 'id', summary: ${quote(`Two people changing one ${noun}`)} }`,
      `input: ${updateInput}`,
      `output: ${row}`,
      `derive: 'update'`,
      `emits: ${emits("updated", recordPayload)}`,
      `http: { method: 'PATCH', path: ${quote(`/${many}/{id}`)} }`,
    ]),
    ...(names.remove
      ? [
          entry(names.remove, [
            `summary: ${quote(`Delete ${withArticle(noun)}`)}`,
            `permission: ${rowPermission}`,
            `input: z.object({ id: z.string() })`,
            `output: z.object({ id: z.string(), deleted: z.literal(true) })`,
            `derive: 'delete'`,
            `emits: ${emits("deleted", ["id", "deleted"])}`,
            `http: { method: 'DELETE', path: ${quote(`/${many}/{id}`)} }`,
          ]),
        ]
      : []),
  ].join("\n");
  return { names: Object.values(names), source };
}

/** Index of the brace closing the one at `open`, skipping strings and comments. */
function closingBrace(source: string, open: number): number {
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    const c = source[i];
    if (c === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i);
      if (end < 0) return -1;
      i = end;
    } else if (c === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
    } else if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < source.length && source[j] !== c) {
        if (source[j] === "\\") j++;
        j++;
      }
      i = j;
    } else if (c === "{") {
      depth++;
    } else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * `src/operations.ts` with `entries` (each ending in a comma) added to the
 * start of the `appOperations` object and
 * `z` imported, or null when the file isn't in the shape the starter writes.
 */
export function insertOperations(
  source: string,
  entries: string,
): string | null {
  const declaration = source.indexOf(`export const ${OPERATIONS_EXPORT}`);
  if (declaration < 0) return null;
  const call = /defineOperations\(\s*appEntities\s*,[^)]*\)\s*\(\s*\{/g;
  call.lastIndex = declaration;
  const match = call.exec(source);
  if (!match) return null;
  const open = match.index + match[0].length - 1;
  const close = closingBrace(source, open);
  if (close < 0) return null;

  // First in the object: every entry ends in a comma, so whatever follows
  // (operations, comments) stays valid as it is.
  const inside = source.slice(open + 1, close);
  let next =
    inside.trim() === ""
      ? `${source.slice(0, open + 1)}\n${entries}\n${source.slice(close)}`
      : `${source.slice(0, open + 1)}\n${entries}${source.slice(open + 1)}`;

  const contracts =
    /import\s*\{([^}]*)\}\s*from\s*(['"])@substrat-run\/contracts\2\s*;?/;
  const imported = contracts.exec(next);
  if (!imported) return null;
  const names = imported[1]
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
  if (!names.includes("z")) {
    const line = `import { ${[...names, "z"].join(", ")} } from ${imported[2]}@substrat-run/contracts${imported[2]};`;
    next =
      next.slice(0, imported.index) +
      line +
      next.slice(imported.index + imported[0].length);
  }
  return next;
}

export interface CrudOperationsResult {
  /** The operations Dyad wrote, by name. */
  added: string[];
  /** The entities it wrote them for. */
  entities: string[];
  /** What it left out on purpose, and why. */
  notes: string[];
  /** What it couldn't do, for the agent to do by hand. */
  problems: string[];
}

/**
 * Writes the derived operations of every entity in a starter app that has no
 * operation yet into `src/operations.ts`. Does nothing outside starter apps,
 * or when the model doesn't load (the design check reports that).
 */
export async function addMissingCrudOperations(
  appPath: string,
  signal?: AbortSignal,
): Promise<CrudOperationsResult> {
  const result: CrudOperationsResult = {
    added: [],
    entities: [],
    notes: [],
    problems: [],
  };
  if (!(await isSubstratStarterProject(appPath))) return result;
  const model = await describeModel(appPath, signal);
  if ("error" in model) return result;

  const covered = new Set(model.operations.map((op) => op.entity));
  const missing = Object.keys(model.entities).filter((e) => !covered.has(e));
  if (missing.length === 0) return result;

  const permission = model.permissions?.[0];
  if (!permission) {
    result.problems.push(
      `\`${OPERATIONS_FILE}\` exports no \`APP_PERMISSIONS\`, so Dyad couldn't write the operations of ${missing.map((e) => `\`${e}\``).join(", ")}`,
    );
    return result;
  }
  const prefix = model.operations[0]?.name.split("/")[0] || "app";
  const childrenOf = (parent: string) =>
    Object.entries(model.entities)
      .filter(([, def]) => def.parents?.includes(parent))
      .map(([name]) => name);

  const sources: string[] = [];
  const names: string[] = [];
  for (const entity of missing) {
    const def = model.entities[entity];
    const children = childrenOf(entity);
    const rendered = renderCrudOperations({
      entity,
      fields: def.fields,
      stamps: def.stamps,
      deletable: children.length === 0,
      permission,
      prefix,
    });
    if ("problem" in rendered) {
      result.problems.push(rendered.problem);
      continue;
    }
    sources.push(rendered.source);
    names.push(...rendered.names);
    result.entities.push(entity);
    if (children.length > 0) {
      result.notes.push(
        `\`${entity}\` has no derived delete: ${children.map((c) => `\`${c}\``).join(", ")} rows belong to it, and the platform refuses a delete that would orphan them. Deleting one needs a handler written by hand that also deletes or moves them; write it in the build only if the user asks for it`,
      );
    }
  }
  if (sources.length === 0) return result;

  const file = path.join(appPath, OPERATIONS_FILE);
  const source = await fs.readFile(file, "utf8").catch(() => null);
  const next =
    source === null ? null : insertOperations(source, sources.join("\n"));
  if (next === null) {
    result.problems.push(
      `Dyad couldn't add the derived operations to \`${OPERATIONS_FILE}\`; add these entries to \`${OPERATIONS_EXPORT}\` yourself (and import \`z\` from \`@substrat-run/contracts\`):\n\n\`\`\`ts\n${sources.join("\n")}\n\`\`\``,
    );
    result.entities = [];
    return result;
  }
  await fs.writeFile(file, next);
  result.added.push(...names);
  return result;
}
