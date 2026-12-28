const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CAMOUFOX_FETCH_PROGRESS_SCRIPT, camoufoxProgressReader, stripCamoufoxProgress } = require("./camoufox-progress.cjs");
const prefix = "NBC_CAMOUFOX_PROGRESS ";

test("progress records do not obscure a real download failure", () => {
  assert.equal(stripCamoufoxProgress(prefix + '{"phase":"downloading"}\nNetwork timeout\n'), "Network timeout\n");
});

test("progress accepts split records and reports real bytes, with indeterminate fallback", () => {
  const updates = [];
  const read = camoufoxProgressReader((update) => updates.push(update));
  const first = prefix + JSON.stringify({ phase: "downloading", receivedBytes: 25, totalBytes: 100 }) + "\n";
  read(first.slice(0, 13)); read(first.slice(13));
  read(prefix + JSON.stringify({ phase: "downloading", receivedBytes: 10, totalBytes: 0 }) + "\n");
  read(prefix + JSON.stringify({ phase: "installing" }) + "\n");
  assert.deepEqual(updates.map((update) => update.percent), [25, undefined, undefined]);
  assert.equal(updates[0].receivedBytes, 25);
  assert.equal(updates[0].totalBytes, 100);
  assert.equal(updates[2].phase, "installing");
  assert.equal(updates[2].receivedBytes, undefined);
});

test("progress preserves download kind and allows cancellation only during downloads", () => {
  const updates = [];
  const read = camoufoxProgressReader((update) => updates.push(update));
  read(prefix + JSON.stringify({ phase: "downloading", item: "geoip", receivedBytes: 40, totalBytes: 80, canCancel: true }) + "\n");
  read(prefix + JSON.stringify({ phase: "installing", item: "geoip", canCancel: true }) + "\n");
  assert.equal(updates[0].item, "geoip");
  assert.equal(updates[0].canCancel, true);
  assert.equal(updates[1].canCancel, false);
});

test("unrelated output and malformed or unbounded data do not become progress", () => {
  const updates = [];
  const read = camoufoxProgressReader((update) => updates.push(update));
  read("Package installed\n" + prefix + "null\n" + prefix + "bad json\n" + prefix + JSON.stringify({ phase: "secret", percent: 99 }) + "\n");
  read(prefix + JSON.stringify({ phase: "downloading", receivedBytes: -1, totalBytes: Infinity, raw: "ignored" }) + "\n");
  assert.equal(updates.length, 1);
  assert.equal(updates[0].percent, undefined);
  assert.equal(updates[0].raw, undefined);
});

