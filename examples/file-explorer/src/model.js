export const STATE_BYTES = 128 * 1024;
export const emptyTree = () => ({ format: 1, roots: [] });
const fail = message => { throw Error(message); };
const folded = name => name.normalize("NFC").toLowerCase();
const sizeOf = value => new TextEncoder().encode(JSON.stringify(value)).length;

function validName(name) {
  if (typeof name !== "string" || !name.trim() || name.length > 255 ||
      /[\\/\0]/.test(name) || name === "." || name === "..") {
    fail("Введите имя длиной до 255 символов без разделителей пути.");
  }
  return name;
}

export function indexTree(tree) {
  if (tree?.format !== 1 || !Array.isArray(tree.roots)) fail("Не удалось прочитать формат дерева.");
  const index = new Map();
  function visit(items, parent, depth) {
    if (depth > 200) fail("Глубина дерева превышает 200 уровней.");
    const siblings = new Set();
    for (const item of items) {
      const key = folded(validName(item?.name));
      if (siblings.has(key)) fail("В этой папке уже есть элемент с таким именем.");
      siblings.add(key);
      if (typeof item.id !== "string" || !item.id || index.has(item.id)) fail("Некорректный ID элемента.");
      index.set(item.id, { item, parent, siblings: items });
      if (Object.hasOwn(item, "children")) {
        if (!Array.isArray(item.children)) fail("Не удалось прочитать папку.");
        visit(item.children, item.id, depth + 1);
      } else if (item.size != null && (!Number.isSafeInteger(item.size) || item.size < 0)) {
        fail("Некорректный размер файла.");
      }
    }
  }
  visit(tree.roots, null, 1);
  return index;
}

function lookup(index, id) {
  return index.get(id) ?? fail("Элемент больше не существует. Обновите список.");
}
function childrenOf(tree, index, id) {
  if (id === null) return tree.roots;
  return lookup(index, id).item.children ?? fail("Назначением должна быть папка.");
}

export function pathParts(index, id) {
  const parts = [];
  while (id != null) {
    const entry = lookup(index, id);
    parts.unshift(entry.item.name);
    id = entry.parent;
  }
  return parts;
}

// Return top-level members in their original tree order, even for a reversed selection.
function selectionRoots(index, ids) {
  if (!Array.isArray(ids) || !ids.length) fail("Выберите хотя бы один элемент.");
  const chosen = new Set(ids);
  for (const id of chosen) lookup(index, id);
  return [...index.values()].filter(({ item, parent }) => {
    if (!chosen.has(item.id)) return false;
    while (parent !== null) {
      if (chosen.has(parent)) return false;
      parent = index.get(parent).parent;
    }
    return true;
  });
}

export function planMove(tree, index, ids, target, position) {
  const sources = selectionRoots(index, ids);
  const moving = new Set(sources.map(({ item }) => item.id));
  const dest = target == null ? null : lookup(index, target);
  if (!["inside", "before", "after"].includes(position) || (!dest && position !== "inside")) fail("Недопустимая позиция.");
  let ancestor = target;
  while (ancestor != null) {
    if (moving.has(ancestor)) fail("Нельзя перенести папку в себя или потомка.");
    ancestor = index.get(ancestor).parent;
  }
  const parent = position === "inside" ? target : dest.parent;
  const siblings = childrenOf(tree, index, parent);
  const names = new Set(siblings.filter(item => !moving.has(item.id)).map(item => folded(item.name)));
  for (const { item } of sources) {
    const key = folded(item.name);
    if (names.has(key)) fail("В папке назначения совпадают имена элементов.");
    names.add(key);
  }
  return { sources, siblings, parent, anchor: dest?.item };
}

const makeItem = (name, folder, size) => ({
  id: crypto.randomUUID(), name: validName(name), ...(folder ? { children: [] } : size == null ? {} : { size })
});

function importPaths(destination, entries) {
  if (!Array.isArray(entries) || !entries.length) fail("В списке нет файлов или папок.");
  const imported = [];
  const paths = new Map();
  for (const { path, kind, size } of entries) {
    if (typeof path !== "string" || !["file", "folder"].includes(kind)) fail("Проверьте путь и тип элемента.");
    const parts = path.split("/");
    if (parts.length > 200) fail("Слишком длинная цепочка вложенных папок.");
    let items = imported, prefix = "";
    for (const [i, name] of parts.entries()) {
      validName(name);
      prefix += "/" + name;
      const folder = i < parts.length - 1 || kind === "folder";
      let item = paths.get(prefix);
      if (!item) {
        item = makeItem(name, folder, folder ? undefined : size);
        items.push(item);
        paths.set(prefix, item);
        // Even the shortest persisted record occupies over 50 bytes.
        if (paths.size > STATE_BYTES / 50) fail("Папка превышает лимит хранилища. Выберите подпапку.");
      } else if (!folder || !item.children) fail("В импортируемой структуре совпадают пути.");
      items = item.children;
    }
  }
  destination.push(...imported);
  return imported.map(item => item.id);
}

// Every command edits a private copy. A failed validation cannot partially modify the live tree.
export function apply(tree, action, args) {
  const next = structuredClone(tree);
  const index = indexTree(next);
  let affected = [];
  switch (action) {
    case "create_item": {
      if (!["file", "folder"].includes(args.kind)) fail("Выберите тип элемента.");
      const item = makeItem(args.name, args.kind === "folder");
      childrenOf(next, index, args.parent).push(item);
      affected = [item.id];
      break;
    }
    case "rename_item":
      lookup(index, args.id).item.name = validName(args.name);
      affected = [args.id];
      break;
    case "delete_items":
      if (args.confirm !== true) fail("Подтвердите удаление из дерева.");
      for (const { item, siblings } of selectionRoots(index, args.ids)) siblings.splice(siblings.indexOf(item), 1);
      break;
    case "move_items": {
      const { sources, siblings, anchor } = planMove(next, index, args.ids, args.target, args.position);
      for (const source of sources) source.siblings.splice(source.siblings.indexOf(source.item), 1);
      const at = args.position === "inside" ? siblings.length : siblings.indexOf(anchor) + Number(args.position === "after");
      siblings.splice(at, 0, ...sources.map(source => source.item));
      affected = sources.map(source => source.item.id);
      break;
    }
    case "import_paths":
      affected = importPaths(childrenOf(next, index, args.parent), args.entries);
      break;
    default: fail("Неизвестная операция.");
  }
  indexTree(next);
  if (sizeOf(next) > STATE_BYTES) fail("Дерево превышает лимит 128 КиБ. Выберите меньшую папку.");
  return { next, affected };
}
