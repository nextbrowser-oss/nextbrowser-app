const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

const HELP_SKILL_NAME = "nextbrowser-help";
const HELP_SKILL_SOURCE = fs.readFileSync(path.join(__dirname, "skills", HELP_SKILL_NAME, "SKILL.md"), "utf8").replace(/\r\n/g, "\n");
const HELP_SKILL_WORKSPACE_PATH = path.posix.join(".claude", "skills", HELP_SKILL_NAME, "SKILL.md");
const HELP_SKILL_INSTRUCTIONS = HELP_SKILL_SOURCE.replace(/^---\n[\s\S]*?\n---\n/, "").trim();

async function installHelpSkill(workspaceDir) {
  const file = path.join(workspaceDir, HELP_SKILL_WORKSPACE_PATH);
  const existing = await fsp.readFile(file, "utf8").catch(() => null);
  if (existing === HELP_SKILL_SOURCE) return;
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, HELP_SKILL_SOURCE, "utf8");
}

module.exports = {
  HELP_SKILL_INSTRUCTIONS,
  HELP_SKILL_WORKSPACE_PATH,
  installHelpSkill,
};