const python = [process.env.PYTHON_BIN, "python3", "python"].filter(Boolean).find((file) => spawnSync(file, ["--version"], { windowsHide: true }).status === 0);
test("paired release metadata falls back only on throttling and retains the manifest and digests", { skip: !python }, () => {
  const file = path.join(__dirname, "..", "scripts", "test-camoufox-release-fallback.py");
  const result = spawnSync(python, ["-B", file], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
});

function fixtureSource(root, { layout = "legacy", browser = false, geoip = false, callback = true, geoipExtra = true, interruptOnce = false } = {}) {
  const data = path.join(root, "data");
  const db = path.join(root, "geoip", "db.mmdb");
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(path.dirname(db), { recursive: true });
  if (browser) {
    fs.writeFileSync(path.join(data, "version.json"), "{}");
    if (browser !== "metadata") fs.writeFileSync(path.join(data, "browser.exe"), "ready", { mode: 0o755 });
  }
  if (geoip) fs.writeFileSync(db, geoip === "corrupt" ? "broken" : "valid");
  fs.writeFileSync(path.join(root, "fixture_state.py"), "events = []\n");
  fs.writeFileSync(path.join(root, "maxminddb.py"), `from pathlib import Path\nclass Reader:\n    def __init__(self, path):\n        if Path(path).read_bytes() != b'valid': raise ValueError('bad database')\n    def metadata(self): return object()\n    def close(self): pass\ndef open_database(path): return Reader(path)\n`);

  const marker = path.join(root, "interrupt.once");
  if (interruptOnce) fs.writeFileSync(marker, "interrupt");
  const interrupt = `marker = Path(${JSON.stringify(marker)})\n    if marker.exists():\n        marker.unlink()\n        raise ConnectionError('interrupted download')\n`;
  const webdl = callback
    ? `def webdl(url, progress_callback=None):\n    from pathlib import Path\n    from fixture_state import events\n    events.append(('webdl', url))\n    if progress_callback: progress_callback(50, 100)\n    ${interrupt}    if progress_callback: progress_callback(100, 100)\n    return 'verified-download'\n`
    : `def webdl(url):\n    from pathlib import Path\n    from fixture_state import events\n    events.append(('webdl', url))\n    ${interrupt}    return 'verified-download'\n`;
  const install = `def install_versioned(fetcher=None, replace=False):\n    from pathlib import Path\n    from fixture_state import events\n    events.append(('install', replace))\n    webdl('https://fixture.example/browser', ${callback ? "progress_callback=lambda received, total: None" : ""})\n    INSTALL_DIR.mkdir(parents=True, exist_ok=True)\n    (INSTALL_DIR / 'version.json').write_text('{}')\n    (INSTALL_DIR / 'browser.exe').write_text('ready')\n    (INSTALL_DIR / 'browser.exe').chmod(0o755)\n`;
  const geo = `from pathlib import Path\nALLOW_GEOIP = ${geoipExtra ? "True" : "False"}\nDB = Path(${JSON.stringify(db)})\ndef load_geoip_config(): return {}\ndef get_mmdb_path(config=None): return DB\ndef download_mmdb(progress_callback=None):\n    from fixture_state import events\n    events.append(('geoip', None))\n    webdl('https://fixture.example/geoip', progress_callback=progress_callback)\n    DB.parent.mkdir(parents=True, exist_ok=True)\n    DB.write_bytes(b'valid')\n`;

  if (layout === "legacy") {
    const directory = path.join(root, "camoufox");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "__init__.py"), "");
    fs.writeFileSync(path.join(directory, "pkgman.py"), `from pathlib import Path\nINSTALL_DIR = Path(${JSON.stringify(data)})\n${webdl}\ndef launch_path(root):\n    path = Path(root) / 'browser.exe'\n    if not path.is_file(): raise FileNotFoundError(path)\n    return str(path)\ndef installed_verstr(): return 'fixture'\n`);
    fs.writeFileSync(path.join(directory, "fpgen_model.py"), "def ensure_fpgen_model():\n    from fixture_state import events\n    events.append(('model-check', None))\n");
    fs.writeFileSync(path.join(directory, "multiversion.py"), `from pathlib import Path\nfrom .pkgman import INSTALL_DIR, webdl\ndef get_active_path(): return INSTALL_DIR if (INSTALL_DIR / 'version.json').is_file() else None\ndef remove_incompatible_data():\n    import shutil\n    shutil.rmtree(INSTALL_DIR, ignore_errors=True)\n${install}`);
    fs.writeFileSync(path.join(directory, "geolocation.py"), geo.replace("ALLOW_GEOIP", "from .pkgman import webdl\nALLOW_GEOIP"));
    fs.writeFileSync(path.join(directory, "__main__.py"), `import sys\nfrom . import pkgman, multiversion, geolocation\nfrom .fpgen_model import ensure_fpgen_model\nassert sys.argv == ['camoufox', 'fetch']\ntry: pkgman.installed_verstr()\nexcept FileNotFoundError: multiversion.install_versioned(object())\ngeolocation.download_mmdb()\nensure_fpgen_model()\nfrom fixture_state import events\nimport json\nprint('FIXTURE ' + json.dumps(events))\n`);
  } else {
    const makePackage = (name) => { const dir = path.join(root, ...name.split(".")); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, "__init__.py"), ""); return dir; };
    makePackage("camoufox");
    // The real shim still aliases pkgman, but not geolocation or multiversion.
    fs.writeFileSync(path.join(root, "camoufox", "pkgman.py"), "from camoucore.camoucat.pkgman import PKGMAN\n");
    fs.writeFileSync(path.join(root, "camoufox", "__main__.py"), "from camoucore.camoufox.__main__ import cli\ncli()\n");
    makePackage("camoucore"); makePackage("camoucore.launcher"); makePackage("camoucore.geolocation");
    // geolocation is a module, so replace the package marker with its source.
    fs.rmSync(path.join(root, "camoucore", "geolocation"), { recursive: true, force: true });
    fs.writeFileSync(path.join(root, "camoucore", "geolocation.py"), geo.replace("def download_mmdb", "from camoucore.download import webdl\ndef download_mmdb"));
    fs.writeFileSync(path.join(root, "camoucore", "download.py"), webdl);
    fs.writeFileSync(path.join(root, "camoucore", "launcher", "pkgman.py"), `from pathlib import Path\n${webdl}`);
    fs.writeFileSync(path.join(root, "camoucore", "launcher", "multiversion.py"), `from pathlib import Path\nclass Multiversion:\n    def __init__(self): self.remove_incompatible_data = lambda: __import__('shutil').rmtree(Path(${JSON.stringify(data)}), ignore_errors=True)\n    def get_active_path(self):\n        root = Path(${JSON.stringify(data)})\n        return root if (root / 'version.json').is_file() else None\n    def install_versioned(self, fetcher=None, replace=False):\n        from camoucore.launcher.pkgman import webdl\n        from fixture_state import events\n        events.append(('install', replace))\n        webdl('https://fixture.example/browser', ${callback ? "progress_callback=lambda received, total: None" : ""})\n        root = Path(${JSON.stringify(data)})\n        root.mkdir(parents=True, exist_ok=True)\n        (root / 'version.json').write_text('{}')\n        (root / 'browser.exe').write_text('ready')\n        (root / 'browser.exe').chmod(0o755)\n`);
    makePackage("camoucore.camoucat");
    fs.writeFileSync(path.join(root, "camoucore", "camoucat", "pkgman.py"), `from pathlib import Path\nclass PKG:\n    install_dir = Path(${JSON.stringify(data)})\n    multiversion = __import__('camoucore.launcher.multiversion', fromlist=['Multiversion']).Multiversion()\n    def launch_path(self, root):\n        path = Path(root) / 'browser.exe'\n        if not path.is_file(): raise FileNotFoundError(path)\n        return str(path)\n    def installed_verstr(self): return 'fixture'\nPKGMAN = PKG()\n`);
    fs.writeFileSync(path.join(root, "camoucore", "launcher", "cli.py"), `from camoucore.geolocation import download_mmdb\ndef ensure_fpgen_model():\n    from fixture_state import events\n    events.append(('model-check', None))\n`);
    makePackage("camoucore.camoucat");
    fs.writeFileSync(path.join(root, "camoucore", "camoucat", "__main__.py"), `from camoucore.camoucat.pkgman import PKGMAN\nfrom camoucore.launcher.cli import download_mmdb, ensure_fpgen_model\ndef cli():\n    try: PKGMAN.installed_verstr()\n    except FileNotFoundError: PKGMAN.multiversion.install_versioned(object())\n    download_mmdb()\n    ensure_fpgen_model()\n    from fixture_state import events\n    import json\n    print('FIXTURE ' + json.dumps(events))\n`);
    makePackage("camoucore.camoufox");
    fs.writeFileSync(path.join(root, "camoucore", "camoufox", "__main__.py"), "from camoucore.camoucat.__main__ import cli\n");
  }
}

