import { describe, expect, it } from "vitest";
import {
  insertOperations,
  kebab,
  pluralKebab,
  renderCrudOperations,
} from "./crud_operations";
import exampleOperationsTs from "./starter/example-operations.ts.txt?raw";
import starterOperationsTs from "./starter/src/operations.ts.txt?raw";

const note = {
  entity: "note",
  fields: {
    type: "object",
    properties: {
      id: { type: "string" },
      title: { type: "string" },
      body: { type: ["string", "null"] },
      pinned: { type: "integer", minimum: 0, maximum: 1 },
      created_at: { type: "string" },
      updated_at: { type: "string" },
    },
    required: ["id", "title", "body", "pinned", "created_at", "updated_at"],
  },
  stamps: { created_at: "createdAt", updated_at: "updatedAt" },
  permission: "app:use",
  prefix: "app",
};

describe("names", () => {
  it("kebab-cases entity names", () => {
    expect(kebab("note")).toBe("note");
    expect(kebab("lineItem")).toBe("line-item");
    expect(kebab("line_item")).toBe("line-item");
  });

  it("pluralises the last word", () => {
    expect(pluralKebab("task")).toBe("tasks");
    expect(pluralKebab("category")).toBe("categories");
    expect(pluralKebab("box")).toBe("boxes");
    expect(pluralKebab("lineItem")).toBe("line-items");
  });
});

describe("renderCrudOperations", () => {
  it("writes exactly the operations the starter's example shows", () => {
    const rendered = renderCrudOperations(note);
    if ("problem" in rendered) throw new Error(rendered.problem);
    expect(rendered.names).toEqual([
      "app/create-note",
      "app/list-notes",
      "app/get-note",
      "app/update-note",
      "app/delete-note",
    ]);
    const body = /\(\{\n([\s\S]*)\n\}\);/.exec(exampleOperationsTs)?.[1];
    expect(rendered.source).toBe(body);
  });

  it("names a non-identifier entity by key and keeps every field required without nulls", () => {
    const rendered = renderCrudOperations({
      entity: "line-item",
      fields: {
        type: "object",
        properties: { id: { type: "string" }, qty: { type: "number" } },
      },
      stamps: {},
      permission: "shop:sell",
      prefix: "shop",
    });
    if ("problem" in rendered) throw new Error(rendered.problem);
    expect(rendered.source).toContain(
      "input: appEntities['line-item'].fields.omit({ id: true }),",
    );
    expect(rendered.source).toContain(
      "input: appEntities['line-item'].fields.partial().required({ id: true }),",
    );
    expect(rendered.source).toContain("sortable: ['id']");
    expect(rendered.source).toContain("'shop/list-line-items'");
    expect(rendered.source).toContain("path: '/line-items/{id}'");
    expect(rendered.source).toContain("key: 'shop:sell', entity: 'line-item'");
  });

  it("leaves out the delete of an entity other rows belong to", () => {
    const rendered = renderCrudOperations({ ...note, deletable: false });
    if ("problem" in rendered) throw new Error(rendered.problem);
    expect(rendered.names).not.toContain("app/delete-note");
    expect(rendered.source).not.toContain("derive: 'delete'");
    expect(rendered.source.trimEnd().endsWith("},")).toBe(true);
  });

  it("refuses an entity without an id", () => {
    expect(
      renderCrudOperations({
        ...note,
        fields: { type: "object", properties: { title: { type: "string" } } },
      }),
    ).toEqual({ problem: expect.stringContaining("has no `id` field") });
  });
});

describe("insertOperations", () => {
  const entries = "  'app/x': {\n    summary: 'X',\n  },";

  it("fills the starter's empty operations and imports z", () => {
    const next = insertOperations(starterOperationsTs, entries);
    expect(next).toContain(
      "import { defineOperations, z } from '@substrat-run/contracts';",
    );
    expect(next).toContain(
      `defineOperations(appEntities, APP_PERMISSIONS)({\n${entries}\n});`,
    );
  });

  it("puts them before existing operations, whatever those end with", () => {
    const source = `import { defineOperations, z } from '@substrat-run/contracts';
export const appOperations = defineOperations(appEntities, APP_PERMISSIONS)({
  'app/y': { summary: 'a } brace' } // not the end }
});
`;
    expect(insertOperations(source, entries))
      .toBe(`import { defineOperations, z } from '@substrat-run/contracts';
export const appOperations = defineOperations(appEntities, APP_PERMISSIONS)({
${entries}
  'app/y': { summary: 'a } brace' } // not the end }
});
`);
  });

  it("gives up on a file not in the starter's shape", () => {
    expect(insertOperations("export const ops = {};", entries)).toBeNull();
    expect(
      insertOperations(
        "export const appOperations = defineOperations(appEntities, P)({});",
        entries,
      ),
    ).toBeNull();
  });
});
