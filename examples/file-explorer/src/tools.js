const str = { type: "string", minLength: 1 };
const nullableId = { type: ["string", "null"] };
const ids = { type: "array", items: str, minItems: 1, uniqueItems: true };
const nat = { type: "integer", minimum: 0 };
const kind = { type: "string", enum: ["folder", "file"] };
const object = (properties, required = Object.keys(properties)) => ({
  type: "object", properties, required, additionalProperties: false
});
const mutation = properties => object({ ...properties, revision: nat });
const entry = object({ path: str, kind, size: nat }, ["path", "kind"]);
export const tools = {
  list_items: ["List direct children of parent (null for root), or search the entire tree by name with query. Returns IDs, parent IDs, revision and a paging offset.",
    object({ parent: nullableId, query: { type: "string" }, offset: nat }, [])],
  get_item: ["Read an item's name, type, size or child count and parent ID. Follow parent IDs to reconstruct its path.", object({ id: str })],
  get_history: ["Read the current revision and the available undo and redo actions in this panel.", object({})],
  create_item: ["Add a named file or folder to the saved tree. Use parent null for the root.", mutation({ parent: nullableId, name: str, kind })],
  rename_item: ["Rename one item in the saved tree.", mutation({ id: str, name: str })],
  move_items: ["Move the selected items together. Use inside with a folder or null for root, or before/after with a sibling ID.", mutation({
    ids, target: nullableId, position: { type: "string", enum: ["before", "after", "inside"] }
  })],
  delete_items: ["Remove items and their descendants from the saved tree. Requires confirmation.", mutation({ ids, confirm: { type: "boolean", const: true } })],
  import_paths: ["Import relative file and folder paths using / separators into the saved tree in one undoable action. Supply metadata only. Explicit folder entries preserve empty directories.", mutation({
    parent: nullableId, entries: { type: "array", minItems: 1, items: entry }
  })],
  undo: ["Undo the last saved change in this panel.", mutation({})],
  redo: ["Reapply the last undone change in this panel.", mutation({})]
};

function validate(schema, value, field = "input") {
  const type = value === null ? "null" : Array.isArray(value) ? "array" : typeof value;
  const types = [].concat(schema.type);
  if (!(types.includes(type) || (types.includes("integer") && Number.isSafeInteger(value))) ||
      (schema.enum && !schema.enum.includes(value)) || (Object.hasOwn(schema, "const") && schema.const !== value) ||
      (schema.minimum != null && value < schema.minimum) || (schema.minLength && !value.length)) {
    throw Error("Проверьте значение " + field + ".");
  }
  if (type === "object") {
    if (Object.keys(value).some(key => !Object.hasOwn(schema.properties, key)) ||
        schema.required.some(key => !Object.hasOwn(value, key))) throw Error("Проверьте поля " + field + ".");
    for (const [key, child] of Object.entries(value)) validate(schema.properties[key], child, key);
  }
  if (type === "array") {
    if (value.length < schema.minItems || (schema.uniqueItems && new Set(value).size !== value.length)) throw Error("Проверьте список " + field + ".");
    for (const child of value) validate(schema.items, child, field);
  }
}
const describe = ({ item, parent }) => ({
  id: item.id, name: item.name, parent, kind: item.children ? "folder" : "file",
  ...(item.children ? { children: item.children.length } : { size: item.size ?? null })
});
export function register(store) {
  for (const [name, [description, inputSchema]] of Object.entries(tools)) {
    document.modelContext?.registerTool({ name, description, inputSchema, execute: async input => {
      try {
        validate(inputSchema, input);
        await store.refresh();
        let value;
        if (name === "list_items") {
          const { query = "", parent = null, offset = 0 } = input;
          if (parent !== null && !store.index.get(parent)?.item.children) throw Error("Папка не найдена.");
          const needle = query.trim().toLowerCase();
          const matches = [...store.index.values()].filter(row => needle ? row.item.name.toLowerCase().includes(needle) : row.parent === parent);
          const page = matches.slice(offset, offset + 8);
          value = { revision: store.revision, total: matches.length, items: page.map(describe),
            next_offset: offset + page.length < matches.length ? offset + page.length : null };
        } else if (name === "get_item") {
          const row = store.index.get(input.id);
          if (!row) throw Error("Элемент не найден.");
          value = { revision: store.revision, ...describe(row) };
        } else if (name === "get_history") {
          value = { revision: store.revision, undo: store.past.at(-1)?.label ?? null, redo: store.future.at(-1)?.label ?? null };
        } else {
          const result = await store.change(name, input);
          value = { revision: result.revision, count: result.affected.length, ids: result.affected.slice(0, 32) };
        }
        return { ok: true, value };
      } catch (error) { return { ok: false, error: error.message }; }
    } });
  }
}
