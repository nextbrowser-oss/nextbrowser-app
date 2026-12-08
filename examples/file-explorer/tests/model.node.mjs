import test from "node:test";
import assert from "node:assert/strict";
import { emptyTree, apply, indexTree } from "../src/model.js";
import { ExplorerStore } from "../src/store.js";

const fixture = () => apply(emptyTree(), "import_paths", { parent: null, entries: [
  { path: "src/lib/a.js", kind: "file", size: 12 }, { path: "src/b.js", kind: "file", size: 0 },
  { path: "out", kind: "folder" }, { path: "README.md", kind: "file" }
] }).next;

test("group move keeps original order, nested selections and empty folders", () => {
  const tree = fixture();
  const [src, out, readme] = tree.roots;
  const args = { ids: [readme.id, src.children[0].id, src.id], target: out.id, position: "inside" };
  const after = apply(tree, "move_items", args).next;
  assert.deepEqual(after.roots[0].children, [src, readme]);
  assert.equal(tree.roots.length, 3);
  assert.deepEqual(apply(after, "move_items", { ids: [readme.id], target: out.id, position: "before" }).next.roots.map(f => f.name), ["README.md", "out"]);
});
test("rejects a group cycle, name collisions, missing IDs and file destinations atomically", () => {
  const tree = fixture();
  const [src, out, file] = tree.roots;
  for (const target of [src.children[0].id, file.id, "missing"]) {
    assert.throws(() => apply(tree, "move_items", { ids: [src.id, out.id], target, position: "inside" }));
  }
  assert.throws(() => apply(tree, "rename_item", { id: src.id, name: "OUT" }), /именем/);
  assert.throws(() => apply(tree, "delete_items", { ids: [src.id], confirm: false }));
  assert.throws(() => apply(tree, "import_paths", { parent: null, entries: [{ path: "../x", kind: "file" }] }));
  assert.equal(indexTree(tree).size, 6);
});
test("failed saves and concurrent writers cannot corrupt undo or overwrite the latest tree", async t => {
  let revision = 0, value = null, status = 200;
  t.mock.method(globalThis, "fetch", async (_, opts = {}) => {
    if (opts.method !== "PUT") return Response.json({ revision, value });
    const req = JSON.parse(opts.body);
    if (req.revision !== revision) return new Response(null, { status: 409 });
    if (status !== 200) return new Response(null, { status });
    value = req.value;
    return Response.json({ revision: ++revision });
  });
  const store = new ExplorerStore();
  await store.refresh();
  const create = name => store.change("create_item", { revision: store.revision, parent: null, name, kind: "folder" });
  await create("A");
  await store.change("undo", { revision: 1 });
  assert.equal(store.tree.roots.length, 0);
  status = 500;
  await assert.rejects(store.change("redo", { revision: 2 }));
  assert.equal(store.future.length, 1);
  status = 200;
  await store.change("redo", { revision: 2 });
  assert.equal(store.tree.roots[0].name, "A");
  await store.change("undo", { revision: 3 });
  await create("B");
  assert.equal(store.future.length, 0);
  value = fixture(); revision++;
  await assert.rejects(create("stale"), /обновлено/);
  assert.deepEqual(store.tree, value);
  assert.equal(store.past.length, 0);
});
