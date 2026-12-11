import { apply, emptyTree, indexTree } from "./model.js";

const historyNames = {
  create_item: "создание", rename_item: "переименование", delete_items: "удаление",
  move_items: "перемещение", import_paths: "импорт"
};
export class ExplorerStore extends EventTarget {
  tree = emptyTree();
  index = new Map();
  revision = null;
  past = [];
  future = [];
  queue = Promise.resolve();
  error = "";

  notify() { this.dispatchEvent(new Event("change")); }
  run(work) {
    const result = this.queue.then(work);
    this.queue = result.catch(() => {});
    return result;
  }
  async read() {
    const response = await fetch("/state", { cache: "no-store" });
    if (!response.ok) throw Error("Не удалось загрузить дерево из Nextbrowser.");
    const { revision, value } = await response.json();
    if (!Number.isSafeInteger(revision) || revision < 0 || value === undefined) throw Error("Некорректный ответ хранилища.");
    if (revision !== this.revision) {
      const tree = value ?? emptyTree();
      this.index = indexTree(tree);
      this.tree = tree;
      this.revision = revision;
      this.past = [];
      this.future = [];
      this.notify();
    }
  }
  refresh() { return this.run(() => this.read()); }
  async change(action, args) {
    return this.run(async () => {
      if (this.revision == null || args.revision !== this.revision) throw Error("Дерево изменилось. Проверьте элементы и повторите действие.");
      const undo = action === "undo", redo = action === "redo";
      const from = undo ? this.past : this.future;
      const step = from.at(-1);
      if ((undo || redo) && !step) throw Error("В истории нет такого действия.");
      const { next, affected } = undo || redo ? { next: step.tree, affected: [] } : apply(this.tree, action, args);
      if (JSON.stringify(next) === JSON.stringify(this.tree)) return { revision: this.revision, affected };
      const response = await fetch("/state", { method: "PUT", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: this.revision, value: next }) });
      if (response.status === 409) {
        await this.read();
        throw Error("Другая панель сохранила изменения. Дерево обновлено. Повторите действие.");
      }
      if (!response.ok) throw Error("Не удалось сохранить изменение в Nextbrowser.");
      const { revision } = await response.json();
      if (revision !== this.revision + 1) throw Error("Проверьте результат сохранения, обновив дерево.");
      const entry = { tree: this.tree, label: undo || redo ? step.label : historyNames[action] };
      if (undo || redo) from.pop();
      else this.future = [];
      const to = undo ? this.future : this.past;
      to.push(entry);
      if (to.length > 40) to.shift();
      this.tree = next;
      this.index = indexTree(next);
      this.revision = revision;
      this.notify();
      return { revision, affected };
    });
  }
}