function runBridge(root, beforeWorker = "") {
  const script = `import sys\nsys.path.insert(0, ${JSON.stringify(root)})\n${beforeWorker}\n${CAMOUFOX_FETCH_PROGRESS_SCRIPT}`;
  const env = { ...process.env, NEXTBROWSER_CAMOUFOX_CANCEL_FILE: path.join(root, "stop") };
  return spawnSync(python, ["-I", "-B", "-u", "-c", script], { env, cwd: root, windowsHide: true, encoding: "utf8" });
}

function fixtureEvents(stdout) {
  const line = String(stdout || "").split("\n").find((value) => value.startsWith("FIXTURE "));
  return line ? JSON.parse(line.slice("FIXTURE ".length)) : [];
}

for (const [layout, callback] of [["legacy", false], ["camoucore", true]]) test(`worker repairs a missing executable without evicting other builds (${layout})`, { skip: !python }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  try {
    fixtureSource(root, { layout, browser: "metadata", geoip: true, callback });
    const preserved = path.join(root, "data", "other-valid-build", "keep.txt");
    fs.mkdirSync(path.dirname(preserved), { recursive: true });
    fs.writeFileSync(preserved, "keep");
    const result = runBridge(root);
    assert.equal(result.status, 0, result.stderr);
    const updates = [];
    camoufoxProgressReader((update) => updates.push(update))(result.stderr);
    assert.equal(updates[0].phase, "downloading");
    assert.equal(updates[0].item, "browser");
    assert.equal(updates[0].canCancel, true);
    assert.ok(updates.some((update) => update.phase === "installing" && update.item === "browser" && update.canCancel === false));
    if (callback) assert.ok(updates.some((update) => update.percent === 100));
    else assert.ok(updates.every((update) => update.percent === undefined));
    assert.deepEqual(fixtureEvents(result.stdout).slice(0, 2), [["install", true], ["webdl", "https://fixture.example/browser"]]);
    assert.equal(fixtureEvents(result.stdout).some(([kind]) => kind === "geoip"), false);
    assert.equal(fixtureEvents(result.stdout).some(([kind]) => kind === "model-check"), true, "retain upstream post-install checks");
    assert.equal(fs.existsSync(preserved), true);
    assert.equal(fs.existsSync(path.join(root, "data", "browser.exe")), true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("worker repairs only a missing or corrupt GeoIP database and skips healthy caches", { skip: !python }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  try {
    fixtureSource(root, { browser: true, geoip: false });
    let result = runBridge(root);
    assert.equal(result.status, 0, result.stderr);
    let updates = [];
    camoufoxProgressReader((update) => updates.push(update))(result.stderr);
    assert.ok(updates.some((update) => update.item === "geoip" && update.canCancel));
    assert.ok(updates.some((update) => update.item === "geoip" && update.phase === "installing" && !update.canCancel));
    assert.ok(updates.some((update) => update.item === "geoip" && update.percent === 100));
    assert.equal(fs.readFileSync(path.join(root, "geoip", "db.mmdb"), "utf8"), "valid");

    fixtureSource(root, { browser: true, geoip: true });
    result = runBridge(root);
    assert.equal(result.status, 0, result.stderr);
    updates = [];
    camoufoxProgressReader((update) => updates.push(update))(result.stderr);
    assert.equal(updates.length, 0);
    assert.equal(result.stdout.trim(), "");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("standalone legacy without multiversion repairs GeoIP without fetching or changing the browser", { skip: !python }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fixtureSource(root, { browser: true });
  const legacy = path.join(root, "camoufox");
  fs.unlinkSync(path.join(legacy, "multiversion.py"));
  fs.writeFileSync(path.join(legacy, "__main__.py"), "raise AssertionError('unexpected browser fetch')\n");
  fs.appendFileSync(path.join(legacy, "pkgman.py"), `
def camoufox_path(download_if_missing=True):
    assert not download_if_missing
    return INSTALL_DIR
`);
  const executable = path.join(root, "data", "browser.exe");
  fs.writeFileSync(executable, "preserve");
  const result = runBridge(root);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(executable, "utf8"), "preserve");
  assert.equal(fs.readFileSync(path.join(root, "geoip", "db.mmdb"), "utf8"), "valid");
  assert.doesNotMatch(result.stderr, /"item": "browser"/);
  assert.match(result.stderr, /"item": "geoip"/);
});

test("Unix worker repairs an existing file without execute permission", { skip: !python }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fixtureSource(root, { layout: "camoucore", browser: true, geoip: true });
  const simulateUnix = process.platform === "win32";
  if (!simulateUnix) fs.chmodSync(path.join(root, "data", "browser.exe"), 0o644);
  const result = runBridge(root, simulateUnix ? `
import os
sys.platform = 'linux'
os.access = lambda path, mode: mode != os.X_OK
` : "");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(fixtureEvents(result.stdout).slice(0, 2), [["install", true], ["webdl", "https://fixture.example/browser"]]);
});

test("worker downloads both missing components and stops before network work without GeoIP support", { skip: !python }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  const noGeoipRoot = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  try {
    fixtureSource(root, { layout: "camoucore", browser: "metadata", geoip: "corrupt" });
    let result = runBridge(root);
    assert.equal(result.status, 0, result.stderr);
    let updates = [];
    camoufoxProgressReader((update) => updates.push(update))(result.stderr);
    assert.ok(updates.some((update) => update.item === "browser" && update.percent === 100));
    assert.ok(updates.some((update) => update.item === "geoip" && update.percent === 100));

    fixtureSource(noGeoipRoot, { layout: "legacy", browser: false, geoip: false, geoipExtra: false });
    result = runBridge(noGeoipRoot);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /GeoIP extra is not installed/);
    assert.equal(fs.existsSync(path.join(noGeoipRoot, "data", "browser.exe")), false);
    assert.equal(fs.existsSync(path.join(noGeoipRoot, "geoip", "db.mmdb")), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(noGeoipRoot, { recursive: true, force: true });
  }
});

test("an interrupted download leaves a retryable state and the next attempt completes", { skip: !python }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  const geoipRoot = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  try {
    fixtureSource(root, { layout: "camoucore", browser: "metadata", geoip: false, interruptOnce: true });
    const first = runBridge(root);
    assert.notEqual(first.status, 0);
    assert.equal(fs.existsSync(path.join(root, "data", "browser.exe")), false);
    const retry = runBridge(root);
    assert.equal(retry.status, 0, retry.stderr);
    assert.equal(fs.existsSync(path.join(root, "data", "browser.exe")), true);
    assert.equal(fs.readFileSync(path.join(root, "geoip", "db.mmdb"), "utf8"), "valid");

    fixtureSource(geoipRoot, { layout: "legacy", browser: true, geoip: false, interruptOnce: true });
    const geoipFirst = runBridge(geoipRoot);
    assert.notEqual(geoipFirst.status, 0);
    assert.equal(fs.existsSync(path.join(geoipRoot, "data", "browser.exe")), true);
    assert.equal(fs.existsSync(path.join(geoipRoot, "geoip", "db.mmdb")), false);
    const geoipRetry = runBridge(geoipRoot);
    assert.equal(geoipRetry.status, 0, geoipRetry.stderr);
    assert.equal(fs.existsSync(path.join(geoipRoot, "data", "browser.exe")), true);
    assert.equal(fs.readFileSync(path.join(geoipRoot, "geoip", "db.mmdb"), "utf8"), "valid");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(geoipRoot, { recursive: true, force: true });
  }
});

