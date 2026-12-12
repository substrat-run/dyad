/**
 * The screens Dyad generates from an approved model: for each entity with a
 * derived list, a screen that lists it and, where the model derives them,
 * adds, changes and deletes rows. They are descriptions (`EntityScreenConfig`)
 * rendered by the starter's `app/src/crud.tsx`, calling the typed client.
 */

/** A JSON Schema, as `z.toJSONSchema` writes it; only what Dyad reads. */
export interface JsonSchema {
  type?: string | string[];
  format?: string;
  enum?: unknown[];
  const?: unknown;
  anyOf?: JsonSchema[];
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, JsonSchema>;
  required?: string[];
}

/** What the describe script reads out of the app's model. */
export interface ModelDescription {
  entities: Record<
    string,
    {
      fields: JsonSchema | null;
      stamps: Record<string, string>;
      /** The entities this one's rows belong to (`parents` in the model). */
      parents?: string[];
    }
  >;
  operations: {
    name: string;
    method: string;
    derive: string | null;
    entity: string | null;
    input: JsonSchema | null;
  }[];
  /** `APP_PERMISSIONS` from `src/operations.ts`, when it exports one. */
  permissions?: string[];
}

export type FieldKind =
  | "text"
  | "longtext"
  | "number"
  | "boolean"
  | "date"
  | "datetime"
  | "email"
  | "select";

export interface FieldConfig {
  name: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  nullable?: boolean;
  /** A yes/no stored as 0/1: the form sends 1 or 0, not true or false. */
  numeric?: boolean;
  options?: string[];
  /** The id of a row of this entity, picked from its list. */
  references?: string;
}

const MAX_COLUMNS = 6;
const LONG_TEXT_NAME =
  /(^|_)(body|description|notes?|text|comment|comments|content|details|summary)$/;

/** `created_at` → `Created at`. */
export function humanize(name: string): string {
  const words = name
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_\-/]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** `note` → `Notes`, `category` → `Categories`, `box` → `Boxes`. */
export function pluralTitle(name: string): string {
  const title = humanize(name);
  if (/[^aeiou]y$/i.test(title)) return `${title.slice(0, -1)}ies`;
  if (/(s|x|z|ch|sh)$/i.test(title)) return `${title}es`;
  return `${title}s`;
}

function variants(schema: JsonSchema): JsonSchema[] {
  if (schema.anyOf) return schema.anyOf.flatMap(variants);
  if (Array.isArray(schema.type)) {
    return schema.type.map((type) => ({ ...schema, type }));
  }
  return [schema];
}

/** A form field for one property, or null for a shape a form can't edit. */
export function fieldOf(
  name: string,
  schema: JsonSchema,
  required: boolean,
): FieldConfig | null {
  const all = variants(schema);
  const nullable = all.some((v) => v.type === "null");
  const present = all.filter((v) => v.type !== "null");
  const label = humanize(name);
  const base = { name, label, required, ...(nullable ? { nullable } : {}) };

  const options = present.flatMap((v) =>
    v.enum ? v.enum : v.const !== undefined ? [v.const] : [],
  );
  if (options.length > 0 && options.every((o) => typeof o === "string")) {
    return { ...base, kind: "select", options: options as string[] };
  }
  if (present.length !== 1) return null;
  const [only] = present;
  switch (only.type) {
    case "string":
      if (only.format === "date") return { ...base, kind: "date" };
      if (only.format === "date-time") return { ...base, kind: "datetime" };
      if (only.format === "email") return { ...base, kind: "email" };
      if ((only.maxLength ?? 0) > 200 || LONG_TEXT_NAME.test(name)) {
        return { ...base, kind: "longtext" };
      }
      return { ...base, kind: "text" };
    case "integer":
      if (only.minimum === 0 && only.maximum === 1) {
        return { ...base, kind: "boolean", numeric: true };
      }
      return { ...base, kind: "number" };
    case "number":
      return { ...base, kind: "number" };
    case "boolean":
      return { ...base, kind: "boolean" };
    default:
      return null;
  }
}

