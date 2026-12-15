const assert = require("node:assert/strict");
const test = require("node:test");
const { githubAccounts } = require("./github-accounts.cjs");

test("list only github.com profiles, strip inherited credentials, expose no CLI output", async () => {
  const environment = { GH_TOKEN: "fixture", github_token: "fixture", GH_DEBUG: "api", GH_HOST: "example.test" };
  const client = githubAccounts(environment, "gh", async (_, args, { env }) => {
    assert.deepEqual(args.slice(0, 4), ["auth", "status", "--hostname", "github.com"]);
    for (const key of Object.keys(environment)) assert.equal(env[key], undefined);
    return { code: 0, stdout: JSON.stringify([
      { login: "default", active: true, state: "success", token: "never expose" },
      { login: "other", active: false, state: "success" },
      { login: "offline", state: "error" }, { login: "bad name", state: "success" },
    ]) };
  });
  assert.deepEqual(await client.list(), { status: "ready", accounts: [
    { login: "default", active: true, available: true }, { login: "other", active: false, available: true },
    { login: "offline", active: false, available: false },
  ] });
});

test("distinguish missing, signed out and invalid CLI responses", async () => {
  assert.deepEqual(await githubAccounts({}, null).list(), { status: "missing" });
  const result = stdout => githubAccounts({}, "gh", async () => ({ code: 0, stdout })).list();
  assert.deepEqual(await result("[]"), { status: "ready", accounts: [] });
  assert.deepEqual(await result("invalid"), { status: "unavailable" });
});