for (const stop of ["before", "callback", "return", "install"]) test(`cooperative Stop at browser ${stop} respects the install boundary`, { skip: !python }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fixtureSource(root, { layout: "camoucore" });
  const result = runBridge(root, `
from pathlib import Path
from camoucore.launcher import pkgman, multiversion
stop = ${JSON.stringify(stop)}
if stop == 'before': Path('stop').touch()
def webdl(url, progress_callback=None):
    Path('started').touch()
    progress_callback(1, 100)
    if stop == 'callback': Path('stop').touch()
    progress_callback(2, 100)
    Path('returned').touch()
    if stop == 'return': Path('stop').touch()
pkgman.webdl = webdl
install = multiversion.Multiversion.install_versioned
def activate(*args, **kwargs):
    install(*args, **kwargs)
    if stop == 'install': Path('stop').touch()
    Path('activated').touch()
multiversion.Multiversion.install_versioned = activate
`);
  assert.equal(result.status, 130, result.stderr);
  assert.match(result.stderr, /cancelled/i);
  const exists = (...parts) => fs.existsSync(path.join(root, ...parts));
  assert.equal(exists("started"), stop !== "before");
  assert.equal(exists("returned"), ["return", "install"].includes(stop));
  assert.equal(exists("data", "browser.exe"), stop === "install");
  assert.equal(exists("activated"), stop === "install");
  assert.equal(exists("geoip", "db.mmdb"), false);
  assert.doesNotMatch(result.stderr, /"item": "geoip"/);
});