function fieldsOf(
  schema: JsonSchema | null,
  { omit = [], optional = false }: { omit?: string[]; optional?: boolean } = {},
): FieldConfig[] {
  const required = new Set(schema?.required ?? []);
  return Object.entries(schema?.properties ?? {})
    .filter(([name]) => !omit.includes(name))
    .map(([name, prop]) => fieldOf(name, prop, !optional && required.has(name)))
    .filter((field): field is FieldConfig => field !== null);
}

/** How a screen loads the rows a reference field picks from. */
export interface Lookup {
  entity: string;
  /** The client method listing them. */
  list: string;
  /** The field shown for a row. */
  label: string;
}

export interface GeneratedScreen {
  entity: string;
  title: string;
  columns: FieldConfig[];
  lookups?: Lookup[];
  list: string;
  create?: { method: string; fields: FieldConfig[] };
  update?: { method: string; fields: FieldConfig[] };
  remove?: string;
}

/** The field that names a row of `entity`: its first text field, else its id. */
function labelOf(model: ModelDescription, entity: string): string {
  const def = model.entities[entity];
  const stamps = Object.keys(def?.stamps ?? {});
  const named = Object.entries(def?.fields?.properties ?? {}).find(
    ([name, schema]) =>
      name !== "id" &&
      !name.endsWith("_id") &&
      !stamps.includes(name) &&
      variants(schema).some((v) => v.type === "string"),
  );
  return named?.[0] ?? "id";
}

/** The screens a model gets: one per entity with a derived list. */
export function screensOf(model: ModelDescription): GeneratedScreen[] {
  const listOf = (entity: string) =>
    model.operations.find((op) => op.entity === entity && op.derive === "list");
  const screens: GeneratedScreen[] = [];
  for (const [entity, def] of Object.entries(model.entities)) {
    const ops = model.operations.filter((op) => op.entity === entity);
    const find = (derive: string) => ops.find((op) => op.derive === derive);
    const list = find("list");
    if (!list) continue;
    const stampColumns = Object.keys(def.stamps);

    // A `<parent>_id` field picks a row of its parent from the parent's list.
    const lookups: Lookup[] = [];
    const references = new Map<string, string>();
    for (const parent of def.parents ?? []) {
      const parentList = listOf(parent);
      if (!parentList || !IDENTIFIER.test(parentList.method)) continue;
      references.set(`${parent}_id`, parent);
      lookups.push({
        entity: parent,
        list: parentList.method,
        label: labelOf(model, parent),
      });
    }
    const linked = (fields: FieldConfig[]) =>
      fields.map((field) => {
        const parent = references.get(field.name);
        if (!parent) return field;
        const { options: _options, numeric: _numeric, ...rest } = field;
        return {
          ...rest,
          label: humanize(parent),
          kind: "select" as const,
          references: parent,
        };
      });

    const columns = linked(
      fieldsOf(def.fields, {
        omit: ["id", ...stampColumns],
        optional: true,
      }),
    ).slice(0, MAX_COLUMNS);
    const create = find("create");
    const update = find("update");
    const remove = find("delete");
    screens.push({
      entity,
      title: pluralTitle(entity),
      columns,
      ...(lookups.length > 0 ? { lookups } : {}),
      list: list.method,
      ...(create
        ? {
            create: {
              method: create.method,
              fields: linked(fieldsOf(create.input, { omit: ["id"] })),
            },
          }
        : {}),
      ...(update
        ? {
            update: {
              method: update.method,
              fields: linked(
                fieldsOf(update.input, { omit: ["id"], optional: true }),
              ),
            },
          }
        : {}),
      ...(remove ? { remove: remove.method } : {}),
    });
  }
  return screens;
}

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

function json(value: unknown, indent: string): string {
  return JSON.stringify(value, null, 2).replace(/\n/g, `\n${indent}`);
}

