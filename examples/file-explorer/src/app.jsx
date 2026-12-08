import { render } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { Tree, TREE_MIME } from "../vendor/tree/Tree";
import { ExplorerStore } from "./store.js";
import { pathParts, planMove } from "./model.js";
import { fromDropped, fromHandle } from "./import.js";
import { Icon, fileIcon } from "./icons.jsx";
import { register } from "./tools.js";
import "./style.css";

const store = new ExplorerStore();
const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
register(store);

function IconButton({ icon, tip, disabled, onClick }) {
  return <span class="tip" data-tip={tip} title={tip}><button type="button" aria-label={tip} disabled={disabled} onClick={onClick}>
    <Icon name={icon} /></button></span>;
}
function formatSize(bytes) {
  if (bytes == null) return "Не указан";
  if (bytes < 1024) return bytes + " Б";
  const exp = Math.min(4, Math.floor(Math.log(bytes) / Math.log(1024)));
  return (bytes / 1024 ** exp).toLocaleString("ru", { maximumFractionDigits: 1 }) + " " + ["Б", "КиБ", "МиБ", "ГиБ", "ТиБ"][exp];
}
function App() {
  const [, redraw] = useState(0);
  const [selected, select] = useState([]);
  const [expanded, expand] = useState([]);
  const [query, search] = useState("");
  const [message, report] = useState("");
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [rootHover, setRootHover] = useState(false);
  const searchBox = useRef(null), picker = useRef(null), modal = useRef(null), input = useRef(null);
  const importRevision = useRef(null);
  const { tree, index, revision } = store;
  const ready = revision !== null && !busy;
  const selection = selected.filter(id => index.has(id));
  const single = selection.length === 1 ? index.get(selection[0]) : null;
  const currentParent = single ? (single.item.children ? single.item.id : single.parent) : null;
  const rowIds = id => selection.includes(id) ? selection : [id];
  const nodes = useMemo(() => {
    function branch(items) {
      return items.map(item => {
        const glyph = item.children ? "folder" : fileIcon(item.name);
        return { id: item.id, label: item.name, data: item,
          icon: <span class={"glyph " + glyph}><Icon name={glyph} size={17}/></span>,
          meta: item.children ? <span class="child-count">{item.children.length}</span> : null,
          ...(item.children ? { children: branch(item.children) } : {}) };
      });
    }
    return branch(tree.roots);
  }, [tree]);
  const sync = () => store.refresh().catch(error => report(error.message));
  useEffect(() => {
    const draw = () => redraw(n => n + 1);
    store.addEventListener("change", draw);
    sync();
    const tick = setInterval(() => { if (!document.hidden) sync(); }, 6000);
    window.addEventListener("focus", sync);
    return () => { store.removeEventListener("change", draw); clearInterval(tick); window.removeEventListener("focus", sync); };
  }, []);
  useEffect(() => {
    if (dialog && !modal.current.open) {
      modal.current.showModal();
      if (input.current?.select) input.current.select();
    }
  }, [dialog]);
  async function change(name, args, parent, at = revision) {
    try {
      const result = await store.change(name, { ...args, revision: at });
      report("");
      if (result.affected.length) {
        select(result.affected);
        const opening = new Set();
        for (let id = parent; id != null; id = store.index.get(id)?.parent) opening.add(id);
        if (name === "import_paths") result.affected.forEach(id => opening.add(id));
        if (opening.size) expand(prev => [...new Set([...prev, ...opening])]);
      } else if (name === "delete_items") select([]);
      return true;
    } catch (error) { report(error.message); return false; }
  }
  const openDialog = data => { report(""); setDialog({ revision, ...data }); };
  const close = () => { modal.current?.close(); setDialog(null); };
  const history = redo => change(redo ? "redo" : "undo", {});
  const create = (kind, parent = currentParent) => openDialog({ type: "create", kind, parent });
  const remove = ids => openDialog({ type: "delete", ids });
  const canMove = (ids, target, position) => {
    try { planMove(tree, index, ids, target, position); return true; } catch { return false; }
  };
  function move(ids, target, position, at = revision) {
    return change("move_items", { ids, target, position }, position === "inside" ? target : index.get(target)?.parent, at);
  }
  async function importEntries(read, at) {
    setBusy(true);
    try {
      const entries = await read();
      if (!entries.length) throw Error("Папка пуста. Перетащите её из Проводника, чтобы импортировать саму папку.");
      if (await change("import_paths", { parent: null, entries }, null, at)) search("");
    } catch (error) { if (error.name !== "AbortError") report(error.message); }
    finally { setBusy(false); }
  }
  async function chooseFolder() {
    importRevision.current = revision;
    if (window.showDirectoryPicker) {
      try {
        const handle = await window.showDirectoryPicker({ mode: "read" });
        await importEntries(() => fromHandle(handle), importRevision.current);
        return;
      } catch (error) {
        if (error.name === "AbortError") return;
        if (!["NotAllowedError", "SecurityError", "NotSupportedError"].includes(error.name)) { report(error.message); return; }
      }
    }
    picker.current.click();
  }
  const selectFileList = e => {
    const files = Array.from(e.currentTarget.files);
    e.currentTarget.value = "";
    importEntries(() => files.map(file => ({ path: file.webkitRelativePath || file.name, kind: "file", size: file.size })), importRevision.current ?? revision);
  };
  const external = event => event.dataTransfer.types.includes("Files");
  function externalDrop(event) {
    if (!external(event)) return;
    event.preventDefault(); event.stopPropagation(); setRootHover(false);
    if (!ready) return;
    const entries = [...event.dataTransfer.items].map(item => item.webkitGetAsEntry?.()).filter(Boolean);
    const files = [...event.dataTransfer.files];
    importEntries(() => entries.length ? fromDropped(entries) : files.map(file => ({ path: file.name, kind: "file", size: file.size })), revision);
  }
  useEffect(() => {
    function keys(e) {
      if (e.defaultPrevented || e.isComposing || e.altKey || dialog || !ready) return;
      const cmd = e.ctrlKey || e.metaKey;
      if (cmd && e.code === "KeyF") { e.preventDefault(); searchBox.current.focus(); searchBox.current.select(); return; }
      if (e.target.closest?.("input,textarea,select,[contenteditable=true]")) return;
      if (cmd && (e.code === "KeyZ" || e.code === "KeyY")) {
        e.preventDefault();
        const redo = e.code === "KeyY" || e.shiftKey;
        if ((redo ? store.future : store.past).length) history(redo);
      } else if (e.key === "Delete" && selection.length) { e.preventDefault(); remove(selection); }
    }
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });
  const menu = (node, controls) => {
    const ids = rowIds(node.id);
    const parent = node.data.children ? node.id : index.get(node.id)?.parent;
    return [
      { id: "folder", label: "Создать папку", icon: <Icon name="plusFolder"/>, onSelect: () => create("folder", parent) },
      { id: "file", label: "Создать файл", icon: <Icon name="plusFile"/>, onSelect: () => create("file", parent) },
      { id: "divider", separator: true },
      { id: "rename", label: "Переименовать", shortcut: "F2", icon: <Icon name="rename"/>, isDisabled: ids.length > 1,
        onSelect: () => { select([node.id]); controls.startRename(node.id); } },
      { id: "move", label: "Переместить…", icon: <Icon name="move"/>, onSelect: () => openDialog({ type: "move", ids }) },
      { id: "delete", label: ids.length > 1 ? "Удалить выбранные (" + ids.length + ")" : "Удалить", shortcut: "Del",
        icon: <Icon name="trash"/>, danger: true, onSelect: () => remove(ids) }
    ];
  };
  async function submit(e) {
    e.preventDefault();
    const d = dialog;
    const value = input.current?.value;
    let saved;
    if (d.type === "create") saved = await change("create_item", { parent: d.parent, kind: d.kind, name: value.trim() }, d.parent, d.revision);
    if (d.type === "delete") saved = await change("delete_items", { ids: d.ids, confirm: true }, null, d.revision);
    if (d.type === "move") saved = await move(d.ids, value || null, "inside", d.revision);
    if (saved) close();
  }
  const undoLabel = "Отменить" + (store.past.length ? " " + store.past.at(-1).label : "") + " (" + mod + "+Z)";
  const redoLabel = "Повторить" + (store.future.length ? " " + store.future.at(-1).label : "") + " (" + mod + "+Shift+Z" + (mod === "Ctrl" ? " / Ctrl+Y" : "") + ")";
  const folderCount = [...index.values()].filter(entry => entry.item.children).length;
  const messageBar = message && <div class="notice" role="alert">{message}<button aria-label="Закрыть сообщение" onClick={() => report("")}><Icon name="close" size={14}/></button></div>;
  return <main onDropCapture={externalDrop} onDragOverCapture={e => { if (external(e)) e.preventDefault(); }}>
    <header><div class="brand"><span class="brand-icon"><Icon name="explorer" size={23}/></span><h1>Проводник</h1></div>
      <button class="import" disabled={!ready} onClick={chooseFolder}><Icon name="import" size={16}/>Импорт папки</button>
      <input hidden ref={picker} type="file" webkitdirectory={true} multiple onChange={selectFileList}/></header>
    <div class="search-line"><Icon name="search" size={17}/><input type="search" ref={searchBox} aria-label="Поиск по имени" placeholder="Поиск файлов и папок"
      value={query} onInput={e => { search(e.currentTarget.value); select([]); }} onKeyDown={e => { if (e.key === "Escape") search(""); }}/>
      {query ? <button aria-label="Очистить поиск" onClick={() => { search(""); searchBox.current.focus(); }}><Icon name="close" size={15}/></button> : <kbd>{mod} F</kbd>}</div>
    <div class="toolbar" role="toolbar" aria-label="Действия с деревом">
      <IconButton icon="undo" tip={undoLabel} disabled={!ready || !store.past.length} onClick={() => history(false)}/>
      <IconButton icon="redo" tip={redoLabel} disabled={!ready || !store.future.length} onClick={() => history(true)}/>
      <i/><IconButton icon="plusFolder" tip="Создать папку" disabled={!ready} onClick={() => create("folder")}/>
      <IconButton icon="plusFile" tip="Создать файл" disabled={!ready} onClick={() => create("file")}/>
      <span class="spacer"/><IconButton icon="collapse" tip="Свернуть все папки" disabled={!expanded.length || Boolean(query)} onClick={() => expand([])}/>
    </div>
    {!dialog && messageBar}
    <section class="workspace"><div class="browser-pane">
      <div class={"root-bar" + (rootHover ? " over" : "")} title="Перетащите сюда элементы, чтобы переместить их в корень"
        onDragOver={e => { if (e.dataTransfer.types.includes(TREE_MIME)) { e.preventDefault(); setRootHover(true); } }}
        onDragLeave={() => setRootHover(false)} onDrop={e => { setRootHover(false); const id = e.dataTransfer.getData(TREE_MIME);
          if (id && index.has(id)) { e.preventDefault(); move(rowIds(id), null, "inside"); } }}>
        <Icon name="tree" size={15}/><button onClick={() => select([])}>Мои файлы</button><span class="rule"/></div>
      <div class="tree-panel" onContextMenuCapture={e => { const id = e.target.closest("[data-node-id]")?.dataset.nodeId;
        if (id && !selection.includes(id)) select([id]); }}>
      {nodes.length > 0 ? <Tree label="Файлы и папки" nodes={nodes} selectedIds={selection} onSelectionChange={select} query={query} allowDropDuringSearch
        expandedIds={expanded} onExpandedChange={expand} emptyText="Совпадений нет" renderSwitcher={open => <Icon name={open ? "down" : "right"} size={13}/>}
        onActivate={node => { if (node.data.children) expand(prev => prev.includes(node.id) ? prev.filter(id => id !== node.id) : [...prev, node.id]); }}
        menuItems={menu} onRename={(node, name) => change("rename_item", { id: node.id, name })}
        canDrop={e => canMove(rowIds(e.dragId), e.targetId, e.position)} onDrop={e => move(rowIds(e.dragId), e.targetId, e.position)}/>
        : <div class="empty"><span class="empty-mark"><Icon name="tree" size={29}/></span><h2>{revision == null ? "Загрузка дерева…" : "Добавьте первую папку"}</h2>
          {revision != null && <p>Перетащите папку из Проводника или выберите её через «Импорт папки». Здесь сохранятся имена и вложенность.</p>}</div>}
      </div>
    </div>{single && <aside><h2>Сведения</h2><span class={"detail-icon glyph " + (single.item.children ? "folder" : "file")}><Icon name={single.item.children ? "folder" : fileIcon(single.item.name)} size={27}/></span>
      <h3>{single.item.name}</h3><dl><dt>Тип</dt><dd>{single.item.children ? "Папка" : "Файл"}</dd><dt>Путь в дереве</dt><dd>{pathParts(index, single.item.id).join(" / ")}</dd>
      <dt>{single.item.children ? "Элементов внутри" : "Размер"}</dt><dd>{single.item.children ? single.item.children.length : formatSize(single.item.size)}</dd></dl></aside>}</section>
    <footer><span>{busy ? "Импорт…" : selection.length ? "Выбрано: " + selection.length : "Папок: " + folderCount + " · Файлов: " + (index.size - folderCount)}</span>
      <span title="Изменения сохраняются в дереве миниаппа">Локальное дерево</span></footer>
    {dialog && <dialog ref={modal} onCancel={close}><form onSubmit={submit}>
      <h2>{dialog.type === "create" ? (dialog.kind === "folder" ? "Новая папка" : "Новый файл") : dialog.type === "move" ? "Переместить в папку" : "Удалить из дерева?"}</h2>
      {dialog.type === "create" && <label>Имя<input autoFocus ref={input} required maxLength={255} defaultValue={dialog.kind === "folder" ? "Новая папка" : "Новый файл.txt"}/></label>}
      {dialog.type === "move" && <label>Назначение<select ref={input}>
        {canMove(dialog.ids, null, "inside") && <option value="">Мои файлы</option>}
        {[...index.values()].filter(row => row.item.children && canMove(dialog.ids, row.item.id, "inside")).map(({ item }) =>
          <option key={item.id} value={item.id}>{pathParts(index, item.id).join(" / ")}</option>)}</select></label>}
      {dialog.type === "delete" && <p>{dialog.ids.length === 1 ? "«" + (index.get(dialog.ids[0])?.item.name ?? "") + "»" : "Выбрано элементов: " + dialog.ids.length}. Вложенные элементы также будут удалены. Удаление можно отменить.</p>}
      {messageBar}<div class="dialog-actions"><button type="button" onClick={close}>Отмена</button><button class="primary" type="submit">
        {dialog.type === "create" ? "Создать" : dialog.type === "move" ? "Переместить" : "Удалить"}</button></div>
    </form></dialog>}
  </main>;
}
render(<App/>, document.getElementById("app"));
