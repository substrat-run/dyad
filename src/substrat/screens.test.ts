import { describe, expect, it } from "vitest";
import {
  fieldOf,
  pluralTitle,
  renderGeneratedScreens,
  screensOf,
  type ModelDescription,
} from "./screens";

/** What the describe script prints for the notes example (abridged). */
const NOTES: ModelDescription = {
  entities: {
    note: {
      fields: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          body: { anyOf: [{ type: "string" }, { type: "null" }] },
          created_at: { type: "string" },
          updated_at: { type: "string" },
        },
        required: ["id", "title", "body", "created_at", "updated_at"],
      },
      stamps: { created_at: "createdAt", updated_at: "updatedAt" },
    },
  },
  operations: [
    {
      name: "app/create-note",
      method: "createNote",
      derive: "create",
      entity: "note",
      input: {
        type: "object",
        properties: {
          title: { type: "string" },
          body: { type: ["string", "null"] },
        },
        required: ["title"],
      },
    },
    {
      name: "app/list-notes",
      method: "listNotes",
      derive: "list",
      entity: "note",
      input: null,
    },
    {
      name: "app/update-note",
      method: "updateNote",
      derive: "update",
      entity: "note",
      input: {
        type: "object",
        properties: {
          id: { type: "string" },
          title: { type: "string" },
          body: { type: ["string", "null"] },
        },
        required: ["id"],
      },
    },
    {
      name: "app/delete-note",
      method: "deleteNote",
      derive: "delete",
      entity: "note",
      input: {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    },
  ],
};

describe("screensOf", () => {
  it("gives each listed entity a screen with what the model derives", () => {
    const [screen, ...rest] = screensOf(NOTES);
    expect(rest).toEqual([]);
    expect(screen).toMatchObject({
      entity: "note",
      title: "Notes",
      list: "listNotes",
      remove: "deleteNote",
    });
    expect(screen.columns.map((c) => c.name)).toEqual(["title", "body"]);
    expect(screen.create).toEqual({
      method: "createNote",
      fields: [
        { name: "title", label: "Title", required: true, kind: "text" },
        {
          name: "body",
          label: "Body",
          required: false,
          nullable: true,
          kind: "longtext",
        },
      ],
    });
    expect(screen.update?.fields.map((f) => [f.name, f.required])).toEqual([
      ["title", false],
      ["body", false],
    ]);
  });

  it("leaves out an entity without a list, and what isn't derived", () => {
    const model: ModelDescription = {
      entities: { ...NOTES.entities, tag: { fields: null, stamps: {} } },
      operations: NOTES.operations
        .filter((op) => op.derive !== "delete")
        .concat({
          name: "app/archive-all",
          method: "archiveAll",
          derive: null,
          entity: "note",
          input: null,
        }),
    };
    const screens = screensOf(model);
    expect(screens.map((s) => s.entity)).toEqual(["note"]);
    expect(screens[0].remove).toBeUndefined();
  });
});

describe("screensOf with a parent", () => {
  const str = { type: "string" };
  const LISTS: ModelDescription = {
    entities: {
      list: {
        fields: {
          type: "object",
          properties: { id: str, name: str, created_at: str },
          required: ["id", "name", "created_at"],
        },
        stamps: { created_at: "createdAt" },
        parents: [],
      },
      task: {
        fields: {
          type: "object",
          properties: { id: str, list_id: str, title: str },
          required: ["id", "list_id", "title"],
        },
        stamps: {},
        parents: ["list"],
      },
    },
    operations: [
      {
        name: "app/list-lists",
        method: "listLists",
        derive: "list",
        entity: "list",
        input: null,
      },
      {
        name: "app/list-tasks",
        method: "listTasks",
        derive: "list",
        entity: "task",
        input: null,
      },
      {
        name: "app/create-task",
        method: "createTask",
        derive: "create",
        entity: "task",
        input: {
          type: "object",
          properties: { list_id: str, title: str },
          required: ["list_id", "title"],
        },
      },
    ],
  };

  it("picks the parent from its list instead of asking for an id", () => {
    const task = screensOf(LISTS).find((s) => s.entity === "task")!;
    expect(task.lookups).toEqual([
      { entity: "list", list: "listLists", label: "name" },
    ]);
    const reference = {
      name: "list_id",
      label: "List",
      kind: "select",
      references: "list",
    };
    expect(task.columns[0]).toEqual({ ...reference, required: false });
    expect(task.create?.fields[0]).toEqual({ ...reference, required: true });
    expect(renderGeneratedScreens([task])).toContain(
      '"list": async () => (await api.listLists()).entries.map((row) => ({ id: row.id, label: String(row.name ?? row.id) })),',
    );
  });
});

describe("fieldOf", () => {
  it("reads an integer limited to 0..1 as a yes/no sent as a number", () => {
    expect(
      fieldOf("done", { type: "integer", minimum: 0, maximum: 1 }, true),
    ).toEqual({
      name: "done",
      label: "Done",
      kind: "boolean",
      numeric: true,
      required: true,
    });
    expect(
      fieldOf("qty", { type: "integer", minimum: 0, maximum: 10 }, true)?.kind,
    ).toBe("number");
  });

  it("picks an input for each kind of value", () => {
    expect(fieldOf("due", { type: "string", format: "date" }, true)?.kind).toBe(
      "date",
    );
    expect(
      fieldOf("at", { type: "string", format: "date-time" }, true)?.kind,
    ).toBe("datetime");
    expect(fieldOf("price", { type: "number" }, true)?.kind).toBe("number");
    expect(fieldOf("count", { type: "integer" }, true)?.kind).toBe("number");
    expect(fieldOf("done", { type: "boolean" }, true)?.kind).toBe("boolean");
    expect(
      fieldOf("state", { type: "string", enum: ["open", "closed"] }, true),
    ).toMatchObject({ kind: "select", options: ["open", "closed"] });
    expect(fieldOf("tags", { type: "array" }, false)).toBeNull();
  });
});

describe("pluralTitle", () => {
  it("names the screen after the entity", () => {
    expect(pluralTitle("note")).toBe("Notes");
    expect(pluralTitle("category")).toBe("Categories");
    expect(pluralTitle("box")).toBe("Boxes");
    expect(pluralTitle("work_order")).toBe("Work orders");
  });
});

describe("renderGeneratedScreens", () => {
  it("calls the typed client's methods", () => {
    const source = renderGeneratedScreens(screensOf(NOTES));
    expect(source).toContain("const api = createClient();");
    expect(source).toContain("list: () => api.listNotes(),");
    expect(source).toContain(
      "create: (values) => api.createNote(values as Input<typeof api.createNote>),",
    );
    expect(source).toContain(
      "update: (id, values) => api.updateNote({ ...values, id } as Input<typeof api.updateNote>),",
    );
    expect(source).toContain("remove: (id) => api.deleteNote({ id }),");
  });

  it("is an empty list without screens, and with no client import", () => {
    const source = renderGeneratedScreens([]);
    expect(source).toContain(
      "export const generatedScreens: EntityScreenConfig[] = [];",
    );
    expect(source).not.toContain("api.generated");
  });

  it("skips a screen whose method isn't a plain name", () => {
    const [screen] = screensOf(NOTES);
    expect(
      renderGeneratedScreens([{ ...screen, list: "list-notes()" }]),
    ).not.toContain("list-notes");
  });
});
