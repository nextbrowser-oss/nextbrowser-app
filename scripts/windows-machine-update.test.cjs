// Run on a disposable elevated Windows runner. The fixture uses a fresh NSIS
// identity and the same install macros as the shipping Windows package.
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { execFileSync, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { Arch, Platform, build } = require("electron-builder");

async function runSetup(executable, args) {
  await new Promise((resolve, reject) => {
    // NSIS requires /D= to be last, unquoted, including when it has spaces.
    const child = spawn(executable, args, { stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true });
    const timer = setTimeout(() => { child.kill(); reject(new Error("Setup did not finish unattended")); }, 60_000);
    child.on("error", error => { clearTimeout(timer); reject(error); });
    child.on("exit", code => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error("Setup exited " + code)); });
  });
}

async function testMachineUpdate() {
  const guid = randomUUID();
  const name = "NextbrowserUpdateQA" + guid.slice(0, 8);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-machine-update-"));
  const packed = path.join(root, "packed");
  const resources = path.join(root, "build");
  const install = path.join(process.env.ProgramFiles, name + " custom path");
  const out = path.join(root, "out");
  for (const directory of [path.join(packed, "resources"), path.join(resources, "windows-runtime"),
    path.join(resources, "windows-setup-locales"), path.join(root, "src/shared/lib/i18n")]) {
    await fs.mkdir(directory, { recursive: true });
  }
  await fs.copyFile("build/installer.nsh", path.join(resources, "installer.nsh"));
  await fs.copyFile("build/icon.ico", path.join(resources, "icon.ico"));
  // A wizard or first-install default helper invocation makes this test fail.
  for (const file of ["windows-setup.ps1", "windows-setup-defaults.ps1"]) {
    await fs.writeFile(path.join(resources, file), "exit 73");
  }
  for (const file of ["windows-setup-account.ps1", "windows-setup.xaml", "nextbrowser-logo.svg", "SetupFolderPicker.cs",
    "windows-setup-locales/en.json", "windows-runtime/clawbrowser-win-amd64.zip"]) {
    await fs.writeFile(path.join(resources, file), "");
  }
  await fs.writeFile(path.join(root, "src/shared/lib/i18n/language-names.json"), "{}");
  // This small executable is never launched. The quit path must install without a restart.
  await fs.copyFile(path.join(process.env.SystemRoot, "System32", "whoami.exe"), path.join(packed, name + ".exe"));
  const metadata = { name: name.toLowerCase(), version: "1.0.0", description: "Isolated update fixture", author: "QA" };
  await fs.writeFile(path.join(root, "package.json"), JSON.stringify(metadata));
  for (const version of ["1.0.0", "1.1.0"]) {
    await fs.writeFile(path.join(packed, "installed-version"), version);
    await build({ projectDir: root, prepackaged: packed, targets: Platform.WINDOWS.createTarget(["nsis"], Arch.x64),
      publish: "never", config: {
        appId: "com.nextbrowser.test." + guid, productName: name, extraMetadata: { version },
        electronVersion: require("electron/package.json").version, directories: { output: out },
        win: { signAndEditExecutable: false },
        nsis: { guid, oneClick: false, allowToChangeInstallationDirectory: true,
          createDesktopShortcut: false, createStartMenuShortcut: false, artifactName: "fixture-${version}.exe" },
      } });
  }
  const registry = `HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${guid}`;
  const version = () => fs.readFile(path.join(install, "installed-version"), "utf8");
  try {
    await runSetup(path.join(out, "fixture-1.0.0.exe"), ["/S", "/allusers", "--setup-from-wizard", "/D=" + install]);
    assert.equal(await version(), "1.0.0");
    await runSetup(path.join(out, "fixture-1.1.0.exe"), ["--updated"]);
    assert.equal(await version(), "1.1.0");
    const entry = execFileSync("reg.exe", ["query", registry, "/v", "DisplayVersion", "/reg:64"], { encoding: "utf8" });
    assert.match(entry, /DisplayVersion\s+REG_SZ\s+1\.1\.0/);
    console.log("Verified an unattended update in the original machine-wide installation and HKLM registration.");
  } finally {
    const files = await fs.readdir(install).catch(() => []);
    const uninstaller = files.find(file => /^Uninstall .*\.exe$/i.test(file));
    if (uninstaller) await runSetup(path.join(install, uninstaller), ["/S", "/allusers"]);
  }
}

test("a machine-wide Windows installation updates in place without the scope wizard", {
  skip: process.platform !== "win32" || process.env.RUNNER_ENVIRONMENT !== "github-hosted"
    ? "Requires a disposable hosted Windows runner" : false,
}, testMachineUpdate);
