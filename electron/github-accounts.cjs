const { resolveBinary } = require("./binary-resolver.cjs");
const { runCommand } = require("./command-runner.cjs");

// Only inspect github.com accounts stored by gh. An inherited CI token can
// otherwise hide the user's accounts or select a different identity.
function githubAccounts(environment, binary = resolveBinary("gh", ""), run = runCommand) {
  const env = { ...environment, GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", NO_COLOR: "1" };
  for (const key of Object.keys(env)) {
    if (/^(GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|GH_DEBUG|GH_HOST|GH_FORCE_TTY)$/i.test(key)) delete env[key];
  }
  const options = { env, timeoutMs: 15_000, maxBuffer: 32_768 };
  async function list(requestId) {
    if (!binary) return { status: "missing" };
    const result = await run(binary, ["auth", "status", "--hostname", "github.com", "--json", "hosts",
      "--jq", '[.hosts["github.com"][]? | {login, active, state}]'], { ...options, requestId });
    if (result.code !== 0) return { status: "unavailable" };
    let rows;
    try { rows = JSON.parse(result.stdout); } catch { return { status: "unavailable" }; }
    if (!Array.isArray(rows)) return { status: "unavailable" };
    const accounts = [];
    for (const row of rows) {
      if (typeof row?.login !== "string" || !/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(row.login)) continue;
      accounts.push({ login: row.login, active: row.active === true, available: row.state === "success" });
    }
    return { status: "ready", accounts };
  }

  // gh is only an optional source of account suggestions. Authentication
  // and verification are handled by Nextbrowser's server.
  return { list };
}

module.exports = { githubAccounts };
