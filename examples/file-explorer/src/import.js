// Only paths and byte counts enter the model. File contents are never read.
const LIMIT = 2622;
function add(entries, path, kind, size) {
  if (entries.length >= LIMIT) throw Error("Папка слишком велика. Выберите одну из подпапок.");
  entries.push({ path, kind, ...(size == null ? {} : { size }) });
}

export async function fromHandle(root) {
  const entries = [];
  async function visit(handle, path) {
    if (handle.kind === "file") {
      add(entries, path, "file", (await handle.getFile()).size);
      return;
    }
    add(entries, path, "folder");
    for await (const child of handle.values()) await visit(child, path + "/" + child.name);
  }
  await visit(root, root.name);
  return entries;
}

export async function fromDropped(roots) {
  const entries = [];
  async function visit(entry, path) {
    if (entry.isFile) {
      const file = await new Promise((ok, fail) => entry.file(ok, fail));
      add(entries, path, "file", file.size);
      return;
    }
    add(entries, path, "folder");
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail));
      if (!batch.length) break;
      for (const child of batch) await visit(child, path + "/" + child.name);
    }
  }
  for (const root of roots) await visit(root, root.name);
  return entries;
}