test("Stop escapes GeoIP mirror retries, including when webdl has no callback", { skip: !python }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fixtureSource(root, { browser: true });
  const result = runBridge(root, `
from pathlib import Path
from camoufox import geolocation
def webdl(url):
    Path('stop').touch()
def download():
    try: geolocation.webdl('first')
    except Exception:
        Path('retried').touch()
        geolocation.webdl('mirror')
    geolocation.DB.write_bytes(b'valid')
geolocation.webdl = webdl
geolocation.download_mmdb = download
`);
  assert.equal(result.status, 130, result.stderr);
  assert.match(result.stderr, /cancelled/i);
  assert.equal(fs.existsSync(path.join(root, "retried")), false);
  assert.equal(fs.existsSync(path.join(root, "geoip", "db.mmdb")), false);
});

test("worker throttles bursts but preserves first, intermediate and final byte counts", { skip: !python }, (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), ".tmp-camoufox-progress-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fixtureSource(root, { browser: true });
  const result = runBridge(root, `
from camoufox import geolocation
import time
def webdl(url, progress_callback=None):
    for received in range(1, 1001):
        time.monotonic = lambda: 1.0 if received < 500 else 2.0
        progress_callback(received, 1000)
geolocation.webdl = webdl
`);
  assert.equal(result.status, 0, result.stderr);
  const updates = [];
  camoufoxProgressReader((update) => updates.push(update))(result.stderr);
  assert.deepEqual(updates.filter((u) => u.canCancel).map((u) => u.receivedBytes), [0, 1, 500, 1000]);
  assert.equal(updates.at(-1).canCancel, false);
});

test("embedded progress worker fits the Windows command line", () => {
  assert.ok(Buffer.byteLength(CAMOUFOX_FETCH_PROGRESS_SCRIPT) < 7000);
});
