import { build } from "esbuild";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { tools } from "./src/tools.js";

process.chdir(fileURLToPath(new URL(".", import.meta.url)));
const { outputFiles } = await build({
  entryPoints: ["src/app.jsx"], outfile: "app.js", bundle: true, write: false,
  jsx: "automatic", jsxImportSource: "preact", minify: true, target: "chrome120",
  alias: { react: "preact/compat", "react-dom": "preact/compat" }
});
const licenseFiles = ["vendor/tree/LICENSE", "node_modules/preact/LICENSE"];
const licenses = await Promise.all(licenseFiles.map(path => readFile(path, "utf8")));
const js = outputFiles.find(f => f.path.endsWith(".js")).text.replace(/<\/script/gi, "<\\/script");
const css = outputFiles.find(f => f.path.endsWith(".css")).text;
const html = '<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Проводник</title><style>' +
  css + '</style><body><div id="app"></div><script>/*\nFractalUI Tree and Preact licenses\n' + licenses.join("\n") + '\n*/\n' + js + '</script></body></html>';
const pkg = {
  apiVersion: 2, id: "file-explorer", name: "Проводник", icon: "list", version: "1.0.0", permissions: ["storage"],
  description: "Импорт структуры папок, поиск и редактирование локального дерева файлов с историей действий.",
  skill: "Use list_items (parent null for root, or query) and get_item for IDs and revision. Pass the latest revision to mutations. import_paths accepts names and hierarchy, never file contents. move_items accepts multiple IDs. Confirm delete_items. Inspect get_history before undo or redo. All changes are local to the app's saved tree.",
  tools: Object.keys(tools), html
};
const raw = JSON.stringify(pkg);
if (Buffer.byteLength(raw) > 256 * 1024) throw Error("Package exceeds the Nextbrowser v2 limit.");
await writeFile("file-explorer.nbmini.json", raw);
console.log("file-explorer.nbmini.json · " + Buffer.byteLength(raw) + " bytes · " + pkg.tools.length + " tools");