/** `app/src/screens.generated.tsx` for these screens. */
export function renderGeneratedScreens(screens: GeneratedScreen[]): string {
  const header = `// GENERATED by Dyad from the approved model when the design is approved. Don't edit it:
// the next approval writes it again. Change the screens in ./screens.tsx.
`;
  const usable = screens.filter((s) =>
    [
      s.list,
      s.create?.method,
      s.update?.method,
      s.remove,
      ...(s.lookups ?? []).map((l) => l.list),
    ]
      .filter(Boolean)
      .every((m) => IDENTIFIER.test(m!)),
  );
  if (usable.length === 0) {
    return `${header}import type { EntityScreenConfig } from './crud';

export const generatedScreens: EntityScreenConfig[] = [];
`;
  }
  const entries = usable.map((s) => {
    const lines = [
      `    key: ${JSON.stringify(s.entity)},`,
      `    title: ${JSON.stringify(s.title)},`,
      `    columns: ${json(s.columns, "    ")},`,
      `    list: () => api.${s.list}(),`,
      ...(s.lookups
        ? [
            `    lookups: {`,
            ...s.lookups.map(
              (l) =>
                `      ${JSON.stringify(l.entity)}: async () => (await api.${l.list}()).entries.map((row) => ({ id: row.id, label: String(${IDENTIFIER.test(l.label) ? `row.${l.label}` : `(row as unknown as Record<string, unknown>)[${JSON.stringify(l.label)}]`} ?? row.id) })),`,
            ),
            `    },`,
          ]
        : []),
      `    follow: (next) => api.follow(next),`,
    ];
    if (s.create) {
      lines.push(
        `    createFields: ${json(s.create.fields, "    ")},`,
        `    create: (values) => api.${s.create.method}(values as Input<typeof api.${s.create.method}>),`,
      );
    }
    if (s.update) {
      lines.push(
        `    updateFields: ${json(s.update.fields, "    ")},`,
        `    update: (id, values) => api.${s.update.method}({ ...values, id } as Input<typeof api.${s.update.method}>),`,
      );
    }
    if (s.remove) {
      lines.push(`    remove: (id) => api.${s.remove}({ id }),`);
    }
    return `  {\n${lines.join("\n")}\n  },`;
  });
  return `${header}import { createClient } from './api.generated';
import type { EntityScreenConfig } from './crud';

const api = createClient();
type Input<F extends (input: never) => unknown> = Parameters<F>[0];

export const generatedScreens: EntityScreenConfig[] = [
${entries.join("\n")}
];
`;
}

/**
 * Reads the model the way the CLI does (its own bundler) and prints what
 * `screensOf` needs: the entities' fields as JSON Schema, and each operation's
 * client method, derivation, entity and input.
 */
export const DESCRIBE_MODEL_SCRIPT = `
const [pushUrl, emitUrl, entitiesExport, operationsExports] = process.argv.slice(-4);
const { importBundledAsData } = await import(pushUrl);
const { methodName } = await import(emitUrl);
const m = await importBundledAsData(process.cwd(), "dyad-screens",
  'export * as entitiesModule from "./src/entities.ts"; export * as operationsModule from "./src/operations.ts"; export { z } from "@substrat-run/contracts";\\n');
const z = m.z;
const schema = (s) => { try { return s ? z.toJSONSchema(s) : null; } catch { return null; } };
const entityDefs = m.entitiesModule[entitiesExport] ?? {};
const operations = Object.assign({}, ...JSON.parse(operationsExports).map((name) => m.operationsModule[name] ?? {}));
const ownPrefix = Object.keys(operations)[0]?.split("/")[0] ?? "";
const entities = {};
for (const [name, def] of Object.entries(entityDefs)) {
  entities[name] = { fields: schema(def.fields), stamps: def.stamps ?? {}, parents: Array.isArray(def.parents) ? def.parents : [] };
}
const entityOf = (op) => {
  const emits = Array.isArray(op.emits) ? op.emits[0] : op.emits;
  const named = op.paged?.over?.entity ?? emits?.entity ?? (typeof op.permission === "object" ? op.permission?.entity : undefined);
  if (named) return named;
  for (const [name, def] of Object.entries(entityDefs)) if (def.fields === op.output) return name;
  return null;
};
const out = Object.entries(operations).map(([name, op]) => ({
  name,
  method: methodName(name, ownPrefix),
  derive: typeof op.derive === "string" ? op.derive : null,
  entity: entityOf(op),
  input: schema(op.input),
}));
const permissions = Array.isArray(m.operationsModule.APP_PERMISSIONS) ? m.operationsModule.APP_PERMISSIONS : [];
process.stdout.write(JSON.stringify({ entities, operations: out, permissions }));
`;
