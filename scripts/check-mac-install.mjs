import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import setup from "../electron/macos-setup.cjs";

const mount = process.argv[2];
const installer = path.join(mount, setup.installerName);
const parent = await mkdtemp(path.join(await realpath(os.tmpdir()), "nb-fresh-install-"));
function launch(app, page) {
  execFileSync(process.execPath, ["scripts/smoke-launch.mjs", app], {
    env: { ...process.env, NEXTBROWSER_SMOKE_PAGE: page }, stdio: "inherit",
  });
}
try {
  launch(installer, "setup.html");
  const installed = await setup.installBundle(installer, parent);
  assert.equal(installed, path.join(parent, setup.appName));
  assert.ok((await stat(installed)).isDirectory());
  assert.equal(await setup.installBundle(installer, parent), installed);
  launch(installed, "index.html");
} finally {
  await rm(parent, { recursive: true, force: true });
}
