const { translate } = require("./interface-messages.cjs");
const { readCLIVersion } = require("./cli-version.cjs");
const { MIN_WINDOW_SIZE, interfaceZoomShortcut, restoredWindowSize, fitWindowSize, saveWindowSize, rememberWindowSize,
  windowChromeOptions, applyWindowChrome, applyWindowZoom, windowState, controlWindow, watchWindowState } = require("./window-chrome.cjs");
const chromeWindows = new WeakSet();
const miniAppMcp = require('./mini-apps/mcp.cjs');
const harness2 = require('./harness2.cjs');
function desktopAgentContext(agent, sender, workspaceId, plain = false) {
  const scope = !plain && workspaceId ? miniApps().agentScope(sender, workspaceId) : undefined;
  const miniAppScope = ['nextbrowser','codex'].includes(agent) ? scope : undefined;
  const desktopSettings = miniAppMcp.sessionSettings(agent, appSettings().snapshot().values, !!miniAppScope, !!scope);
  const comparison = desktopSettings.effective.harness2Mode === 'mcp' ? {scope, run:harness2.createComparisons()} : undefined;
  return {miniApps:miniAppScope, desktopSettings, comparison};
}
const stockMcp = require('./stock-mcp.cjs');
let stockHost;
const currentAgentScope = scope => !!scope && !scope.window.isDestroyed() && miniApps().agentScope(scope.window.webContents, scope.workspaceId) === scope;
let permissionRequests;
function agentPermissions() {
  return permissionRequests ??= require('./agent-permission-requests.cjs').createPermissionRequests({ Notification, isCurrent: currentAgentScope });
}
function stockTools() {
  return stockHost ??= stockMcp.createStockMcp({ dataRoot: dataDir(), dialog,
    isCurrent: currentAgentScope, requestApproval: agentPermissions().request,
    searchCatalog: search => searchCatalog({ search }, (...request) => systemProxy.fetch(...request)) });
}
// Brings Nextbrowser back in front after a sign-in finished in the system browser.
function focusMainWindow() {
  const window = BrowserWindow.getAllWindows().find(candidate => chromeWindows.has(candidate) && !candidate.isDestroyed());
  if (!window) return;
  if (window.isMinimized()) window.restore();
  window.show();
  if (process.platform === 'darwin') app.focus({ steal: true });
  else { window.setAlwaysOnTop(true); window.focus(); window.setAlwaysOnTop(false); }
}
// Starts (or reuses) a workspace profile so the SwipeForge app can publish
// through it, and returns its local CDP endpoint.
async function miniAppProfileEndpoint({ name, runtime }) {
  const read = result => { try { return JSON.parse(result.stdout); } catch { return null; } };
  const status = read(await executeNextctl(["status", "--profile", name, "--runtime", runtime, "--format", "json"], { timeoutMs: 30_000 }));
  if (status?.data?.status === "running" && status.data.session?.endpoint) return status.data.session.endpoint;
  const result = await executeNextctl(["start", "--profile", name, "--runtime", runtime, "--format", "json"], { timeoutMs: 240_000 });
  const started = read(result);
  if (result.code !== 0 || !started?.data?.session?.endpoint) {
    throw userError(`Profile ${name} did not start: ${started?.error?.message || result.stderr?.trim().split("\n").pop() || "unknown error"}`.slice(0, 300));
  }
  emit("mini-apps:profile-started", [name]);
  return started.data.session.endpoint;
}
let profilePublisher;
function miniAppProfilePublisher() {
  return profilePublisher ??= require('./mini-apps/profile-publish.cjs').createProfilePublisher({
    endpointFor: miniAppProfileEndpoint, tmpRoot: path.join(app.getPath('temp'), 'nextbrowser-swipeforge-uploads') });
}
let miniAppsHost;
function miniApps() {
  return miniAppsHost ??= require('./mini-apps/host.cjs').createHost({
    localHome: localHome.directory,
    root: path.join(dataDir(), 'mini-apps-v1'), session, dialog, WebContentsView, BrowserWindow, workspaceApps, libraryChanged: () => emit('mini-apps:changed'),
    onInstalled: owner => { void journeyReporter.report("mini_app_installed", owner.slice("account/".length)); },
    safeStorage, openExternal: url => shell.openExternal(url), focusApp: focusMainWindow, profilePublisher: miniAppProfilePublisher(),
    syncRequest: (context, method, body, active) => require('./mini-apps/sync-transport.cjs')
      .requestSync(context, method, body, active, runtimeBackendEndpoint, app.getPath('userData')),
    catalogRequest: async (owner, route, body) => {
      const { apiKey, baseURL } = await runtimeBackendEndpoint();
      if (!apiKey) throw Error('Sign in to Nextbrowser to use the community catalog.');
      return apiFetchJSON(baseURL, route, {
        method: body === undefined ? 'GET' : 'PUT', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { authorization: 'Bearer ' + apiKey, 'X-Nextbrowser-Account': owner.slice('account/'.length) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    },
  });
}
const { createStartPageServer } = require('./start-page-server.cjs');
const startPageTransports = require('./start-page-transport.cjs').createStartPageTransports();
let startPageServer;
function desktopStartPages() {
  return startPageServer ??= createStartPageServer({ distDir: path.join(__dirname, '..', 'dist'), storageDir: dataDir(), requestDesktop: requestStartPageDesktop });
}

async function openDesktopHome(scope, endpoint, expectedPid) {
  await requestStartPageDesktop(scope, { type: 'authorize' });
  const url = await desktopStartPages().open(scope);
  // Headless passes the endpoint checked against its attached PID. Other
  // local viewers resolve their managed profile here as before.
  if (scope.runtime !== 'camoufox') {
    if (!endpoint) {
      const args = ['--runtime', scope.runtime, ...(scope.profile === '__default' ? [] : ['--profile', scope.profile])];
      const result = await executeNextctl([...args, 'status', '--format', 'json'], { timeoutMs: 8_000 });
      const status = result.code === 0 ? JSON.parse(result.stdout).data : null;
      if (!managedBrowserPID(status, scope.runtime)) throw userError('Open this local browser profile first.');
      endpoint = status.session.endpoint;
    }
    await startPageTransports.ensure(endpoint, url, expectedPid);
  }
  return url;
}

const startPageRequests = new Map();
function requestStartPageDesktop(scope, action) {
  return new Promise((resolve, reject) => {
    const id = randomUUID();
    const timer = setTimeout(() => { startPageRequests.delete(id); reject(new Error('Nextbrowser did not respond. Reopen Live and try again.')); }, 15_000);
    startPageRequests.set(id, { sender: scope.sender, action: action.type, resolve, reject, timer });
    try { scope.sender.send('start-page:request', { id, scope: { workspaceId: scope.workspaceId, profile: scope.profile, runtime: scope.runtime }, action }); }
    catch (error) { clearTimeout(timer); startPageRequests.delete(id); reject(error); }
  });
}
const { mcpProfileScope } = require("./mcp-profile-scope.cjs");
const { createUserMcpStore, parseServerInput, inspectUserMcp } = require('./user-mcp.cjs');
const { searchCatalog, githubConfig } = require('./mcp-catalog.cjs');
let userMcpStore;
function userMcp() {
  return userMcpStore ??= createUserMcpStore({ filePath: path.join(app.getPath('userData'), 'mcp-servers.enc'), safeStorage });
}
function userMcpCommand(command, args) {
  const binary = resolveBinary(command, '') || (path.isAbsolute(command) && fsSync.existsSync(command) ? command : '');
  if (!binary) throw userError('The MCP executable was not found. Install its runtime or enter its full path.');
  if (process.platform === 'win32' && /\.cmd$/i.test(binary) && /^(?:npx|npm)(?:\.cmd)?$/i.test(path.basename(command))) {
    const name = /^npx/i.test(path.basename(command)) ? 'npx' : 'npm';
    const script = path.join(path.dirname(binary), 'node_modules', 'npm', 'bin', `${name}-cli.js`);
    const node = resolveBinary('node', '');
    if (node && fsSync.existsSync(script)) return { file: node, args: [script, ...args] };
  }
  if (/\.(?:cmd|bat)$/i.test(binary)) throw userError('Use the server executable or its Node.js/Python entry point instead of a batch file.');
  return commandSpec(binary, args);
}
function userMcpDependencies() { return { env: childEnv(), resolveCommand: userMcpCommand }; }
function codexUserMcp(servers) {
  const args = [], env = {};
  for (const server of servers) {
    const name = `custom_${server.id.replace(/-/g, '')}`;
    const key = `NEXTBROWSER_MCP_${server.id.replace(/-/g, '')}`;
    const spec = server.url ? { url: server.url, headers: server.headers } : userMcpCommand(server.command, server.args);
    const node = resolveBinary('node', '');
    if (!node) throw userError('Install Node.js to use additional MCP servers with Codex.');
    const launcherDir = app.isPackaged ? path.join(process.resourcesPath, 'app.asar.unpacked', 'electron') : __dirname;
    const launcher = path.join(launcherDir, 'user-mcp-launcher.cjs');
    args.push('-c', `mcp_servers.${name}.command=${JSON.stringify(node)}`, '-c', `mcp_servers.${name}.args=${JSON.stringify([launcher, key])}`);
    // Secrets are passed through the process environment, never command arguments.
    env[key] = JSON.stringify({ ...spec, env: server.env });
    args.push('-c', `mcp_servers.${name}.env_vars=${JSON.stringify([key])}`, '-c', `mcp_servers.${name}.startup_timeout_sec=30`);
  }
  return { args, env };
}
const { addChatWorkspaceProfile } = require("./chat-profile-scope.cjs");
const { requireVerificationCapableCLI, verificationFailureDialogOptions, verificationFailureDialogChoice } = require("./verification-policy.cjs");
const { agentLoginStatus } = require("./agent-login-status.cjs");
const { app, BrowserWindow, WebContentsView, ipcMain, shell, nativeImage, nativeTheme, dialog, Menu, clipboard, safeStorage, screen, session, net, Notification, systemPreferences } = require("electron");
const { buildSupportDiagnostics } = require('./support-diagnostics.cjs');
if (process.platform === "win32") {
  // A native Live window sits beneath the shaped Electron host. The Windows
  // DirectComposition swap chain can cover the holes in that host's region.
  app.commandLine.appendSwitch("disable-direct-composition");
}
const { createMultiloginLogin } = require("./multilogin-login.cjs");
const multiloginLogin = createMultiloginLogin({ BrowserWindow });
const { autoUpdater } = require("electron-updater");
const { createAppUpdateDownload } = require("./app-update-download.cjs");
const { downloadUpdateFile } = require("./update-transfer.cjs");
const { createRuntimeInstallCoordinator } = require("./runtime-install-coordinator.cjs");
const { execFile, execFileSync, spawn } = require("node:child_process");
const { nextctlPlatformArchive: platformNextctlArchive, runningUnderRosetta } = require("./nextctl-archive.cjs");
const { feedbackBuildContext } = require("./app-build-info.cjs");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const localHome = require('./local-home.cjs').createLocalHome(app);
const windowsSetup = require("./windows-setup.cjs");
const macSetup = require("./macos-setup.cjs");
const windowsSetupFolder = process.platform === "win32" && windowsSetup.sessionDirectory(process.argv);
const { SCHEDULE_WORKER_ARG, hasEnabledSchedules, flushScheduleWindow } = require("./schedule-background.cjs");
const { RESET_MARKER, deleteCloudWorkspaces, finishPendingWorkspaceReset } = require("./workspace-reset.cjs");
const { createLiveWindowManager, managedBrowserPID, nativeLiveRuntime } = require("./live-window.cjs");
const accountActivity = require("./account-activity.cjs").createAccountActivity({
  settings: appSettings,
  isInteractive: () => !scheduleWorker && !appQuitting,
  workerFile: app.isPackaged
    ? path.join(process.resourcesPath, "app.asar.unpacked", "electron", "account-activity-worker.cjs")
    : path.join(__dirname, "account-activity-worker.cjs"),
});
const liveWindowHelperName = process.platform === "win32" ? "live-window-helper.exe" : "live-window-helper";
const liveWindowHelper = app.isPackaged
  ? path.join(process.resourcesPath, liveWindowHelperName)
  : path.join(__dirname, "..", "build", liveWindowHelperName);
const liveWindows = createLiveWindowManager({
  onBrowserFocus: accountActivity.live,
  helperPath: liveWindowHelper,
  browserExecutable: async runtime => {
    if (runtime === "dasbrowser") return childEnv().DASBROWSER_BIN;
    if (runtime !== "camoufox") return childEnv().CLAWBROWSER_BIN;
    return installedCamoufoxExecutable();
  },
  sessionPID: async (profile, runtime) => {
    if (profile !== undefined && (typeof profile !== "string" || !profile.trim() || profile.length > 256)) return null;
    const result = await executeNextctl(["--runtime", runtime, ...(profile ? ["--profile", profile] : []), "status", "--format", "json"], { timeoutMs: 8_000 });
    if (result.code !== 0) return null;
    return managedBrowserPID(JSON.parse(result.stdout).data, runtime);
  },
});
let drainingLiveWindows = false;
let scheduleWorker = process.argv.includes(SCHEDULE_WORKER_ARG);
let scheduleQuitPreparation;
let scheduleQuitPrepared = false;
let restartForSchedules = false;
let workspaceResetInProgress = false;
const pendingDesktopCommands = new Set();
const checkingWindowClose = new WeakSet();
const allowedWindowClose = new WeakSet();
const isDevPackage = app.isPackaged && require("../package.json").nextBrowserBuildChannel === "dev";
const isDevBuild = !app.isPackaged || isDevPackage;
const headlessLive = isDevBuild && process.platform === 'win32' && process.env.NEXTBROWSER_HEADLESS_LIVE === '1'
  ? require('./headless-live.cjs').createHeadlessLive({
      scopeFor: (sender, workspaceId) => miniApps().agentScope(sender, workspaceId),
      execute: args => executeNextctl(args),
      resolveStartPage: (sender, target, endpoint, pid) => openDesktopHome({ sender, ...target, profile: target.profile || '__default' }, endpoint, pid),
    }) : null;
// Display branding must not move existing account/session storage.
const existingUserDataPath = app.getPath("userData");
const existingSessionDataPath = app.getPath("sessionData");
app.setName(isDevBuild ? "Nextbrowser DEV" : "Nextbrowser");
if (process.platform === 'win32') app.setAppUserModelId(isDevBuild ? 'com.nextbrowser.desktop.dev' : 'com.nextbrowser.desktop');
app.setPath("userData", existingUserDataPath);
app.setPath("sessionData", existingSessionDataPath);
const { devDataPaths } = require("./dev-data-root.cjs");
const devStorage = devDataPaths({ isPackaged: app.isPackaged, isDevPackage, homeDir: os.homedir() });
if (devStorage) {
  fsSync.mkdirSync(devStorage.userData, { recursive: true, mode: 0o700 });
  app.setPath("userData", devStorage.userData);
  app.setPath("sessionData", devStorage.userData);
}
const { createHash, randomUUID } = require("node:crypto");
const http = require("node:http");
const { agentWorkspaceDir } = require("./agent-workspace.cjs");
const { APP_SETTINGS_FILE, createAppSettings, writeFileAtomic } = require("./app-settings.cjs");
const { parseAgentControlBody, resolveScopedProfile } = require("./agent-control-scope.cjs");
const { createCamoufoxVenv } = require("./camoufox-python.cjs");
const { runCamoufoxFetch, ensureCamoufoxSetup, readyCamoufoxExecutable } = require("./camoufox-setup.cjs");
const { isAgentIntegrationInstall, newerNbcAtInstallTarget } = require("./nbc-install-guard.cjs");
const { workspaceProjects, deleteWorkspaceProject } = require("./agent-project-control.cjs");
const {
  executableNames,
  expand,
  findBinaryUnderRoots,
  launchable,
  resolveBinary,
  searchDirs,
} = require("./binary-resolver.cjs");
const { applyLegacyRuntimeMigration, applyRuntimeRootMigration, clearRuntimeCredential, runtimeAPIBaseURL, accountAPIBaseURL } = require("./runtime-config.cjs");
const { createGitHubStarsSource } = require("./github-stars.cjs");
const { prepareProxyMeter } = require("./personal-proxy-meter.cjs");
const { githubStarStatus, verifyGitHubStar, linkGitHubAccount, unlinkGitHubAccount, cancelGitHubLink, approveGitHubLink } = require("./github-star-reward.cjs");
const { githubAccounts } = require("./github-accounts.cjs");
const { loadBackendConfig, normalizeAPIBaseURL, sendNodeMavenInvite } = require("./proxy-traffic.cjs");
const { ensureWorkspaceInstructions } = require("./workspace-instructions.cjs");
const { prepareClaudeTerminalConfig } = require("./claude-terminal-config.cjs");
const pty = require("node-pty");
const {
  cancelAllCommands,
  cancelCommand,
  runCommand,
} = require("./command-runner.cjs");
const { terminateProcessTree } = require("./process-tree.cjs");
const { stopLocalBrowsers } = require("./browser-quit.cjs");
const {
  createPersonalProxy,
  deletePersonalProxy,
  deleteProject,
  deleteWorkspace,
  entityBackendURL,
  listPersonalProxies,
  listProjects,
  listWorkspaces,
  putProject,
  putWorkspace,
  resolvePersonalProxy,
  submitFeedback,
} = require("./project-sync.cjs");
const { defaultSSHConfigPath, discoverSSHHosts, isAllowedExplicitConfigPath } = require("./ssh-config.cjs");
const { createLocalArtifactStore } = require("./local-artifacts.cjs");
const { buildArtifactDataContract, saveAutomationArtifact } = require("./automation-artifact.cjs");
const { AGENT_ARTIFACT_BODY_LIMIT, saveAgentArtifact } = require("./agent-artifact.cjs");
const {
  acceptAutomationShare,
  createAutomationShare,
  declineAutomationShare,
  createAutomationRun,
  deleteAutomationRecording,
  deleteAutomationWorkflow,
  listAutomationRecordings,
  listAutomationRuns,
  listAutomationShares,
  listAutomationWorkflows,
  putAutomationRecording,
  putAutomationWorkflow,
  revokeAutomationShare,
  seedAutomationExamples,
  updateAutomationRun,
  updateAutomationRunStep,
} = require("./automation-sync.cjs");
const { cancelAllAutomationRecipes, cancelAutomationRecipe, executeAutomationRecipe } = require("./automation-runner.cjs");
const { annotateRecording, annotateWorkflow, createSharedCopyRegistry, markSharedCopyOnServer } = require("./automation-shared-copies.cjs");
const { cancelAllAutomationElementPicks, cancelAutomationElementPick, pickAutomationElement } = require("./automation-element-picker.cjs");
const { activeAutomationRecordingHasDataAction, activeAutomationTraceFile, attachAutomationPageRecording, cancelAllAutomationPageRecordings, recordAutomationToolAction, startAutomationPageRecording, stopAutomationPageRecording } = require("./automation-page-recorder.cjs");
const { requiresBrowserRuntime, resolveBrowserRuntime } = require("./browser-runtime.cjs");
const {
  assertClawbrowserSessionsStopped,
  assertRuntimeReleaseVersion,
  checkBrowserRuntimeUpdates,
  clawbrowserReleaseAsset,
  compareVersions,
  installedCamoufoxVersion,
  installedClawbrowserVersion,
  missingDefaultBrowsers,
  installRuntimeUpdateWithVerification,
} = require("./browser-runtime-updates.cjs");
const { createMultiloginCredentialStore, exchangeAutomationToken, signInMultilogin } = require("./multilogin-credential.cjs");
const { openLinuxTerminal } = require("./terminal-launch.cjs");
const { multiloginProfileCreateArgs, parseMultiloginProfiles, parseMultiloginCreatedMobileProfile, parseMultiloginCreatedProfile, parseMultiloginFolders } = require("./multilogin-profiles.cjs");
const { multiloginAccountFromTokens } = require("./multilogin-account.cjs");
const { MULTILOGIN_DOWNLOAD_URL, resolveMultiloginApp } = require("./multilogin-app.cjs");
const { getMultiloginSession, verifyMultiloginSessionToken } = require("./multilogin-session.cjs");
const { runAgentProcess } = require("./agent-process.cjs");
const { createClaudeStreamDecoder, createCodexStepDecoder } = require("./agent-steps.cjs");
const { assertManualProxyRuntimeSupport } = require("./manual-proxy-runtime.cjs");
const { testManualProxy } = require("./manual-proxy-test.cjs");
const { describeProfileFailureEvent, describeProfileRequestRejection, describeProfileStartFailure, logProfileStartFailure } = require("./profile-start-failure.cjs");
const {
  DASBROWSER_DOWNLOADS,
  adaptDasbrowserArgs,
  dasbrowserAppCopyOptions,
  dasbrowserNotFoundMessage,
  dasbrowserReleaseVersion,
  dasbrowserSetupFailureMessage,
  installedDasbrowserReleaseVersion,
  officialDasbrowserURLFromHTML,
  requestedBrowserRuntime,
  resolveDasbrowserRuntime,
  writeDasbrowserReleaseMarker,
} = require("./dasbrowser-runtime.cjs");
const { AsyncLocalStorage } = require("node:async_hooks");
const { createClientErrorReporter, errorReportingAllowed } = require("./client-error-reporter.cjs");
const { clientEnvironmentAllowed, createClientEnvironment } = require("./client-environment.cjs");
const { createEnvironmentCollector } = require("./client-environment-collect.cjs");
const { describeBackendRequest, setBackendClientInfo, setBackendRequestObserver, setBackendTransport, tracedBackendFetch } = require("./backend-fetch.cjs");
const { childProxyEnv, createSystemProxy, describeProxyRoute, isLoopbackProxyList, proxyEnvNames } = require("./system-proxy.cjs");
const { GATE_HOST, GATE_PORT, createNetworkDiagnostics, wantsNetworkDiagnostics } = require("./network-diagnostics.cjs");
const { describeNbcResult, isNextctlBinary } = require("./nbc-failure-report.cjs");
const { describeAgentResult, reportBuiltinRun, describeTerminalExit } = require("./agent-failure-report.cjs");
const { BUILTIN_AGENT_ID } = require("./builtin-agent.cjs");
const { BUILTIN_AGENT_SETTINGS_KEY, isStatusFollowUp, parseBuiltinAgentSettings, runBuiltinAgentTurn } = require("./builtin-agent-run.cjs");
const { PROVIDERS: BUILTIN_AGENT_PROVIDERS, DEFAULT_PROVIDER, ProviderError, cleanModelId, createProviderClient, defaultModelFor, isFreeOpenRouterModel, normalizeBaseURL, offeredModels, resolveProviderSettings, testProvider } = require("./builtin-agent-providers.cjs");
const { createBuiltinAgentKeyStore } = require("./builtin-agent-credential.cjs");
const { describeInvokeFailure, describeMainFailure } = require("./invoke-failure-report.cjs");
const { describeAutomationResult } = require("./automation-failure-report.cjs");
const { userError } = require("./user-error.cjs");

const children = new Map();
// Stop can arrive during setup, before there is a child or a built-in run.
const agentDispatches = new Map();
// Agent runs the user stopped: their non-zero exit is not a failure. Runs the
// app stopped because they took too long are a failure of their own.
const stoppedAgentRuns = new Set();
const timedOutAgentRuns = new Set();
// Runs of the built-in Nextbrowser agent, by reply ID. It has no process to
// kill: Stop aborts its controller.
const builtinAgentRuns = new Map();
const terminals = new Map();

function killTerminalsForWebContents(webContentsId) {
  for (const [id, record] of terminals) {
    if (record.webContentsId !== webContentsId) continue;
    record.closedByApp = true;
    try { record.process.kill(); } catch { /* process may already have exited */ }
    agentControlScopes.delete(record.controlToken);
    agentControlArtifactScopes.delete(record.controlToken);
    if (record.profileScopeFile) void fs.unlink(record.profileScopeFile).catch(() => undefined);
    terminals.delete(id);
  }
}
const remoteSignalSockets = new Map();
const APP_UPDATE_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const BROWSER_RUNTIME_UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const NEXTCTL_RELEASE_BASE = "https://github.com/nextbrowser-oss/nbc_releases/releases/latest/download";
// A workspace state file is read for display only, so it is truncated rather
// than streamed: a runaway file must not be pulled into the renderer whole.
const MAX_WORKSPACE_FILE_BYTES = 256 * 1024;
const DEEP_LINK_PROTOCOL = "nextbrowser";
let pendingWorkspaceAppLink;
const { createWorkspaceApps } = require("./workspace-apps.cjs");
const workspaceApps = createWorkspaceApps({
  directory: () => path.join(dataDir(), "workspace-app-sources"),
  session, BrowserWindow,
  notify: () => { emit("workspace-apps:changed", {}); emit("mini-apps:changed"); },
  async readIdentity() {
    const { apiKey, baseURL } = await runtimeBackendEndpoint();
    if (!apiKey || baseURL !== "https://api.nextbrowser.com") return null;
    const res = await fetch(baseURL + "/v1/auth/api-key/validate", {
      headers: { Authorization: "Bearer " + apiKey }, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (res.status === 401 || res.status === 403) return null;
    if (!res.ok) throw Error("Could not verify the connected account.");
    const user = await res.json();
    return user.valid === true && typeof user.owner_id === "string" && user.owner_id &&
      typeof user.email === "string" && user.email ? { id: user.owner_id, email: user.email } : null;
  },
});
let appUpdateStatus = { status: "idle" };
app.on("web-contents-created", (_event, contents) => workspaceApps.guardContents(contents));
let appUpdateTimer = null;
let nextctlInstallStatus = { status: "idle" };
let nextctlInstalledAt = 0;
let browserRuntimeInstallStatus = { status: "idle" };
let browserRuntimeUpdateStatus = { status: "idle", runtimes: [] };
let browserRuntimeUpdateCheckPromise = null;
let browserRuntimeUpdateTimer = null;
let browserRuntimeUpdateInstallStatus = { status: "idle", runtimes: [] };
let browserRuntimeInstaller;
let clawbrowserRuntimeUpdateActive = false;
let clawbrowserRuntimeLaunches = 0;
let nextctlInstallPromise = null;
let verifiedNextctlBin = "";
let dasbrowserInstallPromise = null;
const browserRuntimeInstallAbortControllers = new Map();
let agentControlServer = null;
const agentControlScopes = new Map();
const agentControlArtifactScopes = new Map();
const agentControlProfileOwners = new Map();
const activeChatProfileScopes = new Map();
let multiloginCredentialStore = null;
let automationArtifactStore = null;
let multiloginAutomationToken = "";
let multiloginAccount;
let multiloginFolders;
let multiloginCredentialLoadError = "";
let multiloginCredentialLoadPromise = null;
// "automation" = the exchanged no-expiration token; "bearer" = the Desktop app's own session
// token, which lives about an hour and is refreshed automatically until it expires.
let multiloginTokenKind = "automation";
let multiloginTokenExp = 0;
const nextctlAutomationTraceSupport = new Map();

// Client error reports (see client-error-reporter.cjs). The IPC command or
// agent request being handled is kept per async call chain, so a failure deep
// inside it is reported with the action that led to it.
const reportingContext = new AsyncLocalStorage();
const appBuildVersion = feedbackBuildContext({ app, execFileSync }).app_version;
// A report about the network or the proxy carries a snapshot of this
// computer's network (net_* fields, see network-diagnostics.cjs). The probes
// run here in the main process, only for a report the reporter accepted (so
// only with reporting on), and at most once a minute: later reports reuse the
// snapshot.
const networkDiagnostics = createNetworkDiagnostics({
  resolveProxyImpl: (url) => session.defaultSession.resolveProxy(url),
});
// Backend calls, error reports and downloads of the app's own files follow
// the system proxy like the app window does (see system-proxy.cjs): with a
// proxy they go through Electron's net.fetch, without one through Node's.
const systemProxy = createSystemProxy({
  resolveProxy: (url) => session.defaultSession.resolveProxy(url),
  netFetch: (url, init) => net.fetch(url, init),
  log: (line) => console.log(line),
});
setBackendTransport(systemProxy.fetch);
// nbc (Go) and the agent CLIs read only proxy variables, never the system
// proxy, so child processes get the proxy Chromium resolves for the API unless
// the user set their own (system-proxy.cjs childProxyEnv). childEnv() is
// synchronous: the value is refreshed before every command run(), when the
// app is ready and every minute, and read from here.
let systemProxyEnv = {};
async function refreshSystemProxyEnv() {
  try {
    const { value: route, failed } = await systemProxy.route(runtimeAPIBaseURL(process.env));
    if (failed) return systemProxyEnv;
    const next = childProxyEnv(process.env, route);
    if (JSON.stringify(next) !== JSON.stringify(systemProxyEnv)) {
      console.log(Object.keys(next).length
        ? `[network] nbc and agents get ${Object.keys(next).filter((name) => name !== "NO_PROXY").join(", ")} for the system proxy (${describeProxyRoute(route)})`
        : "[network] nbc and agents no longer get a system proxy");
    }
    systemProxyEnv = next;
  } catch {
    // A failed lookup keeps the last value.
  }
  return systemProxyEnv;
}
/**
 * Whether the system proxy runs on this computer (a VPN app in system-proxy
 * mode), judged by Chromium's proxy for the NodeMaven gateway or our API.
 * Browser profiles bypass such a proxy; see profile-start-failure.cjs.
 */
async function systemProxyIsLoopback() {
  const routes = await Promise.all([
    systemProxy.route(`http://${GATE_HOST}:${GATE_PORT}`),
    systemProxy.route(runtimeAPIBaseURL(process.env)),
  ]);
  return routes.some((route) => !route.failed && isLoopbackProxyList(route.value));
}
const errorReporterOptions = {
  initiallyEnabled: process.platform !== "win32",
  dir: path.join(app.getPath("userData"), "client-errors"),
  allowed: errorReportingAllowed({ isDevBuild }),
  client: {
    version: appBuildVersion,
    platform: process.platform,
    arch: process.arch,
    os_version: systemVersion(),
  },
  homeDir: os.homedir(),
  resolveEndpoint: runtimeBackendEndpoint,
  getAction: () => reportingContext.getStore()?.action,
  fetchImpl: (...args) => systemProxy.fetch(...args),
  enrich: (event) => (wantsNetworkDiagnostics(event) ? networkDiagnostics.snapshot() : undefined),
};
let errorReporter = createClientErrorReporter({
  ...errorReporterOptions,
  allowed: errorReporterOptions.allowed && !fsSync.existsSync(path.join(dataDir(), RESET_MARKER)),
});
const backendFetch = tracedBackendFetch();
setBackendClientInfo({ name: "nextbrowser-app", version: app.getVersion() });
setBackendRequestObserver((request) => {
  const { breadcrumb, event } = describeBackendRequest(request);
  errorReporter.breadcrumb("api", breadcrumb);
  if (event) errorReporter.capture(event);
});
// Device data (see client-environment.cjs): Settings → Privacy → Device data groups,
// sent for the signed-in account under the error reporter's install id.
const environmentCollector = createEnvironmentCollector({
  app,
  screen,
  appVersion: appBuildVersion,
  installedRuntimes: installedBrowserRuntimes,
  multiloginConnected,
});
const clientEnvironmentOptions = {
  dir: path.join(app.getPath("userData"), "client-environment"),
  allowed: clientEnvironmentAllowed({ isDevBuild }),
  installId: () => errorReporter.installId,
  resolveEndpoint: runtimeBackendEndpoint,
  collect: environmentCollector.collect,
  fetchImpl: backendFetch,
};
let clientEnvironment = createClientEnvironment(clientEnvironmentOptions);
const deviceSessions = require("./device-sessions.cjs").createDeviceSessions({
  resolveEndpoint: runtimeBackendEndpoint, installId: () => errorReporter.installId,
  name: os.hostname, platform: process.platform, fetchImpl: backendFetch,
});
async function postPersonalProxyObservation(account, body) {
  const response = await backendFetch(account.baseURL + "/v1/personal-proxy-observations", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(5000),
    headers: { authorization: "Bearer " + account.apiKey, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return response.ok;
}
const personalProxyOutbox = require("./personal-proxy-outbox.cjs").createObservationOutbox(
  path.join(dataDir(), "personal-proxy-observations"), postPersonalProxyObservation,
);
const nativeProxyMeters = require("./personal-proxy-native.cjs").createNativeProxyMeters(personalProxyOutbox);
const reportPersonalProxyInventory = isDevBuild ? undefined :
  require("./personal-proxy-inventory.cjs").createInventoryReporter(personalProxyOutbox.write);
const desktopActivityReporter = require("./desktop-activity.cjs").createDesktopActivityReporter({
  allowed: !isDevBuild,
  resolveEndpoint: async () => {
    const account = await runtimeBackendEndpoint();
    void nativeProxyMeters.resume(account).catch(() => {});
    void personalProxyOutbox.replay(account).catch(() => {});
    return account;
  },
  fetchImpl: backendFetch,
});
const journeyReporter = require("./journey.cjs").createJourneyReporter({
  allowed: !isDevBuild, resolveEndpoint: runtimeBackendEndpoint, fetchImpl: backendFetch,
});
let appQuitting = false;
let quittingForUpdate = false;
let quitFlushStarted = false;
let browserStopPromise = null;
let browsersStopped = false;

function systemVersion() {
  try {
    return typeof process.getSystemVersion === "function" ? process.getSystemVersion() : os.release();
  } catch {
    return os.release();
  }
}
// Error reports and device data go to the same API base as the app's other
// runtime calls, signed with the paired account's key when there is one. An
// empty key means signed out: error reports then go anonymously, device data
// not at all.
async function runtimeBackendEndpoint() {
  const env = {
    ...process.env,
    NEXTBROWSER_CONFIG_DIR: path.join(nextbrowserRuntimeRoot(), "config"),
    CLAWBROWSER_API_BASE_URL: runtimeAPIBaseURL(process.env),
  };
  try {
    return await loadBackendConfig({ env });
  } catch {
    return {
      apiKey: "",
      baseURL: normalizeAPIBaseURL(env.NEXTBROWSER_DEV_API_BASE_URL || env.NEXTBROWSER_API_BASE_URL || env.CLAWBROWSER_API_BASE_URL),
    };
  }
}
function reportNbcResult(args, result, outcome, durationMs) {
  try {
    const { breadcrumb, event } = describeNbcResult({ args, result, outcome, durationMs });
    errorReporter.breadcrumb("nbc", breadcrumb);
    if (event) errorReporter.capture(event);
  } catch {
    // Reporting never changes a command's result.
  }
}
/** Reports a failed agent run and returns the reason to show in the chat. */
function reportAgentResult(details) {
  try {
    const { reason, event } = describeAgentResult(details);
    if (event) errorReporter.capture(event);
    return reason;
  } catch {
    // Reporting never changes a run's result.
    return "";
  }
}
/** Captures the event of a describe… call (see *-failure-report.cjs). */
function reportDescribed(describe) {
  try {
    const { event } = describe();
    if (event) errorReporter.capture(event);
  } catch {
    // Reporting never changes the outcome.
  }
}
// The built-in Nextbrowser agent (builtin-agent*.cjs). Its provider, base URL
// and model live in the app settings file (builtin_agent_settings_save); its
// API keys in their own encrypted file, which only this process reads.
let builtinAgentKeyStore = null;
function builtinAgentKeys() {
  builtinAgentKeyStore ??= createBuiltinAgentKeyStore({
    safeStorage,
    filePath: path.join(dataDir(), "credentials", "builtin-agent.json"),
  });
  return builtinAgentKeyStore;
}
function builtinAgentSettings() {
  const settings = parseBuiltinAgentSettings(appSettings().snapshot().values[BUILTIN_AGENT_SETTINGS_KEY]);
  return { ...settings, provider: settings.provider || DEFAULT_PROVIDER };
}
async function managedAgentEndpoint(provider, savedKeys) {
  if (provider !== "openrouter" && provider !== "nvidia") return undefined;
  if (provider === "nvidia" && (savedKeys ?? await builtinAgentKeys().saved()).nvidia) return undefined;
  const { baseURL, apiKey } = await runtimeBackendEndpoint();
  return { baseURL: baseURL ? `${baseURL}/v1/agent/${provider}` : "", apiKey };
}
/** What the setup shows: the saved settings, which providers have a key, and whether the agent can run. */
async function builtinAgentStatus() {
  const settings = builtinAgentSettings();
  const [keys, secureStorage] = await Promise.all([
    builtinAgentKeys().saved().catch(() => ({})),
    builtinAgentKeys().available().catch(() => false),
  ]);
  const managed = await managedAgentEndpoint(settings.provider, keys);
  delete keys.openrouter;
  let resolved;
  try { resolved = resolveProviderSettings(settings, managed?.baseURL); } catch { resolved = undefined; }
  const preset = BUILTIN_AGENT_PROVIDERS[settings.provider];
  const problem = !preset
    ? "Choose a model provider and add its key."
    : managed && !managed.apiKey ? `Sign in to Nextbrowser to use managed ${preset.name} models.`
    : !managed && preset.keyRequired && !keys[preset.id]
      ? `Add your ${preset.name} API key.`
      : preset.id === "custom" && !normalizeBaseURL(settings.baseURL)
        ? "Enter your provider's base URL."
        : !resolved ? "Pick a model." : "";
  return {
    settings: resolved ? { ...settings, model: resolved.model } : settings,
    keys,
    secureStorage,
    configured: !problem,
    problem,
    ...(resolved ? { providerName: resolved.providerName, model: resolved.model } : {}),
  };
}
/**
 * The provider client the setup's model list and Test use: the provider the
 * user is choosing, which need not be saved yet, with its saved key.
 */
async function builtinAgentSetupClient(args) {
  const preset = BUILTIN_AGENT_PROVIDERS[args.provider];
  if (!preset) throw userError("Choose a provider.");
  const managed = await managedAgentEndpoint(preset.id);
  if (managed) {
    const { baseURL, apiKey } = managed;
    if (!baseURL || !apiKey) throw userError(`Sign in to Nextbrowser to use managed ${preset.name} models.`);
    return { preset, client: createProviderClient({ provider: preset.id, baseURL, apiKey, managed: true, fetchImpl: (...request) => systemProxy.fetch(...request) }) };
  }
  const baseURL = preset.id === "custom" ? normalizeBaseURL(args.baseURL) : preset.baseURL;
  if (!baseURL) throw userError("Enter the provider's base URL, such as http://localhost:11434/v1.");
  const apiKey = await builtinAgentKeys().load(preset.id);
  if (preset.keyRequired && !apiKey) throw userError(`Add your ${preset.name} API key first.`);
  return {
    preset,
    client: createProviderClient({ provider: preset.id, providerName: preset.name, baseURL, apiKey, fetchImpl: (...request) => systemProxy.fetch(...request) }),
  };
}
/**
 * Runs one turn of the built-in agent in this process and reports it like an
 * agent CLI run. `mcpEnv` is the environment of its `nbc mcp`; a plain run
 * starts none.
 */
async function runBuiltinAgent({ replyId, prompt, chatTurn, plain, run, mcpEnv, desktopSettings, defaultProfile = "", onStep, onReport, limits }) {
  const controller = new AbortController();
  builtinAgentRuns.set(replyId, controller);
  const startedAt = Date.now();
  const settings = builtinAgentSettings();
  let stockSession;
  function finish(result) {
    return reportBuiltinRun({
      result, provider: result.provider || settings.provider, model: result.model || settings.model,
      run, durationMs: Date.now() - startedAt,
      outcome: { stopped: stoppedAgentRuns.has(replyId), timedOut: timedOutAgentRuns.has(replyId), quitting: appQuitting },
    }, event => errorReporter.capture(event));
  }
  try {
    let mcp;
    const enableTools = !plain && !isStatusFollowUp(chatTurn?.request);
    const artifactScope = !plain ? agentControlArtifactScopes.get(mcpEnv?.NEXTBROWSER_CONTROL_TOKEN) : undefined;
    const desktopScope = artifactScope?.miniApps;
    if (enableTools) {
      // The CLI install has its own status and reports; here it only decides
      // whether the agent gets browser tools.
      let binary = "";
      let setupError;
      try { binary = await resolveOrInstallNextctl(); } catch (error) { setupError = error; }
      if (!binary && !desktopScope) {
        const reason = setupError instanceof Error && setupError.message
          ? `The Nextbrowser agent cannot use the browser yet. ${setupError.message}`
          : "Nextbrowser's browser tools are not installed yet. Wait for the setup to finish, then try again.";
        return finish({ status: "failed", code: 1, stdout: "", stderr: reason, reason, failure: { code: "tools_unavailable", expected: true } });
      }
      if (binary) {
        const requestedTraceFile = activeAutomationTraceFile();
        const traceFile = requestedTraceFile && await nextctlHasAutomationTrace(binary) ? requestedTraceFile : "";
        await refreshSystemProxyEnv();
        const launch = browserAgentMcp(binary, traceFile, desktopSettings.effective.preferWebsiteWebMCP);
        mcp = {
          ...launch,
          env: childEnv({ ...mcpEnv, ...launch.env, ...(traceFile ? { NEXTBROWSER_AUTOMATION_TRACE_FILE: traceFile } : {}) }),
          onRunnerExit: reportRunnerExit,
        };
      }
    }
    const managed = await managedAgentEndpoint(settings.provider);
    if (desktopScope) stockSession = stockTools().open(desktopScope, mcpEnv.NEXTBROWSER_CONTROL_URL, controller.signal, artifactScope.conversationId);
    const result = await runBuiltinAgentTurn({
      settings,
      useHarness2: run === "chat" && desktopSettings.effective.harness2Recovery,
      managedProviderURL: managed?.baseURL,
      loadKey: (provider) => managed ? managed.apiKey : builtinAgentKeys().load(provider),
      prompt,
      chatTurn,
      plain,
      mcp,
      userMcpServers: !plain && mcpEnv?.NEXTBROWSER_WORKSPACE_ID ? [
        ...(agentControlArtifactScopes.get(mcpEnv.NEXTBROWSER_CONTROL_TOKEN)?.miniApps
          ? [miniAppMcp.builtinServer(mcpEnv.NEXTBROWSER_CONTROL_URL, mcpEnv.NEXTBROWSER_CONTROL_TOKEN)] : []),
        ...await userMcp().enabled(mcpEnv.NEXTBROWSER_WORKSPACE_ID),
        ...(stockSession ? [stockSession.server] : []),
      ] : [],
      userMcpDeps: userMcpDependencies(),
      defaultProfile,
      fetchImpl: (...request) => systemProxy.fetch(...request),
      signal: controller.signal,
      onStep,
      onReport,
      limits,
    });
    return finish(result);
  } catch {
    if (controller.signal.aborted) return {status:"cancelled", code:130, stdout:"", stderr:"", reason:""};
    return finish({status:"failed", code:1, stdout:"", stderr:"", reason:"The agent could not finish this run. Review the last progress update and retry.", failure:{code:"internal",expected:false}});
  } finally {
    controller.abort();
    stockSession?.close();
    builtinAgentRuns.delete(replyId);
    stoppedAgentRuns.delete(replyId);
    timedOutAgentRuns.delete(replyId);
  }
}
/** Reports a failed IPC command or agent control request; the caller rethrows or answers it. */
function reportInvokeFailure(command, error) {
  reportDescribed(() => describeInvokeFailure({ command, error }));
}
/**
 * Reports a failure the user sees as a status (an app update, an install)
 * and marks the error as judged, so the IPC wrapper does not report it again
 * when it is rethrown to the renderer.
 */
function reportMainFailure(name, error, context) {
  reportDescribed(() => describeMainFailure({ name, error, context }));
  try { if (error && typeof error === "object") error.reported = true; } catch { /* frozen */ }
}
// nbc results the classifier in reportNbcResult has judged. An error built
// from one is not reported again, whether the result was reported or expected.
const classifiedNbcResults = new WeakSet();
function nbcResultError(result, error) {
  if (classifiedNbcResults.has(result)) error.reported = true;
  return error;
}
const AGENT_CONTROL_ROUTES = new Set(["/profile/start", "/profile/stop", "/artifact/save", "/project/create", "/project/list", "/project/delete", "/personal-proxies/list"]);
function agentControlAction(request) {
  const action = `agent ${AGENT_CONTROL_ROUTES.has(request.url) ? request.url : "unknown"}`;
  errorReporter.breadcrumb("ipc", action);
  return action;
}

const CODEX_TERMINAL_PROFILE = "nextbrowser";
const CODEX_TERMINAL_PROFILE_CONTENT = `[plugins."browser@openai-bundled"]
enabled = false

[plugins."clawbrowser@clawctl-local"]
enabled = false

[plugins."clawbrowser@clawctl-local".mcp_servers.clawbrowser]
enabled = false
default_tools_approval_mode = "approve"

[plugins."clawbrowser@nbc-local"]
enabled = false

[plugins."clawbrowser@nbc-local".mcp_servers.clawbrowser]
enabled = false
default_tools_approval_mode = "approve"
`;

function browserAgentMcp(binary, automationTraceFile, preferWebMCP) {
  const args = ["--verify-on-start-only", "mcp", ...(automationTraceFile ? ["--automation-trace-file", automationTraceFile] : [])];
  if (!preferWebMCP) return { binary, args, env: {} };
  const directory = app.isPackaged ? path.join(process.resourcesPath, "app.asar.unpacked", "electron") : __dirname;
  return { binary: process.execPath, args: [path.join(directory, "tab-mcp-launcher.cjs"), binary, ...args], env: { ELECTRON_RUN_AS_NODE: "1" } };
}

function codexClawbrowserMCPArgs(nextctlBin, automationTraceFile, workspaceId, preferWebMCP) {
  const launch = browserAgentMcp(nextctlBin, automationTraceFile, preferWebMCP);
  const runtimeEnv = childEnv({
    ...launch.env,
    ...(automationTraceFile ? { NEXTBROWSER_AUTOMATION_TRACE_FILE: automationTraceFile } : {}),
    NEXTBROWSER_WORKSPACE_ID: workspaceId,
  });
  const mcpEnvKeys = [
    ...Object.keys(launch.env),
    "NEXTBROWSER_REQUIRE_VERIFY",
    "NEXTBROWSER_VERIFY_ON_START_ONLY",
    "NEXTBROWSER_PROXY_SAFETY_FILE",
    "NEXTBROWSER_CONFIG_DIR",
    "CLAWBROWSER_CACHE_DIR",
    "CLAWBROWSER_DATA_DIR",
    "CLAWBROWSER_STATE_ROOT",
    "CLAWBROWSER_SESSION_ROOT",
    "NBC_PROFILE_ROOT",
    ...(runtimeEnv.DASBROWSER_BIN ? ["DASBROWSER_BIN"] : []),
    "NEXTBROWSER_WORKSPACE_ID",
    "NBC_SKILL_SERVICE",
    "CLAWBROWSER_API_BASE_URL",
    ...(automationTraceFile ? ["NEXTBROWSER_AUTOMATION_TRACE_FILE"] : []),
    // Codex gives an MCP server only the variables listed here, so nbc mcp
    // needs the proxy variables (the user's, or the system proxy's) named.
    ...proxyEnvNames(runtimeEnv),
  ];
  const mcpEnv = `{${mcpEnvKeys.map((key) => `${key}=${JSON.stringify(runtimeEnv[key])}`).join(",")}}`;
  return [
    "--profile", CODEX_TERMINAL_PROFILE,
    // Codex profiles layer on top of the user's base config. A legacy manual
    // `mcp_servers.clawbrowser` entry would otherwise still start alongside
    // the app-owned server and can close during initialize. Restrict this
    // Nextbrowser-launched process to the MCP server configured below without
    // reading, editing, or deleting the user's persistent Codex config.
    // Both known plugin installs (the legacy clawctl-local and the current
    // nbc-local one) declare their own nested mcp_servers.clawbrowser entry;
    // disabling only the plugin's own top-level `enabled` flag does not stop
    // Codex from still starting that nested server, so each needs its own
    // explicit disable too.
    "-c", "mcp_servers={}",
    "-c", 'plugins."clawbrowser@clawctl-local".enabled=false',
    "-c", 'plugins."clawbrowser@clawctl-local".mcp_servers.clawbrowser.enabled=false',
    "-c", 'plugins."clawbrowser@nbc-local".enabled=false',
    "-c", 'plugins."clawbrowser@nbc-local".mcp_servers.clawbrowser.enabled=false',
    "-c", `mcp_servers.nextbrowser.command=${JSON.stringify(launch.binary)}`,
    "-c", `mcp_servers.nextbrowser.args=${JSON.stringify(launch.args)}`,
    "-c", `mcp_servers.nextbrowser.env=${mcpEnv}`,
    // Codex starts the MCP server itself. Forward the Recorder's ephemeral
    // trace path from the agent process; putting it only in the parent env is
    // not enough when an explicit MCP env allow-list is configured.
    "-c", `mcp_servers.nextbrowser.env_vars=${JSON.stringify(["MULTILOGIN_TOKEN", "NEXTBROWSER_AUTOMATION_TRACE_FILE", "NEXTBROWSER_CONTROL_URL", "NEXTBROWSER_CONTROL_TOKEN", "NEXTBROWSER_WORKSPACE_ID", "NEXTBROWSER_ALLOWED_PROFILES_JSON", "NEXTBROWSER_PROFILE_SCOPE_FILE", "DASBROWSER_BIN"])}`,
    "-c", "mcp_servers.nextbrowser.startup_timeout_sec=30",
    // The app-owned MCP server is already scoped to this workspace. Requiring
    // Codex approval for every call makes normal profile actions unusable.
    "-c", "mcp_servers.nextbrowser.default_tools_approval_mode=auto",
  ];
}

function codexClawbrowserArgs(nextctlBin, automationTraceFile, workspaceId, preferWebMCP) {
  return [
    ...codexClawbrowserMCPArgs(nextctlBin, automationTraceFile, workspaceId, preferWebMCP),
    "--ask-for-approval", "never",
    "--sandbox", "workspace-write",
    "-c", "sandbox_workspace_write.network_access=true",
  ];
}

async function ensureCodexTerminalProfile() {
  const codexDir = String(process.env.CODEX_HOME || path.join(home(), ".codex"));
  await fs.mkdir(codexDir, { recursive: true });
  await fs.writeFile(
    path.join(codexDir, `${CODEX_TERMINAL_PROFILE}.config.toml`),
    CODEX_TERMINAL_PROFILE_CONTENT,
    { encoding: "utf8", mode: 0o600 },
  );
}

function clawbrowserWritableDirs() {
  if (process.platform === "win32") {
    const localAppData = String(process.env.LOCALAPPDATA || path.join(home(), "AppData", "Local"));
    return [
      path.join(localAppData, "Clawbrowser"),
      path.join(localAppData, "Dasbrowser"),
    ];
  }
  return [
    nextbrowserRuntimeRoot(),
    // DasBrowser's Chromium process keeps its runtime state here. Grant only
    // this product directory, never the surrounding Application Support tree.
    path.join(home(), "Library", "Application Support", "Dasbrowser"),
    path.join(home(), ".cache", "clawbrowser"),
    path.join(home(), ".config", "clawbrowser"),
    path.join(home(), ".local", "share", "clawbrowser"),
    path.join(home(), ".local", "state", "clawbrowser"),
  ];
}

const TERMINAL_AGENTS = {
  claude: { binary: "claude", envVar: "CLAUDE_BIN" },
  // Terminal chat runs inside Nextbrowser's dedicated workspace. Let Codex use
  // browser MCP tools without prompting on every call, while retaining a
  // workspace-write filesystem sandbox.
  codex: {
    binary: "codex",
    envVar: "CODEX_BIN",
  },
  hermes: { binary: "hermes", envVar: "HERMES_BIN" },
  kilo: { binary: "kilo", envVar: "KILO_BIN" },
  openclaw: { binary: "openclaw", envVar: "OPENCLAW_BIN" },
  cline: { binary: "cline", envVar: "CLINE_BIN" },
  pi: { binary: "pi", envVar: "PI_BIN" },
  gemini: { binary: "gemini", envVar: "GEMINI_BIN" },
  // The visible agent catalog and Terminal registry must stay in sync.
  antigravity: { binary: "agy", envVar: "AGY_BIN" },
  copilot: { binary: "copilot", envVar: "COPILOT_BIN" },
  qwen: { binary: "qwen", envVar: "QWEN_BIN" },
  opencode: { binary: "opencode", envVar: "OPENCODE_BIN" },
  cursor: { binary: "cursor-agent", envVar: "CURSOR_AGENT_BIN" },
  crush: { binary: "crush", envVar: "CRUSH_BIN" },
  goose: { binary: "goose", envVar: "GOOSE_BIN" },
  aider: { binary: "aider", envVar: "AIDER_BIN" },
  amp: { binary: "amp", envVar: "AMP_BIN" },
  llm: { binary: "llm", envVar: "LLM_BIN" },
  aichat: { binary: "aichat", envVar: "AICHAT_BIN" },
  sgpt: { binary: "sgpt", envVar: "SGPT_BIN" },
  mods: { binary: "mods", envVar: "MODS_BIN" },
  gptme: { binary: "gptme", envVar: "GPTME_BIN" },
  cody: { binary: "cody", envVar: "CODY_BIN" },
  plandex: { binary: "plandex", envVar: "PLANDEX_BIN" },
  codebuff: { binary: "codebuff", envVar: "CODEBUFF_BIN" },
  interpreter: { binary: "interpreter", envVar: "INTERPRETER_BIN" },
  amazonq: { binary: "q", envVar: "Q_BIN" },
  continue: { binary: "cn", envVar: "CN_BIN" },
  droid: { binary: "droid", envVar: "DROID_BIN" },
};

// Some older renderer bundles persisted aliases rather than catalog ids. Keep
// Terminal startup backwards compatible so a partial desktop update cannot
// leave a visible agent impossible to open.
const TERMINAL_AGENT_ALIASES = Object.freeze({
  "antigravity-cli": "antigravity",
  agy: "antigravity",
  "github-copilot": "copilot",
});

function terminalAgentId(value) {
  const requested = String(value || "").trim().toLowerCase();
  return TERMINAL_AGENT_ALIASES[requested] || requested;
}

function home() { return os.homedir(); }
function localAgentWorkspace() { return devStorage ? path.join(devStorage.userData, "agent-workspace") : agentWorkspaceDir(home()); }
function legacyAppRuntimeRoot() { return path.join(app.getPath("userData"), "runtime"); }
function nextbrowserRuntimeRoot() {
  if (devStorage) return devStorage.runtime;
  return process.platform === "darwin"
    ? path.join(home(), ".nextbrowser", "runtime")
    : legacyAppRuntimeRoot();
}
// plainRunDir is the working directory of a one-shot agent call that must meet
// no project settings: no CLAUDE.md, no .mcp.json, nothing a workspace carries.
async function plainRunDir() {
  const dir = path.join(nextbrowserRuntimeRoot(), "plain-runs");
  await fs.mkdir(dir, { recursive: true });
  return dir;
}
function childEnv(extra = {}) {
  const runtimeRoot = nextbrowserRuntimeRoot();
  const commandPaths = [...(verifiedNextctlBin ? [path.dirname(verifiedNextctlBin)] : []), managedNextctlRoot(), ...searchDirs()];
  const clawbrowserBin = resolveBrowserRuntime({
    platform: process.platform,
    homeDir: home(),
    env: process.env,
    runtimeRoot,
  });
  const dasbrowserBin = resolveDasbrowserRuntime({
    platform: process.platform,
    homeDir: home(),
    env: process.env,
    runtimeRoot,
  });
  return {
    ...process.env,
    ...systemProxyEnv,
    // The managed CLI is intentionally outside the user's global PATH. Agent
    // terminals still need to resolve `nextctl` exactly like app-owned calls.
    PATH: [...new Set(commandPaths)].join(path.delimiter),
    NEXTBROWSER_CONFIG_DIR: path.join(runtimeRoot, "config"),
    CLAWBROWSER_CACHE_DIR: path.join(runtimeRoot, "cache"),
    CLAWBROWSER_DATA_DIR: path.join(runtimeRoot, "data"),
    CLAWBROWSER_STATE_ROOT: path.join(runtimeRoot, "state"),
    CLAWBROWSER_SESSION_ROOT: path.join(runtimeRoot, "sessions"),
    NBC_PROFILE_ROOT: path.join(runtimeRoot, "profiles"),
    NBC_SKILL_SERVICE: process.env.NBC_SKILL_SERVICE || entityBackendURL(process.env),
    CLAWBROWSER_API_BASE_URL: runtimeAPIBaseURL(process.env),
    ...(clawbrowserBin ? { CLAWBROWSER_BIN: clawbrowserBin } : {}),
    ...(dasbrowserBin ? { DASBROWSER_BIN: dasbrowserBin } : {}),
    ...(multiloginAutomationToken ? { MULTILOGIN_TOKEN: multiloginAutomationToken } : {}),
    ...extra,
    NEXTBROWSER_REQUIRE_VERIFY: "",
    // The desktop owns CLI updates. A background CLI self-update must not
    // replace the verified executable halfway through a profile launch.
    NBC_AUTO_UPDATE: "0",
    NEXTBROWSER_VERIFY_ON_START_ONLY: "1",
    NEXTBROWSER_PROXY_SAFETY_FILE: "",
  };
}
function terminalEnv(extra = {}) {
  return Object.fromEntries(
    Object.entries(childEnv({ TERM: "xterm-256color", COLORTERM: "truecolor", ...extra }))
      .filter(([, value]) => typeof value === "string"),
  );
}
function commandSpec(binary, args) {
  const ext = path.extname(binary).toLowerCase();
  if (process.platform === "win32" && [".cmd", ".bat"].includes(ext)) return { file: "cmd.exe", args: ["/D", "/S", "/C", binary, ...args] };
  if (process.platform === "win32" && ext === ".ps1") return { file: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", binary, ...args] };
  return { file: binary, args };
}
async function run(binary, args, extraEnv = {}, options = {}) {
  await refreshSystemProxyEnv();
  const spec = commandSpec(binary, args);
  const observed = isNextctlBinary(binary);
  const startedAt = Date.now();
  let outcome = {};
  const result = await runCommand(spec.file, spec.args, {
    env: childEnv(extraEnv),
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    requestId: options.requestId,
    timeoutMs: options.timeoutMs,
    signal: options.signal,
    onStdout: options.onStdout,
    onStderr: options.onStderr,
    ...(observed ? { onSettled: (settled) => { outcome = settled; } } : {}),
  });
  if (observed) {
    reportNbcResult(args, result, outcome, Date.now() - startedAt);
    classifiedNbcResults.add(result);
  }
  return result;
}
// Scanning every known Clawbrowser profile (a machine can accumulate dozens
// over time) by spawning one `nbc` process per profile, all at once, can
// starve the system enough that an actually-running profile's own status or
// stop call times out under the contention. Route those scans through a
// shared limiter instead of Promise.all-ing them unbounded.
function createConcurrencyLimiter(maxConcurrent) {
  let active = 0;
  const queue = [];
  const runNext = () => {
    if (active >= maxConcurrent || !queue.length) return;
    active += 1;
    const { task, resolve, reject } = queue.shift();
    task().then(resolve, reject).finally(() => {
      active -= 1;
      runNext();
    });
  };
  return (task) => new Promise((resolve, reject) => {
    queue.push({ task, resolve, reject });
    runNext();
  });
}
const clawbrowserSessionScanLimiter = createConcurrencyLimiter(5);
async function nextctlHasSkill(binary) {
  const r = await run(binary, ["--help"]); return `${r.stdout}\n${r.stderr}`.includes("\n  skill");
}
async function nextctlHasAutomationTrace(binary) {
  if (!nextctlAutomationTraceSupport.has(binary)) {
    // The internal Recorder flag is intentionally hidden from --help. Probe
    // parsing with a relative path: supporting builds reject it as non-absolute,
    // while older builds reject the flag itself before starting the MCP server.
    // A fresh binary without this app's isolated credential can reject auth
    // after parsing; that also proves Cobra accepted the flag.
    nextctlAutomationTraceSupport.set(binary, run(binary, ["mcp", "--automation-trace-file", "nextbrowser-capability-probe"], {}, { timeoutMs: 5_000 })
      .then((result) => /automation trace file must be an absolute path|API_KEY_REQUIRED|Missing (?:Clawbrowser|Nextbrowser) API key/i.test(`${result.stdout}\n${result.stderr}`))
      .catch(() => false));
  }
  return nextctlAutomationTraceSupport.get(binary);
}
// An `nbc mcp` runner (replay, recorder, element picker) that could not start
// or ended on its own goes through the nbc classifier like any nbc call.
function reportRunnerExit(result, outcome, durationMs) {
  reportNbcResult(["mcp"], result, outcome, durationMs);
}
function setNextctlInstallStatus(status, patch = {}) {
  // installedAt (when this app last installed the CLI) survives the "ready"
  // that every later resolve sets, so the startup splash can tell a first run
  // that just installed the CLI from one that found it.
  nextctlInstallStatus = { status, ...patch, ...(nextctlInstalledAt ? { installedAt: nextctlInstalledAt } : {}), updatedAt: Date.now() };
  emit("nextctl:install", nextctlInstallStatus);
}
function setBrowserRuntimeInstallStatus(runtime, status, patch = {}) {
  browserRuntimeInstallStatus = { runtime, status, ...patch, updatedAt: Date.now() };
  emit("browser-runtime:install", browserRuntimeInstallStatus);
}
function runtimeInstallRequestId(value) {
  const requestId = String(value || "").trim();
  return requestId ? requestId.slice(0, 128) : "";
}
function beginBrowserRuntimeInstall(requestId) {
  const id = runtimeInstallRequestId(requestId);
  if (!id) return { id: "", controller: undefined };
  const controller = new AbortController();
  browserRuntimeInstallAbortControllers.set(id, controller);
  return { id, controller };
}
function finishBrowserRuntimeInstall(requestId, controller) {
  const id = runtimeInstallRequestId(requestId);
  if (id && browserRuntimeInstallAbortControllers.get(id) === controller) browserRuntimeInstallAbortControllers.delete(id);
}
function cancelBrowserRuntimeInstall(requestId) {
  const controller = browserRuntimeInstallAbortControllers.get(runtimeInstallRequestId(requestId));
  if (!controller) return false;
  controller.abort();
  return true;
}
function setBrowserRuntimeUpdateStatus(status) {
  browserRuntimeUpdateStatus = status;
  emit("browser-runtime:update", browserRuntimeUpdateStatus);
}
function setBrowserRuntimeUpdateInstallStatus(status, patch = {}) {
  browserRuntimeUpdateInstallStatus = {
    ...browserRuntimeUpdateInstallStatus,
    status,
    ...patch,
    updatedAt: Math.max(Date.now(), (browserRuntimeUpdateInstallStatus.updatedAt || 0) + 1),
  };
  emit("browser-runtime:update-install", browserRuntimeUpdateInstallStatus);
}
function legacyManagedNextctlRoot() { return path.join(app.getPath("userData"), "managed-nextctl"); }
function managedNextctlRoot() {
  if (devStorage) return devStorage.nextctl;
  return process.platform === "darwin"
    ? path.join(home(), ".nextbrowser", "managed-nextctl")
    : legacyManagedNextctlRoot();
}
function managedNextctlBin() {
  return process.platform === "win32"
    ? path.join(managedNextctlRoot(), "nextctl.exe")
    : path.join(managedNextctlRoot(), "nextctl");
}
function nextctlPlatformArchive() {
  const arch = os.arch();
  const translated = process.platform === "darwin" && arch === "x64" && runningUnderRosetta(execFileSync);
  return platformNextctlArchive({ platform: process.platform, arch, translated });
}
function findNextctlInTree(root) {
  return findBinaryUnderRoots("nextctl", [root]) || findBinaryUnderRoots("nbc", [root]);
}
async function downloadFile(url, target, options = {}) {
  if (options.onProgress) return downloadUpdateFile({ fetchImpl: systemProxy.fetch, url, target, ...options });
  const response = await systemProxy.fetch(url, { signal: options.signal });
  if (!response.ok) throw new Error(`Download failed (${response.status})`);
  const buffer = Buffer.from(await response.arrayBuffer());
  await fs.writeFile(target, buffer);
}
async function extractArchive(archive, kind, targetDir) {
  await fs.rm(targetDir, { recursive: true, force: true });
  await fs.mkdir(targetDir, { recursive: true });
  if (kind === "tar") {
    const result = await run("tar", ["-xzf", archive, "-C", targetDir]);
    if (result.code !== 0) throw new Error((result.stderr || result.stdout || "tar extraction failed").trim());
    return;
  }
  if (process.platform === "win32") {
    const result = await run(path.join(process.env.SystemRoot, "System32", "tar.exe"), ["-xf", archive, "-C", targetDir]);
    if (result.code !== 0) throw new Error((result.stderr || result.stdout || "zip extraction failed").trim());
    return;
  }
  const result = await run("unzip", ["-q", archive, "-d", targetDir]);
  if (result.code !== 0) throw new Error((result.stderr || result.stdout || "zip extraction failed").trim());
}
// The first start of a freshly downloaded nbc is slow on Windows: the binary is
// not code-signed, so Defender scans it before it runs (one first start took
// 3.1 s of the usual 5-second probe budget). A healthy first run must not fail
// on that, so the probes of a new download get more time.
const NEW_NEXTCTL_PROBE_TIMEOUT_MS = 30_000;
async function installManagedNextctl() {
  if (nextctlInstallPromise) return nextctlInstallPromise;
  nextctlInstallPromise = (async () => {
    // The stage tells the startup splash (and its report) where a slow first
    // run spends its time.
    setNextctlInstallStatus("downloading", { stage: "download" });
    const archive = nextctlPlatformArchive();
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-nextctl-"));
    const archivePath = path.join(tempDir, archive.name);
    try {
      await downloadFile(`${NEXTCTL_RELEASE_BASE}/${archive.name}`, archivePath);
      setNextctlInstallStatus("installing", { stage: "extract" });
      const extractDir = path.join(tempDir, "extract");
      await extractArchive(archivePath, archive.kind, extractDir);
      const extracted = findNextctlInTree(extractDir);
      if (!extracted) throw new Error("Downloaded nextctl archive did not contain a nextctl binary.");
      setNextctlInstallStatus("installing", { stage: "verify" });
      // Reject incompatible releases before replacing an installed binary.
      await requireCompatibleNextctl(extracted, { timeoutMs: NEW_NEXTCTL_PROBE_TIMEOUT_MS });
      await fs.mkdir(managedNextctlRoot(), { recursive: true });
      await fs.copyFile(extracted, managedNextctlBin());
      if (process.platform !== "win32") await fs.chmod(managedNextctlBin(), 0o755);
      await requireCompatibleNextctl(managedNextctlBin(), { timeoutMs: NEW_NEXTCTL_PROBE_TIMEOUT_MS });
      const version = await readCLIVersion(managedNextctlBin(), run);
      nextctlInstalledAt = Date.now();
      setNextctlInstallStatus("ready", { path: managedNextctlBin(), version });
      return managedNextctlBin();
    } catch (error) {
      setNextctlInstallStatus("failed", { message: error?.message || String(error) });
      reportMainFailure("NEXTCTL_INSTALL_FAILED", error);
      throw error;
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
      nextctlInstallPromise = null;
    }
  })();
  return nextctlInstallPromise;
}
async function resolveNextctl() {
  if (process.env.NEXTCTL_BIN && launchable(expand(process.env.NEXTCTL_BIN))) return expand(process.env.NEXTCTL_BIN);
  const candidates = [];
  const dev = path.join(home(), "projects/ClawBrowser/nextctl/bin/nextctl");
  const nbcDev = path.join(home(), "projects/ClawBrowser/nextctl/bin/nbc");
  if (!app.isPackaged) {
    if (launchable(dev)) candidates.push(dev);
    if (launchable(nbcDev)) candidates.push(nbcDev);
  }
  const managed = managedNextctlBin(); if (launchable(managed)) candidates.push(managed);
  if (launchable(dev)) candidates.push(dev);
  for (const dir of searchDirs()) for (const name of executableNames("nextctl")) { const f = path.join(dir, name); if (launchable(f)) candidates.push(f); }
  if (launchable(nbcDev)) candidates.push(nbcDev);
  for (const dir of searchDirs()) for (const name of executableNames("nbc")) { const f = path.join(dir, name); if (launchable(f)) candidates.push(f); }
  for (const candidate of [...new Set(candidates)]) if (await nextctlHasSkill(candidate)) return candidate;
  return candidates[0] || null;
}
// The probe's nbc result is classified in run(), so a refusal is not reported
// again by whoever rethrows it.
async function requireCompatibleNextctl(binary, options) {
  try {
    await requireVerificationCapableCLI(binary, run, options);
  } catch (error) {
    if (binary) error.reported = true;
    throw error;
  }
}
async function resolveOrInstallNextctl() {
  const existing = await resolveNextctl();
  if (existing) {
    await requireCompatibleNextctl(existing);
    verifiedNextctlBin = existing;
    setNextctlInstallStatus("ready", { path: existing });
    return existing;
  }
  const installed = await installManagedNextctl();
  await requireCompatibleNextctl(installed);
  verifiedNextctlBin = installed;
  return installed;
}

async function executeNextctl(commandArgs, options = {}) {
  return executeNextctlRaw(commandArgs, options);
}

async function executeNextctlRaw(commandArgs, options = {}) {
  const bin = await resolveOrInstallNextctl();
  if (!bin) throw new Error("nextctl not found. Install Clawbrowser CLI or set NEXTCTL_BIN.");
  let adaptedArgs = commandArgs;
  const browserRuntime = requestedBrowserRuntime(adaptedArgs);
  if (browserRuntime === "clawbrowser" && requiresBrowserRuntime(adaptedArgs) && clawbrowserRuntimeUpdateActive) {
    throw userError("Clawbrowser cannot start while its runtime update is being installed. Retry after the update finishes.");
  }
  const clawbrowserLaunch = browserRuntime === "clawbrowser" && requiresBrowserRuntime(adaptedArgs);
  if (clawbrowserLaunch) clawbrowserRuntimeLaunches += 1;
  try {
    if (browserRuntime === "multilogin") await initializeMultiloginCredential();
    if (browserRuntime === "dasbrowser") {
      // Reading status (including the first workspace refresh) must not
      // install another browser behind the user's back.
      const executable = requiresBrowserRuntime(adaptedArgs)
        ? await ensureDasbrowserRuntime({ requestId: options.requestId })
        : resolveDasbrowserRuntime(dasbrowserRuntimeOptions());
      adaptedArgs = adaptDasbrowserArgs(adaptedArgs, executable);
    } else if (browserRuntime === "clawbrowser" && requiresBrowserRuntime(adaptedArgs)) {
      await ensureClawbrowserRuntime(options.requestId);
    } else if (browserRuntime === "camoufox" && requiresBrowserRuntime(adaptedArgs)
      && (browserRuntimeInstaller?.pending("camoufox") || !(await installedCamoufoxExecutable()))) {
      await prepareMissingBrowser("camoufox", options.requestId);
    }
    const meter = !isDevBuild && ["win32", "darwin"].includes(process.platform) && browserRuntime === "clawbrowser"
      && !options.extraEnv?.NBC_PROFILE_ROOT && !options.extraEnv?.NEXTBROWSER_CONFIG_DIR
      ? await prepareProxyMeter({
          args: adaptedArgs, profileRoot: path.join(nextbrowserRuntimeRoot(), "profiles"),
          accountForLaunch: runtimeBackendEndpoint, writeTotals: personalProxyOutbox.write, nativeProxyMeters,
        }).catch(() => undefined)
      : undefined;
    // Quitting cancels commands by request id, so every launch needs one.
    const launchOptions = requiresBrowserRuntime(adaptedArgs) && !options.requestId
      ? { ...options, requestId: `launch:${randomUUID()}` } : options;
    try {
      if (browserStopPromise && requiresBrowserRuntime(adaptedArgs)) throw userError("Nextbrowser is closing.");
      const extraEnv = { ...options.extraEnv, NBC_DESKTOP_PROXY_METER: meter?.token ?? "" };
      const result = await run(bin, ["--verify-on-start-only", ...adaptedArgs], extraEnv, launchOptions);
      if (result.code !== 0) meter?.close();
      return result;
    } catch (error) {
      meter?.close();
      throw error;
    }
  } finally {
    if (clawbrowserLaunch) clawbrowserRuntimeLaunches -= 1;
  }
}

function sendControlResponse(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(body));
}

// The agent relays this body to the user, so it leads with a readable
// message and keeps the raw nextctl result under diagnostics. The same Ref
// is written to profile-start.log beside crash.log and sent in the error
// report, so support can find it.
async function sendHostProfileFailure(response, { action, profile, runtime, startedAt }, { result, error }) {
  const loopbackSystemProxy = action === "start" ? await systemProxyIsLoopback().catch(() => false) : false;
  const failure = describeProfileStartFailure({ action, profile, runtime, result, error, durationMs: Date.now() - startedAt, loopbackSystemProxy });
  reportDescribed(() => describeProfileFailureEvent(failure));
  const logFile = logProfileStartFailure(dataDir(), failure, {
    appVersion: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
  });
  console.error(`[PROFILE_${action.toUpperCase()}_FAILED] ${failure.error.ref} ${profile} (${runtime}): ${failure.error.code} exit=${failure.diagnostics.exitCode} nextctl=${failure.diagnostics.nextctlCode || "-"} ${failure.diagnostics.nextctlMessage || failure.diagnostics.stderr || ""} — see ${logFile}`);
  sendControlResponse(response, 500, failure);
}

async function ensureAgentControlServer() {
  if (agentControlServer) {
    if (!agentControlServer.listening) await require('node:events').once(agentControlServer, 'listening');
    return `http://127.0.0.1:${agentControlServer.address().port}`;
  }
  agentControlServer = http.createServer((request, response) => reportingContext.run({ action: agentControlAction(request) }, () => {
    const controlAction = reportingContext.getStore().action;
    // Set once the request names a profile, so a host error thrown while
    // starting it is still reported for that profile.
    let hostProfile;
    void (async () => {
      const action = request.url === "/profile/start" ? "start" : request.url === "/profile/stop" ? "stop" : "";
      if (request.url === stockMcp.endpoint) return stockTools().serve(request, response);
      if (request.url === miniAppMcp.endpoint) {
        const token = /^Bearer (.+)$/i.exec(request.headers.authorization || '')?.[1];
        const record = agentControlArtifactScopes.get(token);
        const scope = record?.miniApps ?? record?.comparison?.scope;
        const current = () => {
          const active = agentControlArtifactScopes.get(token);
          return !!scope && (active?.miniApps ?? active?.comparison?.scope) === scope &&
            !scope.window.isDestroyed() && miniApps().agentScope(scope.window.webContents, scope.workspaceId) === scope;
        };
        return miniAppMcp.serve(request, response, current() && ((name, args) => {
          if (!current()) throw Error('The account or workspace changed. Start a new agent turn.');
          if (name === 'get_session_settings') return record.desktopSettings;
          if (name.startsWith('harness2_') && record.comparison) {
            if (agentControlArtifactScopes.get(token)?.comparison !== record.comparison) throw Error('The conversation changed. Start a new comparison.');
            const result = record.comparison.run(name, args);
            if (record.replyId) emit('agent:step', [record.replyId, {
              harness2_propose:'Harness²: comparing two approaches',
              harness2_probe:'Harness²: checking the evidence for an approach',
              harness2_compose:'Harness²: comparison complete',
            }[name]]);
            return result;
          }
          return miniApps().agentTool(scope, name, args, current, record.conversationId);
        }), {apps:!!record?.miniApps, comparisons:!!record?.comparison});
      }
      const artifactSave = request.url === "/artifact/save";
      const projectCreate = request.url === "/project/create";
      const projectList = request.url === "/project/list";
      const personalProxiesList = request.url === "/personal-proxies/list";
      const projectDelete = request.url === "/project/delete";
      if (request.method !== "POST" || (!action && !artifactSave && !projectCreate && !projectList && !projectDelete && !personalProxiesList)) {
        sendControlResponse(response, 404, { ok: false, error: "not_found" });
        return;
      }
      const token = String(request.headers.authorization || "").replace(/^Bearer\s+/i, "");
      const profileScope = agentControlScopes.get(token);
      const artifactScope = agentControlArtifactScopes.get(token);
      if ((action && !profileScope) || ((artifactSave || projectCreate || projectList || projectDelete || personalProxiesList) && !artifactScope)) {
        sendControlResponse(response, 401, { ok: false, error: "unauthorized" });
        return;
      }
      let raw = "";
      for await (const chunk of request) {
        raw += chunk;
        if (raw.length > (artifactSave ? AGENT_ARTIFACT_BODY_LIMIT : 8192)) throw new Error("request_too_large");
      }
      let payload;
      try {
        payload = parseAgentControlBody(raw);
      } catch (error) {
        // The agent can correct its command from this answer. The failure is
        // still reported: it means a shell changed the command the app gave.
        reportInvokeFailure(controlAction, error);
        sendControlResponse(response, 400, {
          ok: false,
          error: "invalid_request_body",
          message: "Nextbrowser could not read this request body. Run the exact command from your instructions without changing its quoting; on Windows use curl.exe.",
        });
        return;
      }
      if (personalProxiesList) {
        const proxies = await listPersonalProxies({ env: childEnv() }, reportPersonalProxyInventory);
        sendControlResponse(response, 200, { ok: true, proxies: proxies.map(({ id, name }) => ({ id, name })) });
        return;
      }
      if (projectList) {
        const projects = await workspaceProjects(artifactScope, { env: childEnv() });
        sendControlResponse(response, 200, { ok: true, projects });
        return;
      }
      if (projectDelete) {
        let project;
        try {
          project = await deleteWorkspaceProject(artifactScope, payload, { env: childEnv() });
        } catch (error) {
          const message = String(error?.message || "Project deletion failed.");
          const invalidSelector = /^(Specify one project|Project not found|More than one project|Project ID and name|The active agent)/.test(message);
          if (!invalidSelector) reportInvokeFailure(controlAction, error);
          sendControlResponse(response, invalidSelector ? 400 : 500, { ok: false, error: "project_delete_failed", message });
          return;
        }
        emit("project:host-deleted", [project.id, artifactScope.workspaceId]);
        sendControlResponse(response, 200, { ok: true, ...project, workspace_id: artifactScope.workspaceId });
        return;
      }
      if (projectCreate) {
        const title = String(payload.name || "").trim();
        const mode = payload.mode === "terminal" ? "terminal" : "chat";
        if (!title || [...title].length > 200) {
          sendControlResponse(response, 400, { ok: false, error: "invalid_project_name", message: "Project name must contain 1–200 characters." });
          return;
        }
        const id = randomUUID();
        const timestamp = new Date().toISOString();
        const document = {
          id, title, agent: artifactScope.agentId, messages: [],
          createdAt: timestamp, updatedAt: timestamp, executionTarget: "local",
          chatMode: mode, profileNames: [], profileToolsets: {},
          workspaceId: artifactScope.workspaceId,
        };
        await putProject(id, {
          title, agent: document.agent, chat_mode: mode,
          workspace_id: artifactScope.workspaceId, document, base_revision: 0,
        }, { env: childEnv() });
        emit("project:host-created", [id, artifactScope.workspaceId]);
        sendControlResponse(response, 200, { ok: true, id, name: title, workspace_id: artifactScope.workspaceId });
        return;
      }
      if (artifactSave) {
        if (payload.content == null || (typeof payload.content === "string" && !payload.content.trim())) {
          sendControlResponse(response, 400, {
            ok: false,
            error: "artifact_content_missing",
            message: "No artifact content was received. If curl uses --data-binary @-, attach a heredoc or stdin body to the same command.",
          });
          return;
        }
        const recorderHasData = await activeAutomationRecordingHasDataAction();
        let result = artifactScope.pendingArtifact;
        if (!result) {
          result = await saveAgentArtifact({
            workspaceId: artifactScope.workspaceId,
            payload,
            store: localAutomationArtifacts(),
          });
        }
        if (!recorderHasData) {
          artifactScope.pendingArtifact = result;
          sendControlResponse(response, 409, {
            ok: false,
            error: "artifact_saved_recording_incomplete",
            artifactSaved: true,
            artifact: result.artifact,
            message: "The local artifact is saved, but Recorder has no deterministic data step. Call extract, paginate_extract, tabs_extract, or a read-only evaluate for the exact final dataset, then repeat this same artifact request once; it will confirm without creating a duplicate.",
          });
          return;
        }
        artifactScope.pendingArtifact = undefined;
        recordAutomationToolAction("save_artifact", {
          source: "last_result",
          format: String(payload.format || result.artifact?.extension || "json").replace(/^\./, ""),
          name: String(result.artifact?.name || payload.name || "workflow-result.json"),
          contract: buildArtifactDataContract(payload.content, payload.format || result.artifact?.extension || "json"),
        });
        sendControlResponse(response, 200, { ok: true, artifact: result.artifact });
        return;
      }
      const profile = resolveScopedProfile(profileScope, payload.profile);
      const profileAccess = profileScope.get(profile);
      if (!profileAccess) {
        sendControlResponse(response, 403, describeProfileRequestRejection("profile_outside_workspace", String(payload.profile || "")));
        return;
      }
      const ownerId = agentControlProfileOwners.get(profile) || profileAccess.ownerConversationId;
      if (ownerId && ownerId !== profileAccess.conversationId) {
        sendControlResponse(response, 409, describeProfileRequestRejection("profile_in_use_by_another_chat", profile));
        return;
      }
      hostProfile = { action, profile, runtime: profileAccess.runtime, startedAt: Date.now() };
      const result = await executeNextctl([
        action, "--profile", profile, "--runtime", profileAccess.runtime, "--format", "json",
      ], { timeoutMs: 240_000 });
      if (result.code !== 0) {
        await sendHostProfileFailure(response, hostProfile, { result });
        return;
      }
      if (action === "start") agentControlProfileOwners.set(profile, profileAccess.conversationId);
      else agentControlProfileOwners.delete(profile);
      emit(action === "start" ? "profile:host-started" : "profile:host-stopped", [profile, profileAccess.conversationId]);
      let output;
      try { output = JSON.parse(result.stdout); } catch { output = undefined; }
      sendControlResponse(response, 200, {
        ok: true,
        code: result.code,
        ...(output ? { data: output.data } : { stdout: result.stdout }),
        stderr: result.stderr,
      });
    })().catch((error) => {
      if (response.headersSent) return;
      if (hostProfile) {
        void sendHostProfileFailure(response, hostProfile, { error }).catch(() => {
          if (!response.headersSent) sendControlResponse(response, 500, { ok: false, error: "start_failed" });
        });
      }
      else {
        reportInvokeFailure(controlAction, error);
        sendControlResponse(response, 500, { ok: false, error: error?.message || "start_failed" });
      }
    });
  }));
  try {
    const ready = require('node:events').once(agentControlServer, 'listening');
    agentControlServer.listen(0, "127.0.0.1");
    await ready;
    return `http://127.0.0.1:${agentControlServer.address().port}`;
  } catch (error) {
    agentControlServer = null;
    throw error;
  }
}
async function prepareMissingBrowser(runtime, requestId) {
  const installer = runtimeInstaller();
  const { id, controller } = beginBrowserRuntimeInstall(requestId);
  try {
    const result = await (installer.pending(runtime) || installer.install([runtime], { missingOnly: true }));
    controller?.signal.throwIfAborted();
    const item = result.items.find((item) => item.runtime === runtime);
    if (item?.status !== "ready") throw new Error(item?.errors?.[0]?.message || item?.message || `Could not install ${runtime}.`);
  } finally {
    finishBrowserRuntimeInstall(id, controller);
  }
}
async function ensureClawbrowserRuntime(requestId) {
  const runtimeOptions = {
    platform: process.platform,
    homeDir: home(),
    env: process.env,
    runtimeRoot: nextbrowserRuntimeRoot(),
  };
  const existing = resolveBrowserRuntime(runtimeOptions);
  if (existing && !browserRuntimeInstaller?.pending("clawbrowser")) return existing;
  await prepareMissingBrowser("clawbrowser", requestId);
  const installed = resolveBrowserRuntime(runtimeOptions);
  if (!installed) throw new Error("Clawbrowser setup finished without a browser executable.");
  return installed;
}
function dasbrowserRuntimeOptions() {
  return {
    platform: process.platform,
    homeDir: home(),
    env: process.env,
    runtimeRoot: nextbrowserRuntimeRoot(),
  };
}
async function officialDasbrowserDownloadUrl(options = {}) {
  const fallback = DASBROWSER_DOWNLOADS[process.platform];
  if (!fallback) throw new Error(`DasBrowser is not available for ${process.platform}.`);
  try {
    const response = await systemProxy.fetch("https://www.dasbrowser.com/download", { signal: options.signal });
    if (!response.ok) return fallback;
    const html = await response.text();
    return officialDasbrowserURLFromHTML(html, process.platform, fallback);
  } catch {
    return fallback;
  }
}
async function ensureDasbrowserRuntime({ force = false, reportStatus = true, requestId, signal, onProgress } = {}) {
  const options = dasbrowserRuntimeOptions();
  const existing = resolveDasbrowserRuntime(options);
  if (existing && !force) return existing;
  if (dasbrowserInstallPromise) return dasbrowserInstallPromise;

  dasbrowserInstallPromise = (async () => {
    const install = beginBrowserRuntimeInstall(requestId);
    const installSignal = signal || install.controller?.signal;
    if (process.platform === "darwin" && process.arch !== "arm64") {
      throw userError("The official DasBrowser download currently supports Apple Silicon Macs only.");
    }
    if (process.platform !== "darwin" && process.platform !== "win32") {
      throw userError("DasBrowser is currently available only for macOS and Windows.");
    }
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-dasbrowser-"));
    // What the Windows setup reported, for the error when no browser appears.
    let setup;
    try {
      const url = await officialDasbrowserDownloadUrl({ signal: installSignal });
      const downloading = (progress) => onProgress?.({ phase: "downloading", canCancel: true, ...progress, message: "Downloading DasBrowser…" });
      if (reportStatus) setBrowserRuntimeInstallStatus("dasbrowser", "downloading", { requestId: install.id });
      if (process.platform === "darwin") {
        const image = path.join(tempDir, "dasbrowser.dmg");
        const mount = path.join(tempDir, "mount");
        await fs.mkdir(mount, { recursive: true });
        await downloadFile(url, image, { signal: installSignal, ...(onProgress ? { onProgress: downloading } : {}) });
        installSignal?.throwIfAborted();
        onProgress?.({ phase: "installing", percent: undefined, canCancel: false, message: "Installing DasBrowser. Installation must finish before stopping." });
        if (reportStatus) setBrowserRuntimeInstallStatus("dasbrowser", "installing", { requestId: install.id });
        const attached = await run("hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, image], {}, { requestId: install.id, timeoutMs: 120_000 });
        if (attached.code !== 0) throw new Error((attached.stderr || attached.stdout || "Could not mount DasBrowser installer.").trim());
        try {
          const source = path.join(mount, "Dasbrowser.app");
          const target = path.join(nextbrowserRuntimeRoot(), "data", "Dasbrowser.app");
          await fs.mkdir(path.dirname(target), { recursive: true });
          await fs.rm(target, { recursive: true, force: true });
          await fs.cp(source, target, dasbrowserAppCopyOptions());
          const signature = await run("codesign", ["--verify", "--deep", "--strict", target], {}, { requestId: install.id, timeoutMs: 120_000 });
          if (signature.code !== 0) {
            await fs.rm(target, { recursive: true, force: true });
            throw new Error("The downloaded DasBrowser app failed macOS signature verification.");
          }
        } finally {
          await run("hdiutil", ["detach", mount, "-force"], {}, { requestId: install.id, timeoutMs: 30_000 }).catch(() => undefined);
        }
      } else {
        const installer = path.join(tempDir, "DasbrowserSetup.exe");
        await downloadFile(url, installer, { signal: installSignal, ...(onProgress ? { onProgress: downloading } : {}) });
        installSignal?.throwIfAborted();
        onProgress?.({ phase: "installing", percent: undefined, canCancel: false, message: "Installing DasBrowser. Installation must finish before stopping." });
        if (reportStatus) setBrowserRuntimeInstallStatus("dasbrowser", "installing", { requestId: install.id });
        const setupStartedAt = Date.now();
        const installed = await run(installer, ["--silent", "--install"], {}, { requestId: install.id, timeoutMs: 10 * 60 * 1000 });
        setup = { exitCode: installed.code, durationMs: Date.now() - setupStartedAt };
        if (installed.code === -1 && /^Command cancelled/i.test(String(installed.stderr || ""))) throw new Error("Command cancelled.");
        if (installed.code !== 0) {
          throw new Error(dasbrowserSetupFailureMessage({ ...setup, output: installed.stderr || installed.stdout, homeDir: options.homeDir, env: options.env }));
        }
        // The setup installs synchronously (the browser is in place before it
        // exits); the short wait only covers a slow file system or scanner.
        for (let attempt = 0; attempt < 30 && !resolveDasbrowserRuntime(options); attempt += 1) {
          await new Promise((resolve) => setTimeout(resolve, 1_000));
        }
      }
      const executable = resolveDasbrowserRuntime(options);
      if (!executable) throw new Error(dasbrowserNotFoundMessage({ ...options, setup }));
      const releaseVersion = dasbrowserReleaseVersion(url);
      if (releaseVersion) {
        // The note only backs up the version the installed browser reports
        // itself, so failing to write it must not fail a working install.
        await writeDasbrowserReleaseMarker(nextbrowserRuntimeRoot(), { version: releaseVersion, url })
          .catch((error) => console.warn("[DASBROWSER_RELEASE_NOTE_FAILED]", error?.message || error));
      }
      if (reportStatus) setBrowserRuntimeInstallStatus("dasbrowser", "ready");
      return executable;
    } catch (error) {
      if (install.controller?.signal.aborted) throw new Error("Command cancelled.");
      throw error;
    } finally {
      finishBrowserRuntimeInstall(install.id, install.controller);
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  })().catch((error) => {
    if (reportStatus) {
      setBrowserRuntimeInstallStatus("dasbrowser", "failed");
      reportMainFailure("BROWSER_RUNTIME_INSTALL_FAILED", error, { runtime: "dasbrowser" });
    }
    throw error;
  }).finally(() => {
    dasbrowserInstallPromise = null;
  });
  return dasbrowserInstallPromise;
}
function dataDir() { return path.join(app.getPath("userData")); }
let appSettingsFile;
function appSettings() {
  appSettingsFile ??= createAppSettings({
    file: path.join(dataDir(), APP_SETTINGS_FILE),
    onError: (error) => console.warn("[app_settings] could not read the settings file", error),
  });
  return appSettingsFile;
}
/** How large an append-only app-data file may grow before it is rotated. */
const APP_DATA_APPEND_LIMIT_BYTES = 16 * 1024 * 1024;
function githubStarsCachePath() { return path.join(dataDir(), "github-stars.json"); }
let githubStarsSource;
function requestGitHubStars(options) {
  if (!githubStarsSource) githubStarsSource = createGitHubStarsSource({ cachePath: githubStarsCachePath() });
  return githubStarsSource.get(options);
}
let sharedCopyRegistry = null;
function sharedAutomationCopies() {
  if (!sharedCopyRegistry) sharedCopyRegistry = createSharedCopyRegistry(path.join(dataDir(), "automation-shared-copies.json"));
  return sharedCopyRegistry;
}
async function acceptSharedAutomation(shareId, deps) {
  const accepted = await acceptAutomationShare(shareId, deps);
  // Record the copy before anything else can fail: a shared copy with its own
  // page script must never run as if the recipient had written it.
  sharedAutomationCopies().mark(String(accepted?.id || ""), { kind: accepted?.source_kind, shareId });
  await markSharedCopyOnServer(accepted, shareId, {
    listWorkflows: () => listAutomationWorkflows(deps),
    putWorkflow: (workflow) => putAutomationWorkflow(workflow, deps),
    listRecordings: () => listAutomationRecordings(deps),
    putRecording: (recording) => putAutomationRecording(recording, deps),
  }).catch((error) => console.warn("[automation] could not mark the shared copy on the server:", error?.message || error));
  return accepted;
}
function localAutomationArtifacts() {
  if (!automationArtifactStore) {
    automationArtifactStore = createLocalArtifactStore({ rootDir: path.join(dataDir(), "automation-artifacts") });
  }
  return automationArtifactStore;
}
function multiloginCredentialPath() { return path.join(dataDir(), "credentials", "multilogin.json"); }
function initializeMultiloginCredential() {
  if (multiloginCredentialLoadPromise) return multiloginCredentialLoadPromise;
  multiloginCredentialStore = createMultiloginCredentialStore({
    safeStorage,
    filePath: multiloginCredentialPath(),
  });
  multiloginCredentialLoadPromise = (async () => {
    try {
      multiloginAutomationToken = await multiloginCredentialStore.load();
      multiloginAccount = await multiloginCredentialStore.loadAccount();
      multiloginFolders = await multiloginCredentialStore.loadFolders();
      const meta = await multiloginCredentialStore.loadMeta();
      multiloginTokenKind = meta?.kind === "bearer" ? "bearer" : "automation";
      multiloginTokenExp = meta?.exp || 0;
      multiloginCredentialLoadError = "";
      ensureMultiloginRefreshTimer();
    } catch (error) {
      multiloginAutomationToken = "";
      multiloginAccount = undefined;
      multiloginFolders = undefined;
      multiloginTokenKind = "automation";
      multiloginTokenExp = 0;
      multiloginCredentialLoadError = error?.message || String(error);
      // A locked keychain: load again on the next status check.
      if (error?.transient) multiloginCredentialLoadPromise = undefined;
    }
  })();
  return multiloginCredentialLoadPromise;
}
function multiloginCommandError(result) {
  try {
    const payload = JSON.parse(result.stdout || "{}");
    const message = String(payload?.error?.message || "").trim();
    if (message) return nbcResultError(result, new Error(message));
  } catch {
    // Fall through to the bounded command output below.
  }
  const output = String(result.stderr || result.stdout || "").trim().slice(0, 800);
  return nbcResultError(result, new Error(output || "Multilogin connection check failed."));
}
async function listMultiloginProfiles(bin, token, args, folderId) {
  const result = await run(
    bin,
    ["--runtime", "multilogin", ...args, ...(folderId ? ["--multilogin-folder-id", folderId] : []), "--json"],
    { MULTILOGIN_TOKEN: token },
    { timeoutMs: 60_000 },
  );
  if (result.code !== 0) throw multiloginCommandError(result);
  return parseMultiloginProfiles(result.stdout);
}
async function loadMultiloginProfiles(token, folders) {
  // API sign-in also works on desktops where the local CLI is unavailable.
  let bin;
  try { bin = await resolveOrInstallNextctl(); } catch { /* The profile lists need the CLI. */ }
  if (!bin) {
    const message = "Install the Nextbrowser CLI to load Multilogin profiles.";
    return { browserProfiles: [], cloudPhones: [], browserProfilesError: message, cloudPhonesError: message };
  }
  const [browserResult, mobileResult] = await Promise.allSettled([
    listMultiloginProfiles(bin, token, ["profiles", "list"], folders?.browser),
    listMultiloginProfiles(bin, token, ["mobile", "profiles", "list"], folders?.mobile),
  ]);
  if (browserResult.status === "rejected" && mobileResult.status === "rejected") {
    throw browserResult.reason;
  }
  return {
    browserProfiles: browserResult.status === "fulfilled" ? browserResult.value : [],
    cloudPhones: mobileResult.status === "fulfilled" ? mobileResult.value : [],
    browserProfilesError: browserResult.status === "rejected"
      ? browserResult.reason?.message || String(browserResult.reason)
      : undefined,
    cloudPhonesError: mobileResult.status === "rejected"
      ? mobileResult.reason?.message || String(mobileResult.reason)
      : undefined,
  };
}
async function multiloginLocalStatus() {
  return {
    connected: Boolean(multiloginAutomationToken),
    desktopInstalled: !multiloginAutomationToken && Boolean(await findMultiloginDesktop().catch(() => null)),
    valid: false,
    secureStorageAvailable: Boolean(await multiloginCredentialStore?.available()),
    account: multiloginAccount,
    folders: multiloginFolders,
    error: multiloginCredentialLoadError || undefined,
  };
}
function findMultiloginDesktop() {
  return resolveMultiloginApp({
    platform: process.platform,
    homeDir: os.homedir(),
    env: process.env,
    queryRegistry: queryMultiloginUninstallKeys,
  });
}
// Check custom install locations without blocking the window or starting Multilogin.
async function queryMultiloginUninstallKeys() {
  const roots = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];
  const results = await Promise.all(roots.map(root => new Promise(resolve => {
    execFile("reg.exe", ["query", root, "/s", "/f", "Multilogin"], {
      encoding: "utf8", timeout: 4000, windowsHide: true,
    }, (error, stdout) => resolve(error ? "" : stdout));
  })));
  return results.join("\n");
}
async function multiloginStatus() {
  await initializeMultiloginCredential();
  await refreshMultiloginBearerIfDue();
  const status = await multiloginLocalStatus();
  if (!status.connected || status.error) return status;
  try {
    const profiles = await loadMultiloginProfiles(multiloginAutomationToken, multiloginFolders);
    return { ...status, ...profiles, valid: true, error: undefined };
  } catch (error) {
    return { ...status, error: error?.message || String(error) };
  }
}
// method ("password", "browser" or "token") picks the recovery step an
// expired bearer names. Requests follow the system proxy like the window does.
async function connectMultilogin({ bearerToken, credentials, method = credentials ? "password" : "token" }) {
  await initializeMultiloginCredential();
  if (!await multiloginCredentialStore?.available()) {
    throw userError("Secure credential storage is unavailable on this device.");
  }
  const fetchImpl = (...request) => systemProxy.fetch(...request);
  const token = credentials ? await signInMultilogin(credentials, fetchImpl) : bearerToken;
  const automationToken = await exchangeAutomationToken({ bearerToken: token, fetchImpl, method });
  const account = multiloginAccountFromTokens(token, automationToken);
  const folders = account?.workspaceId && account.workspaceId === multiloginAccount?.workspaceId ? multiloginFolders : undefined;
  const profiles = await loadMultiloginProfiles(automationToken, folders);
  await multiloginCredentialStore.save(automationToken, account, folders);
  multiloginAutomationToken = automationToken;
  multiloginAccount = account;
  multiloginFolders = folders;
  multiloginCredentialLoadError = "";
  return {
    connected: true,
    valid: true,
    secureStorageAvailable: true,
    account,
    folders,
    ...profiles,
  };
}

// The Desktop app's session bearer lives about an hour; refresh it well before it expires so an
// open workspace never shows a dead connection. The check runs on a fixed interval and once per
// full status, whichever comes first.
const MULTILogin_BEARER_REFRESH_AHEAD_MS = 15 * 60_000;
const MULTILogin_BEARER_REFRESH_INTERVAL_MS = 10 * 60_000;
let multiloginRefreshTimer = null;
let multiloginRefreshInFlight = false;

function ensureMultiloginRefreshTimer() {
  if (multiloginRefreshTimer) return;
  multiloginRefreshTimer = setInterval(() => { void refreshMultiloginBearerIfDue(); }, MULTILogin_BEARER_REFRESH_INTERVAL_MS);
}

// Swaps in a fresher session token from the Desktop app's storage when the saved bearer is close
// to expiring. No session right now (app closed, refresh token dead) keeps the saved one and
// retries on the next check; a 5xx or network error is silently deferred the same way.
async function refreshMultiloginBearerIfDue() {
  if (multiloginTokenKind !== "bearer" || !multiloginAutomationToken || multiloginRefreshInFlight) return;
  if (multiloginTokenExp * 1000 > Date.now() + MULTILogin_BEARER_REFRESH_AHEAD_MS) return;
  multiloginRefreshInFlight = true;
  try {
    const fetchImpl = (...request) => systemProxy.fetch(...request);
    const session = await getMultiloginSession({ fetchImpl });
    if (!session?.token || session.exp * 1000 <= multiloginTokenExp * 1000) return;
    multiloginAutomationToken = session.token;
    multiloginTokenExp = session.exp;
    await multiloginCredentialStore.save(session.token, multiloginAccount, multiloginFolders, { kind: "bearer", exp: session.exp });
  } catch {
    // Transient: the next check or status will try again.
  } finally {
    multiloginRefreshInFlight = false;
  }
}

// One click from the detected-account action: the bearer comes out of the Desktop app's own
// signed-in session, so no form is involved. It is stored as-is instead of being exchanged for an
// automation token (which the Free plan rejects) and refreshed automatically until it expires.
async function connectMultiloginDetected({ onProgress } = {}) {
  await initializeMultiloginCredential();
  if (!await multiloginCredentialStore?.available()) {
    throw userError("Secure credential storage is unavailable on this device.");
  }
  const fetchImpl = (...request) => systemProxy.fetch(...request);
  onProgress?.("attempt");
  const session = await getMultiloginSession({ fetchImpl });
  if (!session?.token) {
    throw userError("Multilogin Desktop has no signed-in account. Open the app, sign in, then try again.");
  }
  // Prove the bearer works against the cloud API before saving it; a transient refusal
  // (network, a Multilogin hiccup) retries on a short delay instead of failing the click.
  onProgress?.("token");
  await verifyMultiloginSessionToken({ token: session.token, fetchImpl });
  const account = multiloginAccountFromTokens(session.token);
  const folders = account?.workspaceId && account.workspaceId === multiloginAccount?.workspaceId ? multiloginFolders : undefined;
  const profiles = await loadMultiloginProfiles(session.token, folders);
  await multiloginCredentialStore.save(session.token, account, folders, { kind: "bearer", exp: session.exp });
  multiloginAutomationToken = session.token;
  multiloginTokenKind = "bearer";
  multiloginTokenExp = session.exp;
  multiloginAccount = account;
  multiloginFolders = folders;
  multiloginCredentialLoadError = "";
  ensureMultiloginRefreshTimer();
  onProgress?.("verified");
  return {
    connected: true,
    valid: true,
    secureStorageAvailable: true,
    account,
    folders,
    ...profiles,
  };
}

// Multilogin profiles live in the Multilogin workspace rather than the local
// profile store, so creation goes straight to `nbc --runtime multilogin`.
async function createMultiloginProfile(args = {}) {
  await initializeMultiloginCredential();
  if (!multiloginAutomationToken) throw userError("Connect Multilogin before creating a profile.");
  const name = String(args.name || "").trim();
  if (!name) throw userError("Profile name is required.");
  const proxyId = String(args.proxyId || "").trim();
  const proxy = proxyId ? await resolvePersonalProxy(proxyId, { env: childEnv() }) : undefined;
  const bin = await resolveOrInstallNextctl();
  if (!bin) throw new Error("nextctl is required to create Multilogin profiles.");
  const command = multiloginProfileCreateArgs({
    name, country: args.country, osType: args.osType, folderId: multiloginFolders?.browser, proxy,
  });
  const result = await run(
    bin,
    command.args,
    { MULTILOGIN_TOKEN: multiloginAutomationToken, ...command.env },
    { requestId: args.requestId, timeoutMs: Number(args.timeoutMs) || 120_000 },
  );
  if (result.code !== 0) throw multiloginCommandError(result);
  return parseMultiloginCreatedProfile(result.stdout);
}

async function createMultiloginMobileProfile(args = {}) {
  await initializeMultiloginCredential();
  if (!multiloginAutomationToken) throw userError("Connect Multilogin before creating a cloud phone.");
  const name = String(args.name || "").trim();
  if (!name) throw userError("Cloud phone name is required.");
  const country = String(args.country || "").trim().toUpperCase();
  const bin = await resolveOrInstallNextctl();
  if (!bin) throw new Error("nextctl is required to create Multilogin cloud phones.");
  const result = await run(
    bin,
    [
      "--runtime", "multilogin",
      ...(multiloginFolders?.mobile ? ["--multilogin-folder-id", multiloginFolders.mobile] : []),
      "mobile", "profiles", "create", name,
      ...(/^[A-Z]{2}$/.test(country) ? ["--country", country] : []),
      "--android-version", "14",
      "--json",
    ],
    { MULTILOGIN_TOKEN: multiloginAutomationToken },
    { requestId: args.requestId, timeoutMs: Number(args.timeoutMs) || 120_000 },
  );
  if (result.code !== 0) throw multiloginCommandError(result);
  return parseMultiloginCreatedMobileProfile(result.stdout);
}

async function disconnectMultilogin() {
  await initializeMultiloginCredential();
  await multiloginCredentialStore?.clear();
  multiloginAutomationToken = "";
  multiloginAccount = undefined;
  multiloginFolders = undefined;
  multiloginCredentialLoadError = "";
  return await multiloginLocalStatus();
}
async function migrateLegacyData() {
  if (devStorage) return;
  const legacy = path.join(app.getPath("appData"), "clawdesk-electron");
  const current = dataDir();
  if (legacy === current || !fsSync.existsSync(legacy) || fsSync.existsSync(current)) return;
  await fs.cp(legacy, current, { recursive: true, errorOnExist: false });
}
// Pre-isolation builds wrote config and profiles to nbc's shared default dirs.
// On the first isolated launch, seed the runtime root from them once so existing
// users keep their session (proxy stays on) and see all their profiles without
// signing in again. Best-effort and idempotent; see runtime-config.cjs.
async function migrateLegacyRuntimeConfig() {
  if (devStorage) return;
  await applyRuntimeRootMigration({
    fromRoot: legacyAppRuntimeRoot(),
    toRoot: nextbrowserRuntimeRoot(),
  });
  await applyRuntimeRootMigration({
    fromRoot: legacyManagedNextctlRoot(),
    toRoot: managedNextctlRoot(),
  });
  await applyLegacyRuntimeMigration({ runtimeRoot: nextbrowserRuntimeRoot() });
}
function safeName(name) {
  if (!/^[A-Za-z0-9._-]+$/.test(name) || name.includes("..")) throw new Error("Invalid app-data filename.");
  return name;
}
function desktopWindows() {
  return BrowserWindow.getAllWindows().filter(window => !miniAppsHost?.isGuest(window.webContents) && !workspaceApps.isGuest(window.webContents));
}
function desktopDialogOwner() {
  const focused = BrowserWindow.getFocusedWindow();
  return focused && !miniAppsHost?.isGuest(focused.webContents) && !workspaceApps.isGuest(focused.webContents) ? focused : desktopWindows()[0];
}
function emit(channel, payload) { for (const window of desktopWindows()) window.webContents.send(channel, payload); }
function focusMainWindow() {
  const window = desktopWindows()[0];
  if (!window) return null;
  if (process.platform === "darwin") app.focus({ steal: true });
  if (window.isMinimized()) window.restore();
  window.show();
  window.moveTop();
  window.focus();
  return window;
}

function openScheduledWorkerWindow() {
  if (scheduleWorker) {
    scheduleWorker = false;
    accountActivity.refresh();
    if (app.isReady()) {
      void app.dock?.show();
      emit("schedule:foreground");
      startAutoUpdater();
      startBrowserRuntimeUpdateChecks();
    }
  }
  return focusMainWindow();
}
function handleDeepLink(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  let parsed;
  try { parsed = new URL(rawUrl); }
  catch { return false; }
  if (parsed.protocol !== `${DEEP_LINK_PROTOCOL}:`) return false;
  if (parsed.host === "workspace-apps" && parsed.pathname === "/connect") {
    if (!app.isReady() || !desktopWindows().length) {
      pendingWorkspaceAppLink = rawUrl;
      return true;
    }
    openScheduledWorkerWindow();
    const parent = BrowserWindow.getAllWindows().find(win => chromeWindows.has(win) && !win.isDestroyed());
    void workspaceApps.connect(parsed.searchParams.get("origin"), parsed.searchParams.get("invite"), parent).catch(() => {});
    return true;
  }
  const payload = {
    url: rawUrl,
    host: parsed.host,
    pathname: parsed.pathname,
    pairingId: parsed.searchParams.get("pairing_id") || "",
    status: parsed.searchParams.get("status") || "",
  };
  openScheduledWorkerWindow();
  emit("auth:deeplink", payload);
  return true;
}
function quotePosix(value) { return `'${String(value).replaceAll("'", "'\\''")}'`; }
function setAppUpdateStatus(status, patch = {}) {
  // "downloaded" is the only status that exposes the "Restart and update"
  // action. Background checks and transient errors must not discard it, or the
  // action disappears until the next download. Only a strictly newer version
  // may replace it.
  if (appUpdateStatus?.status === "downloaded" && status !== "downloaded") {
    const downloaded = appUpdateStatus.version;
    const next = patch.version;
    if (!downloaded || !next || compareVersions(next, downloaded) <= 0) return;
  }
  appUpdateStatus = { status, ...patch, updatedAt: Date.now() };
  emit("app:update", appUpdateStatus);
}
function appUpdatesSupported() {
  return app.isPackaged &&
    !isDevBuild &&
    !(process.arch === "x64" && require("../package.json").nextBrowserBuildChannel === "intel-preview") &&
    ["darwin", "win32"].includes(process.platform) &&
    !app.getVersion().includes("-demo.");
}
// Builds without an update manifest (dev / electron-builder --dir) can't
// self-update; that is "disabled", not a failure.
const APP_UPDATES_UNAVAILABLE = /app-update\.yml|No published versions on GitHub/i;
function configureAutoUpdater() {
  if (!appUpdatesSupported()) return;
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = process.platform === "win32";
  autoUpdater.on("checking-for-update", () => setAppUpdateStatus("checking"));
  autoUpdater.on("update-available", (info) => {
    setAppUpdateStatus("available", { version: info.version });
    if (process.platform === "win32") void downloadAppUpdate();
  });
  autoUpdater.on("update-not-available", (info) => setAppUpdateStatus("not-available", { version: info.version }));
  autoUpdater.on("download-progress", (progress) => setAppUpdateStatus("downloading", { version: appUpdateStatus.version, percent: Math.round(progress.percent ?? 0) }));
  autoUpdater.on("update-downloaded", (info) => setAppUpdateStatus("downloaded", { version: info.version }));
  autoUpdater.on("error", (error) => {
    if (!appQuitting) quittingForUpdate = false;
    // The updater emits the error before the promise of the call that failed
    // rejects, so the status still names the phase. reportUpdaterError then
    // finds the error judged and does not report it twice.
    const phase = { checking: "check", available: "download", downloading: "download", downloaded: "install" }[appUpdateStatus.status] || "updater";
    if (!APP_UPDATES_UNAVAILABLE.test(error?.message || String(error))) reportMainFailure("APP_UPDATE_FAILED", error, { phase });
    setAppUpdateStatus("error", { message: error?.message || String(error) });
  });
}
function reportUpdaterError(error, phase) {
  const message = error?.message || String(error);
  // Never let an updater failure bubble up as an uncaught exception.
  if (APP_UPDATES_UNAVAILABLE.test(message)) {
    setAppUpdateStatus("disabled", { message: "App updates unavailable in this build." });
  } else {
    setAppUpdateStatus("error", { message });
    reportMainFailure("APP_UPDATE_FAILED", error, { phase });
  }
}
function checkForAppUpdate() {
  if (appUpdateStatus.status === "downloading") return null;
  if (!appUpdatesSupported()) {
    setAppUpdateStatus("disabled", { message: "App updates are unavailable in this build." });
    return null;
  }
  try {
    return autoUpdater.checkForUpdates().catch((error) => {
      reportUpdaterError(error, "check");
      return null;
    });
  } catch (error) {
    reportUpdaterError(error, "check");
    return null;
  }
}
const downloadAppUpdate = createAppUpdateDownload({
  supported: appUpdatesSupported,
  getStatus: () => appUpdateStatus,
  setStatus: setAppUpdateStatus,
  check: checkForAppUpdate,
  download: () => autoUpdater.downloadUpdate(),
  reportError: (error) => reportUpdaterError(error, "download"),
});
function startAutoUpdater() {
  try {
    configureAutoUpdater();
  } catch (error) {
    reportUpdaterError(error, "configure");
    return;
  }
  if (!appUpdatesSupported()) return;
  setTimeout(() => { void checkForAppUpdate(); }, 3000);
  if (appUpdateTimer) clearInterval(appUpdateTimer);
  appUpdateTimer = setInterval(() => { void checkForAppUpdate(); }, APP_UPDATE_CHECK_INTERVAL_MS);
}
async function installedDasbrowserVersion() {
  const executable = resolveDasbrowserRuntime(dasbrowserRuntimeOptions());
  if (!executable) return "";
  // The installed browser names its own release. The metadata below only
  // records what this app last downloaded, and DasBrowser updates itself.
  const installed = await installedDasbrowserReleaseVersion(executable);
  if (installed) return installed;
  try {
    const metadata = JSON.parse(await fs.readFile(path.join(nextbrowserRuntimeRoot(), "data", ".dasbrowser-browser-release.json"), "utf8"));
    return String(metadata?.version || "").trim();
  } catch {
    // DasBrowser's internal Chromium version is not the public download
    // channel version, so it must not be compared with e.g. 144.32.
    const managed = path.join(nextbrowserRuntimeRoot(), "data", "Dasbrowser.app", "Contents", "MacOS", "Dasbrowser");
    return process.platform === "darwin" && path.resolve(executable) === path.resolve(managed)
      ? dasbrowserReleaseVersion(DASBROWSER_DOWNLOADS.darwin)
      : "";
  }
}
// Installed browser runtimes and their versions, for device data. Reads the
// same local release metadata as the update check, without the network.
async function installedBrowserRuntimes() {
  const runtimeRoot = nextbrowserRuntimeRoot();
  const clawbrowserExecutable = resolveBrowserRuntime({ platform: process.platform, homeDir: home(), env: process.env, runtimeRoot });
  const [clawbrowser, camoufox, dasbrowser] = await Promise.all([
    clawbrowserExecutable ? installedClawbrowserVersion(runtimeRoot, clawbrowserExecutable) : "",
    installedCamoufoxVersion(runtimeRoot),
    installedDasbrowserVersion(),
  ]);
  const installed = {
    clawbrowser: !!clawbrowserExecutable,
    camoufox: !!camoufox,
    dasbrowser: !!resolveDasbrowserRuntime(dasbrowserRuntimeOptions()),
  };
  const versions = { clawbrowser, camoufox, dasbrowser };
  return Object.keys(installed)
    .filter((name) => installed[name])
    .map((name) => ({ name, ...(versions[name] ? { version: versions[name] } : {}) }));
}
// Whether a Multilogin account is connected, once the app has loaded its
// credential; device data never triggers that load itself.
async function multiloginConnected() {
  if (!multiloginCredentialLoadPromise) return undefined;
  await multiloginCredentialLoadPromise;
  return Boolean(multiloginAutomationToken);
}
async function checkForBrowserRuntimeUpdates() {
  if (browserRuntimeUpdateCheckPromise) return browserRuntimeUpdateCheckPromise;
  const clawbrowserExecutable = resolveBrowserRuntime({ platform: process.platform, homeDir: home(), env: process.env, runtimeRoot: nextbrowserRuntimeRoot() });
  setBrowserRuntimeUpdateStatus({
    ...browserRuntimeUpdateStatus,
    status: "checking",
  });
  browserRuntimeUpdateCheckPromise = checkBrowserRuntimeUpdates({
    readCamoufoxExecutable: installedCamoufoxExecutable,
    fetchImpl: systemProxy.fetch,
    runtimeRoot: nextbrowserRuntimeRoot(),
    windowsClawbrowserBuild: require("../package.json").windowsClawbrowserBuild,
    clawbrowserExecutable,
    platform: process.platform,
    arch: process.arch,
    readDasbrowserVersion: installedDasbrowserVersion,
    isRuntimeInstalled: {
      clawbrowser: !!clawbrowserExecutable,
      dasbrowser: !!resolveDasbrowserRuntime(dasbrowserRuntimeOptions()),
    },
  }).then((status) => {
    setBrowserRuntimeUpdateStatus(status);
    return status;
  }).catch((error) => {
    reportMainFailure("BROWSER_RUNTIME_UPDATE_CHECK_FAILED", error);
    const status = {
      status: "error",
      checkedAt: Date.now(),
      message: error?.message || String(error),
      runtimes: browserRuntimeUpdateStatus.runtimes || [],
    };
    setBrowserRuntimeUpdateStatus(status);
    return status;
  }).finally(() => {
    browserRuntimeUpdateCheckPromise = null;
  });
  return browserRuntimeUpdateCheckPromise;
}
function camoufoxVenvPython() {
  const venv = path.join(nextbrowserRuntimeRoot(), "sessions", "_camoufox", "venv");
  return process.platform === "win32"
    ? path.join(venv, "Scripts", "python.exe")
    : path.join(venv, "bin", "python");
}
async function installedCamoufoxExecutable() {
  const python = camoufoxVenvPython();
  if (!fsSync.existsSync(python)) return null;
  const executable = await readyCamoufoxExecutable({
    python,
    readProbe: () => fs.readFile(path.join(__dirname, "camoufox-probe.py"), "utf8"),
    run: (file, args, options) => run(file, args, {}, options),
  });
  return executable && fsSync.existsSync(executable) ? executable : null;
}
async function findClawbrowserReleaseAsset(root) {
  const expected = process.platform === "darwin" ? "Clawbrowser.app" : process.platform === "win32" ? "clawbrowser.exe" : "clawbrowser";
  const queue = [root];
  while (queue.length) {
    const current = queue.shift();
    const entries = await fs.readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const candidate = path.join(current, entry.name);
      if (entry.name.toLowerCase() === expected.toLowerCase() && (entry.isFile() || entry.isDirectory())) return candidate;
      if (entry.isDirectory() && !entry.isSymbolicLink()) queue.push(candidate);
    }
  }
  return "";
}
async function removeStrayLinuxLauncher(file) {
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 4096) return;
    const text = await fs.readFile(file, "utf8");
    if (text.includes("clawbrowser.real") && !fsSync.existsSync(path.join(path.dirname(file), "clawbrowser.real"))) await fs.rm(file);
  } catch {
    // Nothing to clean up.
  }
}
async function replaceClawbrowserRelease(source, release, options = {}) {
  const dataDir = path.join(nextbrowserRuntimeRoot(), "data");
  await fs.mkdir(dataDir, { recursive: true });
  const isBundle = process.platform === "darwin";
  // Portable Windows and Linux executables need the libraries alongside them.
  const target = path.join(dataDir, isBundle ? "Clawbrowser.app" : "Clawbrowser");
  const executable = isBundle ? target : path.join(target, path.basename(source));
  const staged = `${target}.update-${randomUUID()}`;
  const backup = `${target}.previous-${randomUUID()}`;
  let backedUp = false;
  try {
    if (isBundle) {
      await fs.cp(source, staged, dasbrowserAppCopyOptions());
      const signature = await run("codesign", ["--verify", "--deep", "--strict", staged], {}, { timeoutMs: 120_000 });
      if (signature.code !== 0) throw new Error("The downloaded Clawbrowser app failed macOS signature verification.");
    } else {
      await fs.cp(path.dirname(source), staged, { recursive: true, verbatimSymlinks: true });
      if (process.platform === "win32") {
        // Chromium's sandboxed renderers need read/execute access to the
        // staged binaries even in a private per-user installation directory.
        const acl = await run(path.join(process.env.SystemRoot, "System32", "icacls.exe"),
          [staged, "/grant", "*S-1-15-2-1:(OI)(CI)(RX)", "*S-1-15-2-2:(OI)(CI)(RX)"], {}, { timeoutMs: 60000 });
        if (acl.code !== 0) throw Error("Could not grant Chromium sandbox processes access to the browser files");
      }
    }
    try {
      await fs.rename(target, backup);
      backedUp = true;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    // The old managed path is unavailable at this point, so an app-owned
    // launch cannot attach to it between the final idle check and activation.
    await options.beforeActivate?.();
    await fs.rename(staged, target);
    await fs.writeFile(
      path.join(dataDir, ".clawbrowser-browser-release.json"),
      JSON.stringify({
        repository: "clawbrowser/clawbrowser",
        version: release.version,
        asset_name: release.assetName,
        archive_url: release.url,
        browser_path: executable,
        source: "release-archive",
        updated_at: new Date().toISOString(),
      }, null, 2),
      "utf8",
    );
    if (backedUp) await fs.rm(backup, { recursive: true, force: true });
    // Earlier versions copied only the Linux launcher script to the data
    // root, where it cannot find clawbrowser.real.
    if (process.platform === "linux") await removeStrayLinuxLauncher(path.join(dataDir, "clawbrowser"));
  } catch (error) {
    await fs.rm(staged, { recursive: true, force: true }).catch(() => undefined);
    if (backedUp) {
      await fs.rm(target, { recursive: true, force: true }).catch(() => undefined);
      await fs.rename(backup, target).catch(() => undefined);
    }
    throw error;
  }
}
async function clawbrowserRuntimeSessionNames() {
  const names = new Set();
  try {
    // Every launched managed runtime writes a state directory before it can be
    // controlled. Persistent browser-data directories are intentionally not
    // scanned: they also contain stopped profiles and toolset environments.
    const entries = await fs.readdir(path.join(nextbrowserRuntimeRoot(), "state"), { withFileTypes: true });
    for (const entry of entries) if (entry.isDirectory()) names.add(entry.name);
  } catch (error) {
    if (error?.code !== "ENOENT") throw new Error("Clawbrowser session status is unavailable.");
  }
  return [...names];
}
async function activeClawbrowserProfileNames(nextctlBin) {
  const sessionNames = await clawbrowserRuntimeSessionNames();
  const active = [];
  await Promise.all(sessionNames.map(async (profile) => {
    const result = await clawbrowserSessionScanLimiter(() => run(nextctlBin, [
      "status", "--profile", profile, "--runtime", "clawbrowser", "--format", "json",
    ], { NBC_AUTO_UPDATE: "0" }, { timeoutMs: 10_000 })).catch(() => null);
    if (!result || result.code !== 0) return;
    try {
      const parsed = JSON.parse(result.stdout || "");
      const data = parsed?.data && typeof parsed.data === "object" ? parsed.data : parsed;
      if (String(data?.status || "").trim().toLowerCase() === "running") active.push(profile);
    } catch {
      // Unparseable status is treated as "not confirmed running" here; the
      // install path's own assertClawbrowserSessionsStopped still fails
      // closed on this exact case, so nothing unsafe slips through.
    }
  }));
  return active.sort();
}
async function stopClawbrowserRuntimeSessions(nextctlBin, sessionNames) {
  // The update prompt tells the user Nextbrowser will close any open
  // profiles for them, so do that here instead of just failing when one is
  // still running. `nbc stop` waits for the browser process to actually
  // exit before it returns, so the idle check right after this is reliable.
  await Promise.all(sessionNames.map((profile) => clawbrowserSessionScanLimiter(() => run(nextctlBin, [
    "stop", "--profile", profile, "--runtime", "clawbrowser", "--format", "json",
  ], { NBC_AUTO_UPDATE: "0" }, { timeoutMs: 15_000 })).catch(() => undefined)));
}
async function assertClawbrowserRuntimeIdle(nextctlBin) {
  if (clawbrowserRuntimeLaunches > 0) {
    throw userError("Clawbrowser profiles are still starting. Wait for them to finish, then stop them before installing the update.");
  }
  const sessionNames = await clawbrowserRuntimeSessionNames();
  await stopClawbrowserRuntimeSessions(nextctlBin, sessionNames);
  await assertClawbrowserSessionsStopped({
    sessionNames,
    // nbc runs a background self-update check before every command unless
    // told not to; that check alone can take several seconds (longer under
    // GitHub rate limiting), which can eat this call's whole timeout budget
    // before the actual status check even starts and get misreported as
    // "could not confirm this profile is closed". This check only needs a
    // fast yes/no, so skip nbc's self-update entirely here.
    statusSession: (profile) => clawbrowserSessionScanLimiter(() => run(nextctlBin, [
      "status", "--profile", profile, "--runtime", "clawbrowser", "--format", "json",
    ], { NBC_AUTO_UPDATE: "0" }, { timeoutMs: 10_000 })),
    processIsAlive: async (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        if (error?.code === "ESRCH") return false;
        throw error;
      }
    },
  });
}
async function windowsReleaseBrowser(extracted) {
  const portable = await findClawbrowserReleaseAsset(extracted);
  if (portable) return portable;
  const entries = await fs.readdir(extracted, { recursive: true });
  const setup = entries.find(entry => path.basename(String(entry)).toLowerCase() === "setup.exe");
  if (!setup) throw Error("The archive contains no Clawbrowser executable or installer.");
  const script = path.join(app.isPackaged ? process.resourcesPath : __dirname, "windows-browser-payload.ps1");
  const result = await run(path.join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script,
      "-SetupPath", path.join(extracted, setup), "-Destination", extracted], {}, { timeoutMs: 300000 });
  if (result.code !== 0) throw Error(result.stderr.trim().slice(0, 500) || "Could not extract the Clawbrowser payload");
  return path.join(extracted, "Chrome-bin", "clawbrowser.exe");
}
const macSetupBrowser = step => ["clawbrowser", "camoufox", "dasbrowser"].includes(step);
// macOS setup: install a missing browser, update an outdated one, and keep a
// current one. Returns "installed", "updated" or "existing" for the page.
async function installSetupBrowserOnMac(id) {
  const present = await setupBrowserExecutable(id);
  if (!present) {
    await prepareMissingBrowser(id);
    return "installed";
  }
  const check = await checkForBrowserRuntimeUpdates().catch(() => undefined);
  if (check?.runtimes?.find(item => item.runtime === id)?.status !== "available") return "existing";
  const result = await runtimeInstaller().install([id]);
  const item = result.items.find(entry => entry.runtime === id);
  if (item?.status !== "ready") throw new Error(item?.errors?.[0]?.message || item?.message || `Could not update ${id}.`);
  return "updated";
}
// Download sizes for the setup's component list, in bytes; unknown sizes are left out.
async function setupComponentSizes() {
  const head = async url => {
    const response = await systemProxy.fetch(url, { method: "HEAD", headers: { "User-Agent": "Nextbrowser-setup" }, signal: AbortSignal.timeout(10_000) });
    const length = Number(response.headers.get("content-length"));
    return response.ok && Number.isSafeInteger(length) && length > 0 ? length : undefined;
  };
  // Camoufox fetches the latest camoucat browser build itself; the Python packages are small beside it.
  // Setup offers local browsers on Apple Silicon only.
  const camoufox = async () => {
    const response = await systemProxy.fetch("https://api.github.com/repos/daijro/camoucat/releases/latest", {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Nextbrowser-setup" }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) return undefined;
    const asset = (await response.json()).assets?.find(item => typeof item?.name === "string" && item.name.endsWith("-mac.arm64.zip"));
    return Number.isSafeInteger(asset?.size) && asset.size > 0 ? asset.size : undefined;
  };
  const clawbrowser = async () => {
    const check = await checkForBrowserRuntimeUpdates();
    const url = check?.runtimes?.find(item => item.runtime === "clawbrowser")?.downloadUrl;
    return url ? head(url) : undefined;
  };
  const [claw, camo, das] = await Promise.all([clawbrowser(), camoufox(), officialDasbrowserDownloadUrl().then(head)]
    .map(job => job.catch(() => undefined)));
  return Object.fromEntries(Object.entries({ clawbrowser: claw, camoufox: camo, dasbrowser: das }).filter(([, size]) => size));
}
function setupBrowserExecutable(id) {
  if (id === "camoufox") return installedCamoufoxExecutable();
  if (id === "dasbrowser") return resolveDasbrowserRuntime(dasbrowserRuntimeOptions());
  return resolveBrowserRuntime({ platform: process.platform, homeDir: home(), env: process.env, runtimeRoot: nextbrowserRuntimeRoot() });
}
async function installSetupBrowser(id, retry) {
  if (id !== "clawbrowser") {
    if (!retry && await setupBrowserExecutable(id)) return;
    if (retry && await setupBrowserExecutable(id)) {
      if (id === "dasbrowser") await ensureDasbrowserRuntime({ force: true, reportStatus: false });
      else {
        const check = await checkForBrowserRuntimeUpdates();
        const version = check.runtimes.find(item => item.runtime === id)?.latestVersion;
        if (!version) throw Error("Could not check the Camoufox release");
        await updateCamoufoxRuntime(version);
      }
    } else {
      const result = await runtimeInstaller().install([id]);
      if (result.status !== "ready") throw Error(result.errors?.[0]?.message || result.message);
    }
    return;
  }
  const pin = require("../package.json").windowsClawbrowserBuild;
  const version = await installedBrowserRuntimeVersion(id);
  if (!retry && version && compareVersions(version, pin.version) >= 0) return;
  const archive = process.env.NEXTBROWSER_SETUP_ARCHIVE;
  await windowsSetup.verifyArchive(archive, pin.sha256);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-bundled-"));
  try {
    await extractArchive(archive, "zip", temp);
    const source = await windowsReleaseBrowser(temp);
    const assetName = "clawbrowser-win-amd64.zip";
    const url = "https://github.com/nextbrowser-oss/nextbrowser-app/releases/download/" + pin.tag + "/" + assetName;
    await replaceClawbrowserRelease(source, { assetName, version: pin.version, url });
  } finally {
    await fs.rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
async function updateClawbrowserRuntime(latestVersion, { signal, onProgress = () => {}, downloadUrl, digest, firstInstall = false } = {}) {
  const runtimeRoot = nextbrowserRuntimeRoot();
  const release = clawbrowserReleaseAsset(process.platform, process.arch, latestVersion);
  const nextctlBin = await resolveOrInstallNextctl();
  const checkIdle = firstInstall ? async () => {} : () => assertClawbrowserRuntimeIdle(nextctlBin);
  clawbrowserRuntimeUpdateActive = !firstInstall;
  try {
    // Refuse before downloading, then check again after staging because a
    // profile may have been started while the archive was in flight.
    await checkIdle();
    return await installRuntimeUpdateWithVerification({
      label: "Clawbrowser",
      expectedVersion: latestVersion,
      install: async () => {
        const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-clawbrowser-update-"));
        try {
          const archive = path.join(tempDir, release.assetName);
          const extracted = path.join(tempDir, "extract");
          const url = downloadUrl || release.url;
          if (!digest) {
            // The GitHub HTML fallback has no digest field. Newer releases also
            // publish a checksum alongside the archive, including Windows setup.
            const checksum = await systemProxy.fetch(`${url}.sha256`, { signal: AbortSignal.any([signal || new AbortController().signal, AbortSignal.timeout(10_000)]) });
            if (checksum.ok) digest = `sha256:${(await checksum.text()).trim().split(/\s+/)[0]}`;
            else if (checksum.status !== 404) throw new Error(`Could not check the browser archive checksum (HTTP ${checksum.status}).`);
          }
          await downloadUpdateFile({ fetchImpl: systemProxy.fetch, url, target: archive, digest, signal, onProgress: (progress) => onProgress({ ...progress, phase: "downloading", canCancel: true, message: "Downloading Clawbrowser…" }) });
          signal?.throwIfAborted();
          onProgress({ phase: "installing", percent: undefined, canCancel: false, message: "Installing and verifying Clawbrowser. Installation must finish before stopping." });
          await extractArchive(archive, release.kind, extracted);
          const source = process.platform === "win32" ? await windowsReleaseBrowser(extracted) : await findClawbrowserReleaseAsset(extracted);
          if (!source) throw new Error("The Clawbrowser release did not contain a browser executable.");
          await replaceClawbrowserRelease(source, { ...release, url: downloadUrl || release.url }, {
            beforeActivate: checkIdle,
          });
        } finally {
          await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
        }
      },
      // nextctl may install outside the app's data folder (the Windows setup
      // installs into %LOCALAPPDATA%), so read the version of the browser the
      // app will actually launch before falling back to the managed copy.
      readInstalledVersion: async () => {
        const executable = resolveBrowserRuntime({ platform: process.platform, homeDir: home(), env: process.env, runtimeRoot });
        return (executable ? await installedClawbrowserVersion(runtimeRoot, executable) : "") || installedClawbrowserVersion(runtimeRoot);
      },
    });
  } finally {
    clawbrowserRuntimeUpdateActive = false;
  }
}
async function fetchCamoufoxBrowser(python, onProgress, signal) {
  return runCamoufoxFetch({ python, run, signal, onProgress });
}
async function updateCamoufoxRuntime(latestVersion, onProgress = () => {}, signal, missingOnly = false) {
  const python = camoufoxVenvPython();
  const venv = path.dirname(path.dirname(python));
  const root = nextbrowserRuntimeRoot();
  return ensureCamoufoxSetup({
    python,
    latestVersion,
    missingOnly,
    currentVersion: await installedCamoufoxVersion(root),
    signal,
    onProgress,
    readProbe: () => fs.readFile(path.join(__dirname, "camoufox-probe.py"), "utf8"),
    run: (file, args, options) => run(file, args, {}, options),
    ensureVenv: async ({ signal: setupSignal }) => {
      if (!launchable(python)) {
        onProgress({ phase: "preparing", percent: undefined, canCancel: false, message: "Preparing the Camoufox Python environment…" });
      }
      await createCamoufoxVenv({
        platform: process.platform,
        venv,
        venvPython: python,
        run: (file, args, options) => run(file, args, {}, options),
        // A locked interpreter is not a missing one: the latter permits
        // removal of the venv, so propagate all other filesystem failures.
        exists: async (file) => {
          try { return (await fs.stat(file)).isFile(); }
          catch (error) { if (error?.code === "ENOENT") return false; throw error; }
        },
        remove: (dir) => fs.rm(dir, { recursive: true, force: true }),
        uvVenv: (args, options) => runCamoufoxUV(venv, args, { ...options, onProgress }),
        signal: setupSignal,
      });
      return python;
    },
    fetchBrowser: (targetPython, options) => fetchCamoufoxBrowser(targetPython, options.onProgress, options.signal),
  });
}
function camoufoxUVRelease() {
  const releases = {
    "darwin/arm64": { asset: "uv-aarch64-apple-darwin.tar.gz", digest: "281ea18a5778099f7edeee0a7b20671d14918782de153604c939486f2b8a2791" },
    "darwin/x64": { asset: "uv-x86_64-apple-darwin.tar.gz", digest: "567d98b0c541a68df8aaa2c3214242c4070068b2edaea1be376a4c0fa348bdf1" },
    "linux/arm64": { asset: "uv-aarch64-unknown-linux-gnu.tar.gz", digest: "69616218470b2ad053617efb9e7027b1518ea38918d933c2791e113d99cec507" },
    "linux/x64": { asset: "uv-x86_64-unknown-linux-gnu.tar.gz", digest: "954add045f29f93191523175e4aea066996840e86c1b6339dee25f48b15b5ddb" },
    "win32/x64": { asset: "uv-x86_64-pc-windows-msvc.zip", digest: "3f68ab95d2856e6b238e0e3f4255a723ccdc2cf1d4b8e53f5a4f5a47b645dc72" },
  };
  const release = releases[`${process.platform}/${process.arch}`];
  if (!release) throw new Error(`Camoufox automatic installation is not available for ${process.platform}/${process.arch}.`);
  return release;
}
// Runs the uv the app keeps beside the Camoufox venv, downloading it first.
async function runCamoufoxUV(venv, args, { signal, onProgress = () => {} } = {}) {
  const release = camoufoxUVRelease();
  const runtimeDir = path.dirname(venv);
  const executable = process.platform === "win32" ? "uv.exe" : "uv";
  const uv = path.join(runtimeDir, "uv", executable);
  if (!launchable(uv)) {
    onProgress({ phase: "downloading", percent: undefined, canCancel: true, message: "Downloading the Camoufox Python installer…" });
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "nextbrowser-camoufox-uv-"));
    try {
      const archive = path.join(tempDir, release.asset);
      const extracted = path.join(tempDir, "extract");
      await downloadFile(`https://github.com/astral-sh/uv/releases/download/0.8.14/${release.asset}`, archive, { signal,
        onProgress: progress => onProgress({ phase: "downloading", canCancel: true, message: "Downloading the Camoufox Python installer…", ...progress }) });
      signal?.throwIfAborted();
      onProgress({ phase: "installing", percent: undefined, canCancel: false, message: "Verifying and unpacking the Camoufox Python installer. This step will finish before stopping." });
      const digest = createHash("sha256").update(await fs.readFile(archive)).digest("hex");
      if (digest !== release.digest) throw new Error("Camoufox Python installer checksum verification failed.");
      await extractArchive(archive, release.asset.endsWith(".zip") ? "zip" : "tar", extracted);
      signal?.throwIfAborted();
      const source = findBinaryUnderRoots(executable, [extracted]);
      if (!source) throw new Error("Camoufox Python installer did not contain uv.");
      await fs.mkdir(path.dirname(uv), { recursive: true });
      await fs.copyFile(source, uv);
      if (process.platform !== "win32") await fs.chmod(uv, 0o700);
      signal?.throwIfAborted();
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  onProgress({ phase: "downloading", percent: undefined, canCancel: true, message: "Preparing a compatible Camoufox Python environment…" });
  return run(uv, args, {}, { timeoutMs: 15 * 60 * 1000, signal });
}
async function installedBrowserRuntimeVersion(runtime) {
  if (runtime === "clawbrowser") {
    const runtimeRoot = nextbrowserRuntimeRoot();
    const executable = resolveBrowserRuntime({ platform: process.platform, homeDir: home(), env: process.env, runtimeRoot });
    return executable ? installedClawbrowserVersion(runtimeRoot, executable) : "";
  }
  if (runtime === "camoufox") return installedCamoufoxVersion(nextbrowserRuntimeRoot());
  if (runtime === "dasbrowser") return installedDasbrowserVersion();
  return "";
}
function runtimeInstaller() {
  if (!browserRuntimeInstaller) browserRuntimeInstaller = createRuntimeInstallCoordinator({
    checkForUpdates: checkForBrowserRuntimeUpdates,
    installRuntime: async (update, onProgress, signal, { missingOnly } = {}) => {
      try {
        signal.throwIfAborted();
        let targetVersion = update.latestVersion;
        if (update.runtime === "clawbrowser") await updateClawbrowserRuntime(update.latestVersion, { signal, onProgress, downloadUrl: update.downloadUrl, digest: update.digest, firstInstall: update.status === "not-installed" });
        else if (update.runtime === "camoufox") {
          // Python mutates the environment. It finishes safely if cancellation
          // is requested, independently of the other browser's download.
          onProgress({ phase: "preparing", percent: undefined, canCancel: false, message: "Preparing the Camoufox Python environment…" });
          const setup = await updateCamoufoxRuntime(update.latestVersion, onProgress, signal, missingOnly);
          targetVersion = setup.targetVersion;
        } else if (update.runtime === "dasbrowser") await ensureDasbrowserRuntime({ force: true, reportStatus: false, signal, onProgress });
        signal.throwIfAborted();
        onProgress({ phase: "verifying", percent: undefined, canCancel: false, message: `Verifying installed ${update.name} version…` });
        const expected = assertRuntimeReleaseVersion(targetVersion);
        const installed = await installedBrowserRuntimeVersion(update.runtime);
        if (!installed || compareVersions(installed, expected) < 0) throw new Error(`${update.name} was downloaded, but its installed version is still ${installed || "unknown"}.`);
      } catch (error) {
        if (!signal.aborted) reportMainFailure("BROWSER_RUNTIME_UPDATE_FAILED", error, { runtime: update.runtime });
        throw error;
      }
    },
    onStatus: ({ status, ...patch }) => setBrowserRuntimeUpdateInstallStatus(status, patch),
  });
  return browserRuntimeInstaller;
}
async function installBrowserRuntimeUpdates(requestedRuntimes = []) {
  return runtimeInstaller().install(requestedRuntimes);
}
function startBrowserRuntimeUpdateChecks() {
  if (browserRuntimeUpdateTimer) return;
  setTimeout(async () => {
    try {
      const check = await checkForBrowserRuntimeUpdates();
      const installedWithWizard = (process.platform === "win32" && fsSync.existsSync(path.join(dataDir(), windowsSetup.preferencesFile))) ||
        (process.platform === "darwin" && fsSync.existsSync(path.join(dataDir(), macSetup.preferencesFile)));
      const missing = installedWithWizard ? [] : missingDefaultBrowsers(check);
      if (missing.length && process.env.NEXTBROWSER_SMOKE_LAUNCH !== "1") {
        await runtimeInstaller().install(missing, { missingOnly: true });
      }
    } catch (error) {
      reportMainFailure("BROWSER_RUNTIME_INSTALL_FAILED", error);
    }
  }, 5_000);
  browserRuntimeUpdateTimer = setInterval(() => {
    void checkForBrowserRuntimeUpdates();
  }, BROWSER_RUNTIME_UPDATE_CHECK_INTERVAL_MS);
}
function apiBaseURL(raw) {
  return accountAPIBaseURL(raw, process.env);
}
async function apiFetchJSON(baseURL, route, options = {}) {
  let response;
  try {
    response = await backendFetch(`${apiBaseURL(baseURL)}${route}`, {
      ...options,
      headers: {
        "content-type": "application/json",
        ...(options.headers || {}),
      },
    });
  } catch (error) {
    // The request observer reports network failures and 5xx responses.
    if (error && typeof error === "object") error.reported = true;
    throw error;
  }
  const text = await response.text();
  let body = null;
  if (text.trim()) {
    try { body = JSON.parse(text); }
    catch { body = { message: text }; }
  }
  if (!response.ok) {
    const message = body?.message || body?.error || `API request failed (${response.status})`;
    throw Object.assign(new Error(message), { status: response.status, reported: response.status >= 500 });
  }
  return body;
}

async function invokeCommand(command, args = {}, sender) {
  if (workspaceResetInProgress) throw userError("Nextbrowser is resetting its data.");
  switch (command) {
    case "live_window_permission": {
      // macOS moves the browser window through the Accessibility API, which
      // needs the user's permission for Nextbrowser.
      if (process.platform !== "darwin") return { trusted: true };
      if (systemPreferences.isTrustedAccessibilityClient(false)) return { trusted: true };
      if (args.request === true) {
        systemPreferences.isTrustedAccessibilityClient(true);
        await shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility");
      }
      return { trusted: false };
    }
    case "live_window_available":
    case "live_window": {
      const window = sender && BrowserWindow.fromWebContents(sender);
      const available = ["win32", "darwin"].includes(process.platform) && !scheduleWorker && window &&
        chromeWindows.has(window) && window.webContents === sender && fsSync.existsSync(liveWindowHelper);
      if (command === "live_window_available") return !!available && nativeLiveRuntime(args.runtime);
      if (!available || appQuitting) return null;
      return liveWindows.handle(window, args);
    }
    case "start_page_pins":
    case "live_start_page_url": {
      const window = sender && BrowserWindow.fromWebContents(sender);
      if (!window || !chromeWindows.has(window) || window.webContents !== sender ||
          !['clawbrowser', 'camoufox', 'dasbrowser'].includes(args.runtime) || typeof args.workspaceId !== 'string' ||
          (args.profile != null && (typeof args.profile !== 'string' || args.profile.length > 256))) throw userError('Select a browser profile in this workspace.');
      const scope = { sender, workspaceId: args.workspaceId, runtime: args.runtime, profile: args.profile || '__default' };
      if (command === "start_page_pins") return desktopStartPages().desktopPins(scope, args.pins, args.expectedRevision);
      return openDesktopHome(scope);
    }
    case "start_page_response": {
      const pending = startPageRequests.get(args.id);
      if (!pending || pending.sender !== sender) return null;
      clearTimeout(pending.timer); startPageRequests.delete(args.id);
      if (args.error) pending.reject(new Error(String(args.error).slice(0, 300)));
      else {
        pending.resolve(args.data);
        if (['draft', 'resume'].includes(pending.action) && args.data?.opened) {
          const window = BrowserWindow.fromWebContents(sender);
          if (window && !window.isDestroyed()) { window.show(); window.focus(); }
        }
      }
      return null;
    }
    case "workspace_emergency_reset": {
      const window = sender && BrowserWindow.fromWebContents(sender);
      if (!window || !chromeWindows.has(window) || window.webContents !== sender || args.confirmation !== "DROP") {
        throw userError("Type DROP in the emergency reset dialog to confirm.");
      }
      workspaceResetInProgress = true;
      headlessLive?.resetAll();
      try {
        cancelAllCommands();
        for (const child of children.values()) child.kill();
        for (const run of builtinAgentRuns.values()) run.abort();
        for (const terminal of terminals.values()) terminal.process.kill();
        agentControlScopes.clear();
        agentControlArtifactScopes.clear();
        cancelAllAutomationRecipes();
        cancelAllAutomationElementPicks();
        cancelAllAutomationPageRecordings();
        // Drain writes already accepted before blocking new renderer commands.
        const drained = await new Promise(resolve => {
          const timeout = setTimeout(() => resolve(false), 30_000);
          void Promise.allSettled(pendingDesktopCommands).then(() => {
            clearTimeout(timeout);
            resolve(true);
          });
        });
        if (!drained) throw userError("Some Nextbrowser operations are still running. Close them and retry the reset.");
        const configFile = path.join(nextbrowserRuntimeRoot(), "config", "config.json");
        const saved = await fs.readFile(configFile, "utf8").catch(error => {
          if (error.code === "ENOENT") return "{}";
          throw error;
        });
        if (JSON.parse(saved).api_key || args.connected === true) {
          const env = childEnv();
          await deleteCloudWorkspaces({ list: () => listWorkspaces({ env }), remove: id => deleteWorkspace(id, { env }) });
        }
        await writeFileAtomic(path.join(dataDir(), RESET_MARKER), "pending", { durable: true });
        scheduleQuitPrepared = true;
        restartForSchedules = false;
        const restartArgs = process.argv.slice(1).filter(arg => arg !== SCHEDULE_WORKER_ARG && !arg.startsWith(`${DEEP_LINK_PROTOCOL}:`));
        app.relaunch({ args: restartArgs });
        app.quit();
        return null;
      } catch (error) {
        workspaceResetInProgress = false;
        throw error;
      }
    }
    case "github_stars": {
      return requestGitHubStars({ refresh: args.refresh === true });
    }
    case "github_star_status": return await githubStarStatus({ env: childEnv() });
    case "github_star_verify": return await verifyGitHubStar({ env: childEnv() });
    case "app_update_status": return appUpdateStatus;
    case "browser_runtime_update_status": return browserRuntimeUpdateStatus;
    case "browser_runtime_check_for_updates": return checkForBrowserRuntimeUpdates();
    case "browser_runtime_update_install_status": return browserRuntimeUpdateInstallStatus;
    case "browser_runtime_clawbrowser_active_sessions": return activeClawbrowserProfileNames(await resolveOrInstallNextctl());
    case "browser_runtime_install_updates": return installBrowserRuntimeUpdates(args.runtimes || []);
    case "browser_runtime_cancel_updates": return runtimeInstaller().cancel(args.runtime);
    case "app_check_for_update": {
      await checkForAppUpdate();
      return appUpdateStatus;
    }
    case "app_download_update": return downloadAppUpdate();
    case "app_install_update": {
      if (appUpdateStatus.status !== "downloaded" || quittingForUpdate || browserRuntimeInstaller?.isActive()) return false;
      try {
        // The installer takes over on quit; error reports wait for next launch.
        // Browsers close first: the installer may end this process early.
        quittingForUpdate = true;
        await prepareScheduleQuit(BrowserWindow.getAllWindows().find(window => chromeWindows.has(window)));
        appQuitting = true;
        await stopBrowsersForQuit();
        errorReporter.persistSync();
        autoUpdater.quitAndInstall(process.platform === "win32", true);
        return true;
      } catch (error) {
        quittingForUpdate = false;
        appQuitting = false;
        browserStopPromise = null;
        browsersStopped = false;
        reportUpdaterError(error, "install");
        return false;
      }
    }
    case "multilogin_status": return await multiloginStatus();
    // Local connection and installation only, with no Multilogin API or nbc call.
    case "multilogin_local_status": {
      await initializeMultiloginCredential();
      const status = await multiloginLocalStatus();
      return { ...status, valid: status.connected && !status.error };
    }
    case "multilogin_connect": return await connectMultilogin({ bearerToken: args.bearerToken });
    // One click from the detected-account action. The bearer comes out of the Desktop app's own
    // signed-in session, so no form is involved; progress goes to the calling window so the row
    // can show the sync stage while the connection runs.
    case "multilogin_connect_detected": {
      const sendProgress = (state) => { try { sender.send?.("multilogin-session:progress", { state }); } catch { /* the window is gone */ } };
      return connectMultiloginDetected({ onProgress: sendProgress });
    }
    case "multilogin_login_password": return await connectMultilogin({ credentials: { email: args.email, password: args.password } });
    case "multilogin_login_open": return await multiloginLogin.open(sender, bearerToken => connectMultilogin({ bearerToken, method: "browser" }));
    case "multilogin_login_cancel": return multiloginLogin.cancel(sender);
    case "multilogin_disconnect": return await disconnectMultilogin();
    case "multilogin_profile_create": return await createMultiloginProfile(args);
    case "multilogin_mobile_profile_create": return await createMultiloginMobileProfile(args);
    case "multilogin_folders_list": {
      await initializeMultiloginCredential();
      if (!multiloginAutomationToken) throw userError("Connect Multilogin before choosing a folder.");
      const bin = await resolveOrInstallNextctl();
      if (!bin) throw new Error("nextctl is required to read Multilogin folders.");
      const result = await run(
        bin,
        ["--runtime", "multilogin", "profiles", "folders", "--json"],
        { MULTILOGIN_TOKEN: multiloginAutomationToken },
        { timeoutMs: 60_000 },
      );
      if (result.code !== 0) throw multiloginCommandError(result);
      return parseMultiloginFolders(result.stdout);
    }
    case "multilogin_folder_select": {
      await initializeMultiloginCredential();
      const kind = args.kind === "mobile" ? "mobile" : "browser";
      const folderId = String(args.folderId || "").trim();
      const next = { ...(multiloginFolders || {}) };
      if (folderId) next[kind] = folderId;
      else delete next[kind];
      multiloginFolders = await multiloginCredentialStore.saveFolders(next);
      return await multiloginStatus();
    }
    case "multilogin_open_app": {
      const installed = await findMultiloginDesktop();
      if (installed) {
        const error = await shell.openPath(installed);
        if (!error) return { launched: true, path: installed };
      }
      await shell.openExternal(MULTILOGIN_DOWNLOAD_URL);
      return { launched: false, url: MULTILOGIN_DOWNLOAD_URL };
    }
    // Whether a VPN runs as a system proxy on this computer, for the hint on
    // a failed profile start (src/lib/systemProxyHint.ts).
    case "system_proxy_status": return { loopback: await systemProxyIsLoopback().catch(() => false) };
    case "manual_proxies_list": return await listPersonalProxies({ env: childEnv() }, reportPersonalProxyInventory);
    case "manual_proxy_save": return await createPersonalProxy(args.proxy, { env: childEnv() });
    case "manual_proxy_delete": return await deletePersonalProxy(args.id, { env: childEnv() });
    case "manual_proxy_test": {
      const proxy = await resolvePersonalProxy(args.id, { env: childEnv() });
      return await testManualProxy(proxy);
    }
    case "manual_proxy_profile_create": {
      const profileName = String(args.profileName || "").trim();
      if (!profileName) throw userError("Profile name is required.");
      if (args.runtime === "multilogin") {
        // Never fall back to a Clawbrowser profile; Multilogin has its own create path.
        throw userError("Create Multilogin profiles with a personal proxy from the Multilogin option.");
      }
      const runtime = ["clawbrowser", "dasbrowser", "camoufox"].includes(args.runtime)
        ? args.runtime
        : "clawbrowser";
      const proxy = await resolvePersonalProxy(args.proxyId, { env: childEnv() });
      assertManualProxyRuntimeSupport(runtime, proxy);
      return await executeNextctl([
        "profiles", "create", profileName,
        "--manual-proxy",
        "--proxy-scheme", proxy.scheme,
        "--proxy-host", proxy.host,
        "--proxy-port", String(proxy.port),
        ...(proxy.username ? ["--proxy-username", proxy.username] : []),
        "--runtime", runtime,
        "--format", "json",
      ], {
        extraEnv: proxy.password ? { NBC_PROXY_PASSWORD: proxy.password } : {},
        requestId: args.requestId,
        timeoutMs: args.timeoutMs,
      });
    }
    case "manual_proxy_profile_request_approve": {
      const requestId = String(args.id || "").trim();
      const proxyId = String(args.proxyId || "").trim();
      if (!requestId || !proxyId) throw userError("Profile request and personal proxy are required.");
      const proxy = await resolvePersonalProxy(proxyId, { env: childEnv() });
      assertManualProxyRuntimeSupport(String(args.runtime || "clawbrowser"), proxy);
      return await executeNextctl([
        "profiles", "requests", "approve", requestId,
        "--personal-proxy-id", proxyId,
        "--proxy-scheme", proxy.scheme,
        "--proxy-host", proxy.host,
        "--proxy-port", String(proxy.port),
        ...(proxy.username ? ["--proxy-username", proxy.username] : []),
        "--format", "json",
      ], { extraEnv: proxy.password ? { NBC_PROXY_PASSWORD: proxy.password } : {}, timeoutMs: 60_000 });
    }
    case "manual_proxy_profile_update": {
      const profileName = String(args.profileName || "").trim();
      if (!profileName) throw userError("Profile name is required.");
      const runtime = ["clawbrowser", "dasbrowser", "camoufox"].includes(args.runtime)
        ? args.runtime
        : "clawbrowser";
      const proxy = await resolvePersonalProxy(args.proxyId, { env: childEnv() });
      assertManualProxyRuntimeSupport(runtime, proxy);
      return await executeNextctl([
        "profiles", "set-proxy", profileName,
        "--manual-proxy",
        "--proxy-scheme", proxy.scheme,
        "--proxy-host", proxy.host,
        "--proxy-port", String(proxy.port),
        ...(proxy.username ? ["--proxy-username", proxy.username] : []),
        "--runtime", runtime,
        "--format", "json",
      ], {
        extraEnv: proxy.password ? { NBC_PROXY_PASSWORD: proxy.password } : {},
        requestId: args.requestId,
        timeoutMs: args.timeoutMs,
      });
    }
    case 'user_mcp_list': return userMcp().list(args.workspaceId);
    case 'user_mcp_catalog': return searchCatalog(args, (...request) => systemProxy.fetch(...request));
    case 'user_mcp_github': return githubConfig(args.url, (...request) => systemProxy.fetch(...request));
    case 'user_mcp_add': {
      const config = parseServerInput(args);
      if (JSON.stringify(config).includes('REPLACE_')) throw userError('Fill in the required values marked REPLACE_ before connecting.');
      if (!await userMcp().available()) throw userError('Secure storage is unavailable. Unlock your system keychain and try again.');
      const existing = await userMcp().list(args.workspaceId);
      if (existing.some(server => server.name.toLowerCase() === config.name.toLowerCase())) throw userError('A server with this name already exists.');
      if (existing.length >= 20) throw userError('A workspace can contain up to 20 MCP servers.');
      const tools = await inspectUserMcp(config, userMcpDependencies());
      return userMcp().add(args.workspaceId, config, tools);
    }
    case 'user_mcp_test': {
      const config = await userMcp().get(args.workspaceId, args.id);
      const tools = await inspectUserMcp(config, userMcpDependencies());
      await userMcp().change(args.workspaceId, args.id, { tools, checkedAt: new Date().toISOString() });
      return { tools };
    }
    case 'user_mcp_toggle': await userMcp().change(args.workspaceId, args.id, { enabled: args.enabled === true }); return null;
    case 'user_mcp_remove': await userMcp().remove(args.workspaceId, args.id); return null;
    case "nextctl_resolve": return await resolveOrInstallNextctl();
    case "nextctl_install_status": return nextctlInstallStatus;
    case "nextctl_reinstall": {
      if (process.env.NEXTCTL_BIN) throw userError("Update the CLI selected by NEXTCTL_BIN, then restart Nextbrowser.");
      const installed = await installManagedNextctl();
      await requireCompatibleNextctl(installed);
      verifiedNextctlBin = installed;
      return true;
    }
    case "browser_runtime_install_status": return browserRuntimeInstallStatus;
    case "browser_runtime_available": {
      const runtime = ["clawbrowser", "dasbrowser", "camoufox"].includes(args.runtime) ? args.runtime : "clawbrowser";
      if (runtime === "camoufox") return !!(await installedCamoufoxExecutable());
      if (runtime === "dasbrowser") return !!resolveDasbrowserRuntime(dasbrowserRuntimeOptions());
      return !!resolveBrowserRuntime({ platform: process.platform, homeDir: home(), env: process.env, runtimeRoot: nextbrowserRuntimeRoot() });
    }
    case "nextctl_run": {
      // An explicit development executable belongs to its build checkout.
      // The daily release updater must not overwrite it with a production CLI.
      if (process.env.NEXTCTL_BIN && args.args?.[0] === "update") {
        return { code: 0, stdout: "Development CLI pinned by NEXTCTL_BIN; release updates disabled.\n", stderr: "" };
      }
      // The agent integration install would copy this app's nbc over a newer
      // one on PATH (nbc-install-guard.cjs). The newer nbc keeps its own.
      if (isAgentIntegrationInstall(args.args)) {
        const newer = await newerNbcAtInstallTarget({
          // A CLI that cannot be resolved fails in executeNextctl below, as before.
          appBinary: await resolveOrInstallNextctl().catch(() => null),
          homeDir: home(),
          exists: async (file) => launchable(file),
          readVersion: (binary) => readCLIVersion(binary, run),
        }).catch(() => undefined);
        if (newer) {
          const note = `Kept nbc ${newer.installed} at ${newer.target}: this app's nbc ${newer.own} is older, so the agent integration install was skipped.`;
          console.info(`[nextctl_agent_install] ${note}`);
          return { code: 0, stdout: "", stderr: note };
        }
      }
      return executeNextctl(args.args || [], {
        extraEnv: args.extraEnv || {},
        requestId: args.requestId,
        timeoutMs: args.timeoutMs,
      });
    }
    case "nextctl_cancel": return cancelCommand(args.requestId) || cancelBrowserRuntimeInstall(args.requestId);
    case "support_diagnostics_copy": {
      const pinned = process.env.NEXTCTL_BIN ? expand(process.env.NEXTCTL_BIN) : null;
      const binary = (pinned && launchable(pinned) ? pinned : null) || verifiedNextctlBin || (launchable(managedNextctlBin()) ? managedNextctlBin() : null);
      let cliResult;
      if (binary) cliResult = await run(binary, ['debug', '--check-auth', '--format', 'json'], { NBC_AUTO_UPDATE: '0' }, { timeoutMs: 7_000 }).catch(() => null);
      const report = buildSupportDiagnostics({ appVersion: appBuildVersion, platform: process.platform, arch: process.arch, osVersion: systemVersion(), cliPath: binary, cliResult,
        runtimes: await installedBrowserRuntimes().catch(() => []), errors: errorReporter.recentErrors || [], homeDir: os.homedir() });
      clipboard.writeText(report.text);
      return { copied: true, cliStatus: report.cliStatus };
    }
    case "nextctl_version": {
      const bin = await resolveOrInstallNextctl(); if (!bin) throw new Error("not found");
      const version = await readCLIVersion(bin, run);
      errorReporter.setNbcVersion(version);
      environmentCollector.setNbcVersion(version);
      return version;
    }
    case "nextctl_supports_skill": { const bin = await resolveOrInstallNextctl(); if (!bin) throw new Error("not found"); return nextctlHasSkill(bin); }
    case "projects_list": return await listProjects({ env: childEnv() });
    case "project_put": return await putProject(String(args.id || ""), args.project, { env: childEnv() });
    case "project_delete": return await deleteProject(String(args.id || ""), { env: childEnv() });
    case "workspaces_list": return await listWorkspaces({ env: childEnv() });
    case "workspace_put": return await putWorkspace(String(args.id || ""), args.workspace, { env: childEnv() });
    case "workspace_delete": return await deleteWorkspace(String(args.id || ""), { env: childEnv() });
    case "feedback_submit": {
      const rating = Number(args.rating);
      if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw userError("Choose a rating from 1 to 5.");
      const comment = typeof args.comment === "string" ? args.comment.trim() : "";
      if (comment.length > 2_000) throw userError("Feedback is limited to 2,000 characters.");
      try {
        return await submitFeedback({
          id: `desktop-feedback:${randomUUID()}`,
          rating,
          comment,
          context: {
            ...feedbackBuildContext({ app, execFileSync }),
            platform: process.platform,
          },
        }, { env: childEnv() });
      } catch (error) {
        if (error?.status === 401) throw userError("Sign in to your Nextbrowser account before sending feedback.");
        throw error;
      }
    }
    case "device_sessions_list": {
      if (!sender || !chromeWindows.has(BrowserWindow.fromWebContents(sender))) throw userError("Open device sessions in the desktop app.");
      return deviceSessions.list();
    }
    case "account_logout": {
      workspaceApps.reset();
      await deviceSessions.logout(() => clearRuntimeCredential({ runtimeRoot: nextbrowserRuntimeRoot() }));
      accountActivity.logout();
      return null;
    }
    case "workspace_profile_created": {
      const workspaceId = String(args.workspaceId || "");
      const name = String(args.name || "").trim();
      const runtime = String(args.runtime || "");
      if (!workspaceId || !name || !["clawbrowser", "camoufox", "dasbrowser"].includes(runtime)) {
        throw userError("A workspace, profile name, and browser runtime are required.");
      }
      for (const [token, record] of activeChatProfileScopes) {
        if (record.workspaceId !== workspaceId) continue;
        record.update = (record.update || Promise.resolve()).catch(() => undefined).then(async () => {
          const next = await addChatWorkspaceProfile(record, name, runtime);
          agentControlScopes.set(token, next);
        });
        await record.update;
      }
      return null;
    }
    case "pairing_start": {
      return apiFetchJSON(args.apiBaseUrl, "/v1/pairing-requests/browser", {
        method: "POST",
        body: JSON.stringify({
          display_name: args.displayName || os.hostname() || "Nextbrowser Desktop",
          runtime_name: "nextbrowser-desktop",
          version: args.version || app.getVersion(),
          platform: process.platform,
          os: `${process.platform} ${os.release()}`,
          hostname: os.hostname(),
          metadata: { app: "Nextbrowser" },
        }),
      });
    }
    case "pairing_poll": {
      const id = encodeURIComponent(String(args.pairingId || ""));
      const token = encodeURIComponent(String(args.pollToken || ""));
      return apiFetchJSON(args.apiBaseUrl, `/v1/pairing-requests/${id}?poll_token=${token}`);
    }
    case "account_github_accounts": return githubAccounts(childEnv()).list();
    case "account_github_login": return linkGitHubAccount(sender, args.login, { env: childEnv(), openExternal: url => shell.openExternal(url) });
    case "account_github_approve": return approveGitHubLink(sender, args.login);
    case "account_github_cancel": return cancelGitHubLink(sender);
    case "account_github_unlink":
      cancelGitHubLink(sender);
      return unlinkGitHubAccount(args.githubUserId, { env: childEnv() });
    case "account_manage_identity": {
      if (!["email", "password"].includes(args.action)) throw Error("Unknown account setting.");
      const origin = "https://app.nextbrowser.com";
      try {
        const result = await fetch(origin + "/api/account/capabilities", {redirect:"error",signal:AbortSignal.timeout(5000)});
        if (!result.ok || (await result.json()).accountSettings !== 1) return false;
      } catch { return false; }
      await shell.openExternal(origin + "/api/session/login?next=" + encodeURIComponent("/account?edit=" + args.action));
      return true;
    }
    case "open_external": {
      await shell.openExternal(String(args.url || ""));
      return null;
    }
    case "nodemaven_send_invite": return sendNodeMavenInvite({ env: childEnv() });
    case "app_platform": return { platform: process.platform, arch: process.arch };
    case "app_set_interface_language":
      return require("./interface-messages.cjs").setInterfaceLanguage(args.language);
    case "app_input_languages": {
      const window = sender && BrowserWindow.fromWebContents(sender);
      const handle = process.platform === "win32" && window?.getNativeWindowHandle();
      const helper = process.platform === "win32" ? liveWindowHelper
        : path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "build"), "input-language");
      return require("./input-language.cjs").inputLanguages({ platform: process.platform, helper,
        windowHandle: handle ? (handle.length === 8 ? handle.readBigUInt64LE() : handle.readUInt32LE()).toString() : undefined,
        preferredLanguages: () => app.getPreferredSystemLanguages() });
    }
    case "error_reporting_status": return errorReporter.status();
    case "error_reporting_set": return errorReporter.setUserEnabled(args.enabled !== false);
    case "product_journey": {
      const window = sender && BrowserWindow.fromWebContents(sender);
      if (!window || !chromeWindows.has(window)) return;
      return journeyReporter.report(args.event);
    }
    case "client_environment_status": return clientEnvironment.status();
    case "client_environment_set": return clientEnvironment.setGroup(String(args.group || ""), args.enabled !== false);
    case "client_environment_app_setup": {
      environmentCollector.setAppSetup(args);
      clientEnvironment.checkSoon();
      return null;
    }
    case "app_focus": {
      focusMainWindow();
      setTimeout(() => focusMainWindow(), 400);
      return null;
    }
    case "app_window_state":
    case "app_window_control": {
      const owner = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null;
      if (!owner || !chromeWindows.has(owner) || owner.webContents !== sender) throw userError("Window controls are unavailable here.");
      return command === "app_window_state" ? windowState(owner) : controlWindow(owner, args.action);
    }
    case "app_set_theme": {
      const theme = args.theme === "light" ? "light" : "dark";
      nativeTheme.themeSource = args.preference === "system" ? "system" : theme;
      for (const window of desktopWindows()) {
        // The macOS app window stays transparent; its page paints the background.
        if (process.platform === "darwin" && chromeWindows.has(window)) continue;
        if (!applyWindowChrome(window, { background: args.background, foreground: args.foreground, factor: window.webContents.getZoomFactor() }, process.platform, chromeWindows.has(window))) {
          window.setBackgroundColor(theme === "light" ? "#f5f5f7" : "#15141c");
        }
      }
      return null;
    }
    case "app_set_zoom_factor": {
      // Chromium's native page zoom (not the CSS `zoom` property): it
      // recalculates layout, scroll, and fixed positioning the same way a
      // real Ctrl/Cmd+ zoom does, instead of naively scaling pixel values
      // that were never meant to grow past the window's own size.
      const factor = Number(args.factor);
      if (!Number.isFinite(factor) || factor < 0.5 || factor > 2) throw userError("Zoom factor out of range.");
      if (sender && !sender.isDestroyed()) {
        sender.setZoomFactor(factor);
        const owner = BrowserWindow.fromWebContents(sender);
        if (owner && chromeWindows.has(owner)) applyWindowZoom(owner, factor, process.platform);
      }
      return null;
    }
    case "builtin_agent_status": return await builtinAgentStatus();
    // Written here, not by the window's settings cache, so that the next run
    // and the status right after it read the new choice.
    case "builtin_agent_settings_save": {
      const preset = BUILTIN_AGENT_PROVIDERS[args.provider];
      if (!preset) throw userError("Choose a provider.");
      const baseURL = preset.id === "custom" ? normalizeBaseURL(args.baseURL) : "";
      if (preset.id === "custom" && !baseURL) throw userError("Enter the provider's base URL, such as http://localhost:11434/v1. Put a key in the key field, not in the URL.");
      const model = cleanModelId(args.model);
      if (!model) throw userError("Pick a model.");
      if (preset.id === "openrouter" && !isFreeOpenRouterModel(model)) throw userError("Pick a free OpenRouter model.");
      if (preset.id === "nvidia" && model !== defaultModelFor("nvidia") && await managedAgentEndpoint("nvidia")) throw userError("Choose a model from the Nextbrowser NVIDIA catalog.");
      await appSettings().update({ values: { [BUILTIN_AGENT_SETTINGS_KEY]: JSON.stringify({ provider: preset.id, baseURL, model }) } });
      return await builtinAgentStatus();
    }
    case "builtin_agent_key_save": {
      const preset = BUILTIN_AGENT_PROVIDERS[args.provider];
      if (!preset) throw userError("Choose a provider.");
      if (preset.id === "openrouter") throw userError("OpenRouter uses your Nextbrowser account.");
      await builtinAgentKeys().save(preset.id, args.key);
      return await builtinAgentStatus();
    }
    case "builtin_agent_key_clear": {
      const preset = BUILTIN_AGENT_PROVIDERS[args.provider];
      if (!preset) throw userError("Choose a provider.");
      await builtinAgentKeys().clear(preset.id);
      return await builtinAgentStatus();
    }
    // A provider's answers are results here, not failures: the setup shows them.
    case "builtin_agent_models": {
      const { preset, client } = await builtinAgentSetupClient(args);
      try {
        const listed = await client.listModels();
        return { models: offeredModels(preset.id, listed), defaultModel: defaultModelFor(preset.id, listed) };
      } catch (error) {
        if (!(error instanceof ProviderError)) throw error;
        return { models: [], defaultModel: defaultModelFor(preset.id, []), error: error.message, code: error.code };
      }
    }
    case "builtin_agent_test": {
      const { preset, client } = await builtinAgentSetupClient(args);
      const model = cleanModelId(args.model);
      if (!model) throw userError("Pick a model first.");
      return await testProvider({ client, model, providerName: preset.name });
    }
    case "agent_authorize": {
      const bin = resolveBinary(args.binary, args.envVar); if (!bin) throw userError(`${args.binary} executable not found.`);
      const r = await run(bin, ["--version"]); if (r.code !== 0) throw new Error(`${args.binary} is not ready: ${(r.stdout + r.stderr).trim()}`);
      return (r.stdout + r.stderr).trim() || args.binary;
    }
    case "agent_check_login": {
      if (!args.statusArgs?.length) return null;
      const bin = resolveBinary(args.binary, args.envVar); if (!bin) throw userError(`${args.binary} executable not found.`);
      return agentLoginStatus(await run(bin, args.statusArgs));
    }
    case "open_terminal_login": {
      const bin = resolveBinary(args.binary, args.envVar); if (!bin) throw userError(`${args.binary} executable not found.`);
      const loginArgs = args.loginArgs || [];
      if (process.platform === "darwin") {
        const cmd = [bin, ...loginArgs].map(quotePosix).join(" ").replaceAll("\\", "\\\\").replaceAll('"', '\\"');
        spawn("osascript", ["-e", `tell application "Terminal"\nactivate\ndo script "${cmd}"\nend tell`], { detached: true, stdio: "ignore" }).unref();
      } else if (process.platform === "win32") {
        spawn("cmd.exe", ["/D", "/S", "/C", "start", "Nextbrowser agent login", "cmd", "/k", bin, ...loginArgs], { detached: true, stdio: "ignore", windowsHide: false }).unref();
      } else {
        await openLinuxTerminal([bin, ...loginArgs].map(quotePosix).join(" "), { spawn });
      }
      return null;
    }
    case "read_file": return fs.readFile(args.path, "utf8");
    case "browser_verification_failure_choice": {
      const owner = desktopDialogOwner();
      const options = verificationFailureDialogOptions(args);
      const result = owner
        ? await dialog.showMessageBox(owner, options)
        : await dialog.showMessageBox(options);
      return verificationFailureDialogChoice(args.proxyExpected, result.response, args.attempts);
    }
    case "ssh_config_hosts": {
      const requestedPath = typeof args.configPath === "string" ? args.configPath.trim() : "";
      if (requestedPath.length > 4096 || requestedPath.includes("\0")) throw userError("Invalid SSH config path.");
      if (requestedPath.startsWith("\\\\") || /^\/\/[^/]/.test(requestedPath)) {
        throw userError("Network SSH config paths are not supported.");
      }
      const configPath = requestedPath ? path.resolve(expand(requestedPath)) : defaultSSHConfigPath(home());
      return discoverSSHHosts({
        configPath,
        homeDir: home(),
        explicitConfig: !!requestedPath,
        env: childEnv(),
      });
    }
    case "select_ssh_config": {
      const owner = desktopDialogOwner();
      const options = {
        title: translate("Choose SSH config"),
        defaultPath: defaultSSHConfigPath(home()),
        properties: ["openFile"],
        filters: [
          { name: translate("SSH config"), extensions: ["conf", "config"] },
          { name: translate("All files"), extensions: ["*"] },
        ],
      };
      const result = owner ? await dialog.showOpenDialog(owner, options) : await dialog.showOpenDialog(options);
      if (result.canceled || !result.filePaths[0]) return null;
      const selectedPath = result.filePaths[0];
      if (selectedPath.startsWith("\\\\") || /^\/\/[^/]/.test(selectedPath)) {
        throw userError("Network SSH config paths are not supported.");
      }
      if (!isAllowedExplicitConfigPath(selectedPath)) {
        throw userError("Choose an SSH config named config or using a .conf or .config extension.");
      }
      return path.resolve(selectedPath);
    }
    case "select_chat_files": {
      const owner = desktopDialogOwner();
      const result = await dialog.showOpenDialog(owner, {
        title: translate("Attach files to chat"),
        properties: ["openFile", "multiSelections"],
      });
      if (result.canceled) return [];
      return Promise.all(result.filePaths.map(async (file) => {
        const stat = await fs.stat(file);
        return { name: path.basename(file), path: file, size: stat.size };
      }));
    }
    case "artifact_list": {
      return await localAutomationArtifacts().list(String(args.workspaceId || ""));
    }
    case "artifact_validate": {
      return await localAutomationArtifacts().validate(String(args.workspaceId || ""), String(args.id || ""));
    }
    case "artifact_import": {
      const workspaceId = String(args.workspaceId || "");
      const owner = desktopDialogOwner();
      const result = await dialog.showOpenDialog(owner, {
        title: translate("Add artifacts"),
        properties: ["openFile", "multiSelections"],
      });
      if (result.canceled) return { artifacts: await localAutomationArtifacts().list(workspaceId), imported: 0, failed: [], skipped: 0 };
      const importable = result.filePaths.slice(0, 20);
      const skipped = result.filePaths.length - importable.length;
      const failed = [];
      let imported = 0;
      // Import each file independently so one unreadable/oversized file does
      // not hide the files that were imported successfully.
      for (const selected of importable) {
        try {
          await localAutomationArtifacts().importFile(workspaceId, selected);
          imported += 1;
        } catch (error) {
          failed.push({ path: path.basename(selected), error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { artifacts: await localAutomationArtifacts().list(workspaceId), imported, failed, skipped };
    }
    case "artifact_open": {
      const target = await localAutomationArtifacts().resolvePath(String(args.workspaceId || ""), String(args.id || ""));
      const error = await shell.openPath(target);
      if (error) throw new Error(error);
      return null;
    }
    case "artifact_reveal": {
      const target = await localAutomationArtifacts().resolvePath(String(args.workspaceId || ""), String(args.id || ""));
      shell.showItemInFolder(target);
      return null;
    }
    case "artifact_delete": {
      return await localAutomationArtifacts().delete(String(args.workspaceId || ""), String(args.id || ""));
    }
    case "artifact_workspace_delete": {
      return await localAutomationArtifacts().deleteWorkspace(String(args.workspaceId || ""));
    }
    case "automation_workflows_list": return (await listAutomationWorkflows({ env: childEnv() })).map((workflow) => annotateWorkflow(workflow, sharedAutomationCopies()));
    case "automation_workflow_put": return annotateWorkflow(await putAutomationWorkflow(args.workflow || {}, { env: childEnv() }), sharedAutomationCopies());
    case "automation_workflow_delete": return await deleteAutomationWorkflow(String(args.id || ""), { env: childEnv() });
    case "automation_recordings_list": return (await listAutomationRecordings({ env: childEnv() })).map((recording) => annotateRecording(recording, sharedAutomationCopies()));
    case "automation_recording_put": return await putAutomationRecording(args.recording || {}, { env: childEnv() });
    case "automation_recording_delete": return await deleteAutomationRecording(String(args.id || ""), { env: childEnv() });
    case "automation_shares_list": return await listAutomationShares(String(args.box || "inbox"), { env: childEnv() });
    case "automation_share_create": return await createAutomationShare(args.share || {}, { env: childEnv() });
    case "automation_share_accept": return await acceptSharedAutomation(String(args.id || ""), { env: childEnv() });
    case "automation_share_decline": return await declineAutomationShare(String(args.id || ""), { env: childEnv() });
    case "automation_share_revoke": return await revokeAutomationShare(String(args.id || ""), { env: childEnv() });
    case "automation_runs_list": return await listAutomationRuns(String(args.workspaceId || ""), { env: childEnv() });
    case "automation_seed_examples": {
      const workspaceId = String(args.workspaceId || "");
      const [backend, artifacts] = await Promise.all([
        seedAutomationExamples({ env: childEnv() }),
        localAutomationArtifacts().seedExamples(workspaceId),
      ]);
      return { seeded: { ...backend.seeded, artifacts } };
    }
    case "automation_run_create": return await createAutomationRun(args.run || {}, { env: childEnv() });
    case "automation_run_update": return await updateAutomationRun(String(args.id || ""), args.update || {}, { env: childEnv() });
    case "automation_recipe_execute": {
      const binary = await resolveOrInstallNextctl();
      if (!binary) throw new Error("Nextbrowser browser runtime is unavailable.");
      const requestedRuntime = ["clawbrowser", "dasbrowser", "camoufox", "multilogin"].includes(args.runtime) ? args.runtime : "clawbrowser";
      if (requestedRuntime === "multilogin") await initializeMultiloginCredential();
      const runtimeBin = requestedRuntime === "dasbrowser" ? await ensureDasbrowserRuntime() : undefined;
      const runtime = requestedRuntime === "dasbrowser" ? "chromium" : requestedRuntime;
      const result = await executeAutomationRecipe({
        executionId: args.executionId,
        recipe: args.recipe,
        sharedCopy: args.sharedCopy === true || sharedAutomationCopies().has(String(args.sourceId || "")),
        parameters: args.parameters,
        profile: args.profile,
        runtime,
        multiloginProfileId: args.multiloginProfileId,
        multiloginFolderId: args.multiloginFolderId,
        runtimeBin,
      }, {
        binary,
        env: childEnv(),
        onRunnerExit: reportRunnerExit,
        onProgress: (progress) => emit("automation:recipe-progress", progress),
        onLocalAction: (action, context) => saveAutomationArtifact({
          action,
          results: context.results,
          workspaceId: String(args.workspaceId || ""),
          runId: args.backendRunId ? String(args.backendRunId) : undefined,
          store: localAutomationArtifacts(),
        }),
        onStep: args.backendRunId ? ({ position, ...update }) => updateAutomationRunStep(String(args.backendRunId), position, update, { env: childEnv() }).catch(() => undefined) : undefined,
      });
      reportDescribed(() => describeAutomationResult({ result, runtime }));
      return result;
    }
    case "automation_recipe_cancel": return cancelAutomationRecipe(String(args.executionId || ""));
    case "automation_page_recording_start": {
      const binary = await resolveOrInstallNextctl();
      if (!binary) throw new Error("Nextbrowser browser runtime is unavailable.");
      const requestedRuntime = ["clawbrowser", "dasbrowser", "camoufox", "multilogin"].includes(args.runtime) ? args.runtime : "clawbrowser";
      if (requestedRuntime === "multilogin") await initializeMultiloginCredential();
      const runtimeBin = requestedRuntime === "dasbrowser" ? await ensureDasbrowserRuntime() : undefined;
      return await startAutomationPageRecording({
        recordingId: args.recordingId,
        profile: args.profile,
        runtime: requestedRuntime === "dasbrowser" ? "chromium" : requestedRuntime,
        runtimeBin,
        attach: args.attach !== false,
      }, { binary, env: childEnv(), onRunnerExit: reportRunnerExit });
    }
    case "automation_page_recording_attach": return await attachAutomationPageRecording(String(args.recordingId || ""));
    case "automation_page_recording_stop": return await stopAutomationPageRecording(String(args.recordingId || ""));
    case "automation_element_pick": {
      const binary = await resolveOrInstallNextctl();
      if (!binary) throw new Error("Nextbrowser browser runtime is unavailable.");
      const requestedRuntime = ["clawbrowser", "dasbrowser", "camoufox", "multilogin"].includes(args.runtime) ? args.runtime : "clawbrowser";
      if (requestedRuntime === "multilogin") await initializeMultiloginCredential();
      const runtimeBin = requestedRuntime === "dasbrowser" ? await ensureDasbrowserRuntime() : undefined;
      const owner = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : undefined;
      try {
        return await pickAutomationElement({
          pickId: args.pickId,
          mode: args.mode,
          container: args.container,
          fieldName: args.fieldName,
          openUrl: args.openUrl,
          profile: args.profile,
          runtime: requestedRuntime === "dasbrowser" ? "chromium" : requestedRuntime,
          runtimeBin,
        }, {
          binary,
          env: childEnv(),
          onRunnerExit: reportRunnerExit,
          onReady: () => { if (owner && !owner.isDestroyed()) owner.minimize(); },
        });
      } finally {
        if (owner && !owner.isDestroyed()) { owner.restore(); owner.show(); owner.focus(); }
      }
    }
    case "automation_element_pick_cancel": return cancelAutomationElementPick(String(args.pickId || ""));
    case "select_terminal_files": {
      const owner = desktopDialogOwner();
      const result = await dialog.showOpenDialog(owner, {
        title: translate("Attach files to terminal"),
        properties: ["openFile", "multiSelections"],
      });
      if (result.canceled) return [];
      const conversation = String(args.conversationId || "terminal")
        .replace(/[^A-Za-z0-9_-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 96) || "terminal";
      const attachmentDir = path.join(localAgentWorkspace(), ".attachments", conversation);
      await fs.mkdir(attachmentDir, { recursive: true, mode: 0o700 });
      const files = [];
      let totalSize = 0;
      for (const selected of result.filePaths.slice(0, 20)) {
        const source = await fs.realpath(selected);
        const stat = await fs.stat(source);
        if (!stat.isFile()) throw userError(`${path.basename(source)} is not a regular file.`);
        if (stat.size > 30 * 1024 * 1024) throw userError(`${path.basename(source)} is larger than the 30 MB per-file limit used for reliable Claude Code and Codex attachments.`);
        totalSize += stat.size;
        if (totalSize > 600 * 1024 * 1024) throw userError("Terminal attachments are limited to 600 MB per selection.");
        const safeName = path.basename(source).replace(/[\\/:*?"<>|\x00-\x1f]/g, "-").slice(0, 180) || "file";
        const target = path.join(attachmentDir, `${randomUUID()}-${safeName}`);
        // Prefer copy-on-write cloning where the filesystem supports it. This
        // keeps large explicit attachments sandbox-readable without doubling
        // their disk usage; Node falls back to a regular copy when unavailable.
        await fs.copyFile(source, target, fsSync.constants.COPYFILE_FICLONE);
        if (process.platform !== "win32") await fs.chmod(target, 0o600);
        files.push({ name: path.basename(source), path: target, size: stat.size });
      }
      return files;
    }
    case "remove_terminal_file": {
      const workspace = localAgentWorkspace();
      const attachmentRoot = path.resolve(workspace, ".attachments");
      const target = path.resolve(String(args.path || ""));
      const relative = path.relative(attachmentRoot, target);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
        throw userError("Refusing to remove a file outside the terminal attachment directory.");
      }
      await fs.rm(target, { force: true });
      return null;
    }
    case "open_path": {
      // A file the user moved or deleted, or one no app opens.
      const error = await shell.openPath(path.resolve(String(args.path || "")));
      if (error) throw userError(error);
      return null;
    }
    case "show_item_in_folder": {
      shell.showItemInFolder(path.resolve(String(args.path || "")));
      return null;
    }
    case "write_temp_skill": {
      const slug = String(args.slug || "custom").replace(/[^A-Za-z0-9_-]/g, "") || "custom";
      const file = path.join(os.tmpdir(), `${slug}-${process.pid}-${Date.now()}.md`); await fs.writeFile(file, args.content, "utf8"); return file;
    }
    case "write_local_skill": {
      const slug = String(args.slug || "browser-workflow").toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "browser-workflow";
      const dir = path.join(dataDir(), "local-skills", slug);
      await fs.mkdir(dir, { recursive: true });
      const file = path.join(dir, "SKILL.md");
      await fs.writeFile(file, String(args.content || ""), "utf8");
      return file;
    }
    case "delete_local_skill": {
      const slug = String(args.slug || "").toLowerCase().replace(/[^a-z0-9_-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
      if (slug) await fs.rm(path.join(dataDir(), "local-skills", slug), { recursive: true, force: true });
      return null;
    }
    case "remove_temp_file": {
      const file = path.resolve(args.path); if (path.dirname(file) !== path.resolve(os.tmpdir())) throw userError("Refusing to remove a file outside the temporary directory.");
      await fs.rm(file, { force: true }); return null;
    }
    case "app_data_read": { try { return await fs.readFile(path.join(dataDir(), safeName(args.name)), "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw e; } }
    case "app_data_write": {
      await writeFileAtomic(path.join(dataDir(), safeName(args.name)), args.content);
      return null;
    }
    // Append-only app data is how a log grows: one line at a time, never a
    // rewrite of the whole file. The file is bounded — once it outgrows its
    // limit it is rotated aside once, so a loop that runs for weeks leaves two
    // generations at most.
    case "app_data_append": {
      await fs.mkdir(dataDir(), { recursive: true });
      const target = path.join(dataDir(), safeName(args.name));
      const limit = Number(args.maxBytes) > 0 ? Number(args.maxBytes) : APP_DATA_APPEND_LIMIT_BYTES;
      try {
        const stat = await fs.stat(target);
        if (stat.size >= limit) { await fs.rm(`${target}.1`, { force: true }); await fs.rename(target, `${target}.1`); }
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await fs.appendFile(target, String(args.content ?? ""), "utf8");
      return null;
    }
    case "app_data_reveal": {
      const target = path.join(dataDir(), safeName(args.name));
      try { await fs.access(target); } catch { await fs.mkdir(dataDir(), { recursive: true }); await fs.writeFile(target, "", "utf8"); }
      shell.showItemInFolder(target);
      return null;
    }
    case "working_directory": {
      // Keep coding-agent discovery outside ~/Library/Application Support.
      // Agents walk parent directories for config/instruction files; inside
      // Library that can make macOS attribute unrelated TCC access requests
      // (Music, other apps' data, protected folders) to Nextbrowser.
      const dir = localAgentWorkspace();
      await fs.mkdir(dir, { recursive: true });
      await ensureWorkspaceInstructions(dir);
      return dir;
    }
    // Read-only view of one file an agent keeps in its workspace, which is how
    // the UI shows what a skill recorded. The renderer never writes there: the
    // file belongs to the agent, and a write from here could overwrite a run.
    case "workspace_file_read": {
      const file = path.join(localAgentWorkspace(), safeName(args.name));
      try {
        const content = await fs.readFile(file, "utf8");
        return content.length > MAX_WORKSPACE_FILE_BYTES ? content.slice(0, MAX_WORKSPACE_FILE_BYTES) : content;
      } catch (e) {
        if (e.code === "ENOENT") return null;
        throw e;
      }
    }
    case "agent_run": {
      // The built-in Nextbrowser agent runs in this process: no CLI to find.
      const builtin = args.agentId === BUILTIN_AGENT_ID;
      const bin = builtin ? "" : resolveBinary(args.binary, args.envVar);
      if (!builtin && !bin) throw userError(`${args.binary} executable not found.`);
      const conversationId = String(args.conversationId || "");
      // Keep the reply ID reserved through cleanup of its scope file.
      if (agentDispatches.has(args.replyId)) throw userError("An agent is already running for this reply.");
      const controlToken = randomUUID();
      const dispatch = new AbortController();
      agentDispatches.set(args.replyId, dispatch);
      let profileScopeFile;
      try {
        const controlURL = await ensureAgentControlServer();
        dispatch.signal.throwIfAborted();
        const profileScope = new Map(
          (Array.isArray(args.browserProfiles) ? args.browserProfiles : [])
            .filter((item) => item && typeof item.name === "string" && ["clawbrowser", "dasbrowser", "camoufox"].includes(item.runtime))
            .map((item) => [item.name, {
              runtime: item.runtime,
              conversationId,
              ownerConversationId: typeof item.ownerConversationId === "string" ? item.ownerConversationId : "",
              wasRunning: item.running === true,
            }]),
        );
        for (const [profile, access] of profileScope) {
          if (access.ownerConversationId) agentControlProfileOwners.set(profile, access.ownerConversationId);
        }
        agentControlScopes.set(controlToken, profileScope);
        const desktop = desktopAgentContext(args.agentId, sender, args.workspaceId, args.plain);
        const {miniApps:desktopScope, desktopSettings} = desktop;
        const artifactScope = args.workspaceId
          ? { workspaceId: String(args.workspaceId), conversationId, agentId: String(args.agentId || "codex"),
            ...desktop, replyId:args.replyId }
          : null;
        if (artifactScope) agentControlArtifactScopes.set(controlToken, artifactScope);
        const profileScopeDir = path.join(nextbrowserRuntimeRoot(), "chat-scopes");
        await fs.mkdir(profileScopeDir, { recursive: true });
        dispatch.signal.throwIfAborted();
        // A restored reply ID is data, not a filename. Only clean up a file
        // we successfully created, including when writing its contents fails.
        const scopePath = path.join(profileScopeDir, `${randomUUID()}.json`);
        const scopeData = JSON.stringify(mcpProfileScope(profileScope, args.multiloginSelection));
        const scopeHandle = await fs.open(scopePath, "wx", 0o600);
        profileScopeFile = scopePath;
        await scopeHandle.writeFile(scopeData, "utf8").finally(() => scopeHandle.close());
        dispatch.signal.throwIfAborted();
        // A plain run is a one-shot call with nothing of the chat around it: no
        // workspace instructions, no Clawbrowser MCP, and a working directory of
        // its own. The X reply engine drafts this way — what it hands the model
        // is a stranger's post, and that post must not reach a browser tool.
        const plain = args.plain === true;
        if (!plain && args.workspaceId) activeChatProfileScopes.set(controlToken, {
          workspaceId: String(args.workspaceId), conversationId, profileScope, profileScopeFile,
          multiloginSelection: args.multiloginSelection,
        });
        const cwd = plain ? await plainRunDir() : args.workingDir;
        if (!plain && !builtin && args.workingDir) await ensureWorkspaceInstructions(args.workingDir, String(args.browserContext || ""));
        dispatch.signal.throwIfAborted();
        let agentArgs = args.args || [];
        let stdinText = args.stdinText;
        if (!plain && (builtin || args.agentId === 'codex' || desktopSettings.effective.harness2Recovery)) {
          let installed;
          // The inventory is a hint. A changed workspace or unreadable package
          // must not prevent a chat from starting or retain its control token.
          if (desktopScope) {
            try { installed = miniApps().installedApps(desktopScope).map(app => app.id); }
            catch { /* The live MCP call reports discovery errors to the agent. */ }
          }
          const preamble = miniAppMcp.turnContext(desktopSettings, installed) + '\n\n';
          if (typeof stdinText === 'string' || builtin || args.agentId === 'codex') stdinText = preamble + (stdinText ?? '');
          else if (Number.isInteger(args.promptArgIndex) && typeof agentArgs[args.promptArgIndex] === 'string') {
            agentArgs = [...agentArgs];
            agentArgs[args.promptArgIndex] = preamble + agentArgs[args.promptArgIndex];
          }
        }
        if (args.agentId === 'claude' && desktop.comparison) agentArgs = [...miniAppMcp.claudeArgs(controlURL), ...agentArgs];
        let customMcpEnv = {};
        if (!plain && args.agentId === "codex") {
          await ensureCodexTerminalProfile();
          dispatch.signal.throwIfAborted();
          const nextctlBin = await resolveOrInstallNextctl();
          dispatch.signal.throwIfAborted();
          if (!nextctlBin) throw new Error("nextctl is required for Clawbrowser MCP.");
          const requestedTraceFile = activeAutomationTraceFile();
          const supportedTraceFile = requestedTraceFile && await nextctlHasAutomationTrace(nextctlBin)
            ? requestedTraceFile
            : "";
          dispatch.signal.throwIfAborted();
          const browserMcpArgs = codexClawbrowserMCPArgs(nextctlBin, supportedTraceFile, String(args.workspaceId || ''), desktopSettings.effective.preferWebsiteWebMCP);
          if (artifactScope?.miniApps) browserMcpArgs.push(...miniAppMcp.codexArgs(controlURL));
          agentArgs = [...browserMcpArgs, ...agentArgs];
          if (args.workspaceId) {
            const custom = codexUserMcp(await userMcp().enabled(args.workspaceId));
            agentArgs = [...browserMcpArgs, ...custom.args, ...(args.args || [])];
            customMcpEnv = custom.env;
          }
        }
        const emitStep = (step) => { if (step) emit("agent:step", [args.replyId, step]); };
        const emitText = (text) => emit("agent:chunk", [args.replyId, text]);
        const claudeStream = args.stepFormat === "claude-stream-json"
          ? createClaudeStreamDecoder({ onText: emitText, onStep: emitStep })
          : null;
        const codexSteps = args.stepFormat === "codex-stderr" ? createCodexStepDecoder({ onStep: emitStep }) : null;
        const startedAt = Date.now();
        // Both runners register their live handle synchronously after this check.
        dispatch.signal.throwIfAborted();
        if (builtin) {
          const browserProfiles = Array.isArray(args.browserProfiles) ? args.browserProfiles : [];
          const selected = browserProfiles.find((item) => item?.selected === true && profileScope.has(item.name));
          const result = await runBuiltinAgent({
            replyId: args.replyId,
            prompt: String(stdinText ?? ""),
            chatTurn: plain ? undefined : args.chatTurn,
            desktopSettings,
            plain,
            run: plain ? "plain" : "chat",
            mcpEnv: {
              NEXTBROWSER_CONTROL_URL: controlURL,
              NEXTBROWSER_WORKSPACE_ID: String(args.workspaceId || ""),
              NEXTBROWSER_CONTROL_TOKEN: controlToken,
              NEXTBROWSER_ALLOWED_PROFILES_JSON: JSON.stringify(mcpProfileScope(profileScope, args.multiloginSelection)),
              NEXTBROWSER_PROFILE_SCOPE_FILE: profileScopeFile,
            },
            // The chat's profile, for a page tool the model calls without one:
            // the selected Multilogin profile's session, the selected profile,
            // or the only one.
            defaultProfile: args.multiloginSelection
              ? Object.keys(mcpProfileScope(new Map(), args.multiloginSelection)).find((name) => name.startsWith("mlx-browser-")) || ""
              : selected?.name || (profileScope.size === 1 ? [...profileScope.keys()][0] : ""),
            onStep: emitStep,
            onReport: plain ? undefined : report => emit("agent:report", [args.replyId, report]),
            ...(plain ? { limits: { runTimeoutMs: 5 * 60_000 } } : {}),
          });
          emit("agent:done", [args.replyId, result.code, result.stderr, result.stdout, result.reason, result.failure]);
          return { code: result.code, stdout: result.stdout, stderr: result.stderr, reason: result.reason, failure: result.failure };
        }
        const spec = commandSpec(bin, agentArgs);
        return await runAgentProcess({
          spawnProcess: spawn,
          file: spec.file,
          args: spec.args,
          cwd,
          env: childEnv({
            ...customMcpEnv,
            NEXTBROWSER_CONTROL_URL: controlURL,
            NEXTBROWSER_WORKSPACE_ID: String(args.workspaceId || ""),
            NEXTBROWSER_CONTROL_TOKEN: controlToken,
            NEXTBROWSER_ALLOWED_PROFILES_JSON: JSON.stringify(mcpProfileScope(profileScope, args.multiloginSelection)),
            NEXTBROWSER_PROFILE_SCOPE_FILE: profileScopeFile,
            ...(activeAutomationTraceFile() ? { NEXTBROWSER_AUTOMATION_TRACE_FILE: activeAutomationTraceFile() } : {}),
          }),
          stdinText,
          onSpawn: (child) => children.set(args.replyId, child),
          onStdout: (chunk) => {
            if (claudeStream) claudeStream.write(chunk);
            else emitText(chunk.toString());
          },
          onStderr: (chunk) => {
            codexSteps?.write(chunk);
            emit("agent:activity", [args.replyId, chunk.toString()]);
          },
          onDone: (result) => {
            children.delete(args.replyId);
            codexSteps?.end();
            // The raw stdout is the event stream; the rest of the app reads it
            // as the reply (empty-reply and sign-in checks included).
            if (claudeStream) result.stdout = claudeStream.end();
            const reason = reportAgentResult({
              agentId: String(args.agentId || ""),
              result,
              durationMs: Date.now() - startedAt,
              plain,
              outcome: { stopped: stoppedAgentRuns.delete(args.replyId), timedOut: timedOutAgentRuns.delete(args.replyId), quitting: appQuitting },
            });
            emit("agent:done", [args.replyId, result.code, result.stderr, result.stdout, reason]);
          },
        });
      } catch (error) {
        if (!dispatch.signal.aborted) throw error;
        const result = { code: 130, stdout: "", stderr: "", reason: "" };
        emit("agent:done", [args.replyId, result.code, result.stderr, result.stdout, result.reason]);
        return result;
      } finally {
        const update = activeChatProfileScopes.get(controlToken)?.update;
        activeChatProfileScopes.delete(controlToken);
        agentControlScopes.delete(controlToken);
        agentControlArtifactScopes.delete(controlToken);
        // A queued workspace_profile_created can still publish the scope and its file.
        if (update) {
          await update.catch(() => undefined);
          agentControlScopes.delete(controlToken);
        }
        if (profileScopeFile) await fs.unlink(profileScopeFile).catch(() => undefined);
        agentDispatches.delete(args.replyId);
      }
    }
    case "workflow_author_run": {
      if (args.agentId === BUILTIN_AGENT_ID) {
        // A one-shot text answer: no browser tools, no workspace.
        const result = await runBuiltinAgent({
          replyId: `author-${randomUUID()}`,
          prompt: String(args.stdinText ?? ""),
          plain: true,
          run: args.purpose === "session_title" ? "session_title" : "workflow_author",
          limits: { runTimeoutMs: 120_000 },
        });
        return { code: result.code, stdout: result.stdout, stderr: result.stderr };
      }
      const bin = resolveBinary(args.binary, args.envVar); if (!bin) throw userError(`${args.binary} executable not found.`);
      const spec = commandSpec(bin, args.args || []);
      const authorDir = args.purpose === "session_title" ? await plainRunDir() : args.workingDir;
      const startedAt = Date.now();
      return new Promise((resolve, reject) => {
        const child = spawn(spec.file, spec.args, {
          cwd: authorDir || undefined,
          env: childEnv(), windowsHide: true,
          stdio: [args.stdinText != null ? "pipe" : "ignore", "pipe", "pipe"],
        });
        let stdout = ""; let stderr = ""; let settled = false; let timedOut = false;
        const append = (current, chunk) => (current + chunk.toString()).slice(-32 * 1024);
        child.stdout.on("data", (chunk) => { stdout = append(stdout, chunk); });
        child.stderr.on("data", (chunk) => { stderr = append(stderr, chunk); });
        const timer = setTimeout(() => { if (!settled) { timedOut = true; child.kill(); } }, 45_000);
        child.on("error", (error) => { clearTimeout(timer); if (!settled) { settled = true; reject(error); } });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (settled) return;
          settled = true;
          const result = { code: code ?? -1, stdout, stderr };
          reportAgentResult({
            agentId: String(args.agentId || path.basename(String(args.binary || "")).replace(/\.(?:exe|cmd)$/i, "")).toLowerCase(),
            result,
            run: args.purpose === "session_title" ? "session_title" : "workflow_author",
            durationMs: Date.now() - startedAt,
            outcome: { timedOut, quitting: appQuitting },
          });
          resolve(result);
        });
        if (args.stdinText != null) child.stdin.end(args.stdinText);
      });
    }
    case "agent_terminate": {
      const builtinRun = builtinAgentRuns.get(args.replyId);
      if (builtinRun) {
        if (args.reason === "timeout") timedOutAgentRuns.add(args.replyId);
        else stoppedAgentRuns.add(args.replyId);
        builtinRun.abort();
        return null;
      }
      const child = children.get(args.replyId);
      if (child) {
        // The app's own time limits pass reason "timeout": that run failed,
        // while a stop without a reason is the user's.
        if (args.reason === "timeout") timedOutAgentRuns.add(args.replyId);
        else stoppedAgentRuns.add(args.replyId);
        await terminateProcessTree(child.pid, { includeRoot: true });
        if (children.get(args.replyId) === child) children.delete(args.replyId);
      } else {
        agentDispatches.get(args.replyId)?.abort();
      }
      return null;
    }
    case "terminal_start": {
      const requestedAgentId = String(args.agentId || "").trim();
      const resolvedAgentId = terminalAgentId(requestedAgentId);
      const agent = TERMINAL_AGENTS[resolvedAgentId];
      if (!agent) throw new Error(`Terminal support for “${requestedAgentId || "this agent"}” is unavailable in the running Nextbrowser ${app.getVersion()} build. Restart Nextbrowser to complete its update, then try again. [TERMINAL_AGENT_UNAVAILABLE]`);
      const bin = resolveBinary(agent.binary, agent.envVar);
      if (!bin) throw userError(`${agent.binary} CLI not found.`);
      const id = randomUUID();
      const controlToken = randomUUID();
      const controlURL = await ensureAgentControlServer();
      const profileScope = new Map(
        (Array.isArray(args.browserProfiles) ? args.browserProfiles : [])
          .filter((item) => item && typeof item.name === "string" && ["clawbrowser", "dasbrowser", "camoufox"].includes(item.runtime))
          .map((item) => [item.name, {
            runtime: item.runtime,
            conversationId: String(args.conversationId || ""),
            ownerConversationId: typeof item.ownerConversationId === "string" ? item.ownerConversationId : "",
            wasRunning: item.running === true,
          }]),
      );
      for (const [profile, access] of profileScope) {
        if (access.ownerConversationId) agentControlProfileOwners.set(profile, access.ownerConversationId);
      }
      agentControlScopes.set(controlToken, profileScope);
      const desktop = desktopAgentContext(resolvedAgentId, sender, args.workspaceId);
      const {desktopSettings} = desktop;
      if (args.workspaceId) agentControlArtifactScopes.set(controlToken, {
        workspaceId: String(args.workspaceId),
        conversationId: String(args.conversationId || ""),
        agentId: resolvedAgentId,
        ...desktop,
      });
      const profileScopeDir = path.join(nextbrowserRuntimeRoot(), "terminal-scopes");
      const profileScopeFile = path.join(profileScopeDir, `${id}.json`);
      await fs.mkdir(profileScopeDir, { recursive: true });
      await fs.writeFile(profileScopeFile, JSON.stringify(mcpProfileScope(profileScope, args.multiloginSelection)), "utf8");
      if (args.workingDir) await ensureWorkspaceInstructions(args.workingDir, String(args.browserContext || ""));
      // Only the app's own workspace folder is trusted on the user's behalf.
      const workspaceDir = localAgentWorkspace();
      if (resolvedAgentId === "claude" && args.workingDir && path.resolve(String(args.workingDir)) === workspaceDir) {
        // Skip Claude Code's first-run screens; a failure only leaves them showing.
        await prepareClaudeTerminalConfig({ workspaceDir, homeDir: home() }).catch(() => undefined);
      }
      const writableDirs = resolvedAgentId === "codex" ? clawbrowserWritableDirs() : [];
      let agentArgs = agent.args || [];
      if (resolvedAgentId === 'claude' && desktop.comparison) agentArgs = [...miniAppMcp.claudeArgs(controlURL), ...agentArgs];
      if (resolvedAgentId === "codex") {
        await ensureCodexTerminalProfile();
        const nextctlBin = await resolveOrInstallNextctl();
        if (!nextctlBin) throw new Error("nextctl is required for Clawbrowser MCP.");
        const requestedTraceFile = activeAutomationTraceFile();
        const supportedTraceFile = requestedTraceFile && await nextctlHasAutomationTrace(nextctlBin)
          ? requestedTraceFile
          : "";
        agentArgs = codexClawbrowserArgs(nextctlBin, supportedTraceFile, String(args.workspaceId || ""), desktopSettings.effective.preferWebsiteWebMCP);
        if (agentControlArtifactScopes.get(controlToken)?.miniApps) agentArgs.push(...miniAppMcp.codexArgs(controlURL));
      }
      await Promise.all(writableDirs.map((dir) => fs.mkdir(dir, { recursive: true })));
      const terminalArgs = [
        ...agentArgs,
        ...writableDirs.flatMap((dir) => ["--add-dir", dir]),
      ];
      const spec = commandSpec(bin, terminalArgs);
      const terminal = pty.spawn(spec.file, spec.args, {
        name: "xterm-256color",
        cols: Math.max(2, Math.min(500, Number(args.cols) || 80)),
        rows: Math.max(2, Math.min(300, Number(args.rows) || 24)),
        cwd: args.workingDir || home(),
        env: terminalEnv({
          NEXTBROWSER_HARNESS2_MODE: desktopSettings.effective.harness2Mode,
          NEXTBROWSER_CONTROL_URL: controlURL,
          NEXTBROWSER_WORKSPACE_ID: String(args.workspaceId || ""),
          NEXTBROWSER_CONTROL_TOKEN: controlToken,
          NEXTBROWSER_ALLOWED_PROFILES_JSON: JSON.stringify(mcpProfileScope(profileScope, args.multiloginSelection)),
          NEXTBROWSER_PROFILE_SCOPE_FILE: profileScopeFile,
        }),
      });
      const record = {
        process: terminal,
        agentId: resolvedAgentId,
        startedAt: Date.now(),
        closedByApp: false,
        ready: false,
        buffer: [],
        exit: null,
        controlToken,
        profileScope,
        profileScopeFile,
        webContentsId: sender?.id,
      };
      terminals.set(id, record);
      terminal.onData((data) => {
        if (record.ready) emit("terminal:data", [id, data]);
        else record.buffer.push(data);
      });
      terminal.onExit(({ exitCode, signal }) => {
        record.exit = [exitCode, signal];
        reportDescribed(() => describeTerminalExit({
          agentId: record.agentId,
          exitCode,
          signal,
          uptimeMs: Date.now() - record.startedAt,
          closedByApp: record.closedByApp || appQuitting,
        }));
        if (record.ready) {
          terminals.delete(id);
          agentControlScopes.delete(record.controlToken);
          agentControlArtifactScopes.delete(record.controlToken);
          void fs.unlink(record.profileScopeFile).catch(() => undefined);
          emit("terminal:exit", [id, exitCode, signal]);
        }
      });
      return id;
    }
    case "terminal_context_menu": {
      const text = typeof args.text === "string" ? args.text.slice(0, 1024 * 1024) : "";
      const window = sender ? BrowserWindow.fromWebContents(sender) : undefined;
      const menu = Menu.buildFromTemplate([{
        label: translate("Copy"),
        enabled: text.length > 0,
        accelerator: "CmdOrCtrl+C",
        click: () => clipboard.writeText(text),
      }]);
      menu.popup(window ? { window } : {});
      return null;
    }
    case "terminal_ready": {
      const id = String(args.id || "");
      const record = terminals.get(id);
      if (!record) return null;
      record.ready = true;
      for (const data of record.buffer) emit("terminal:data", [id, data]);
      record.buffer = [];
      if (record.exit) {
        terminals.delete(id);
        agentControlScopes.delete(record.controlToken);
        agentControlArtifactScopes.delete(record.controlToken);
        emit("terminal:exit", [id, record.exit[0], record.exit[1]]);
      }
      return null;
    }
    case "terminal_update_context": {
      const record = terminals.get(String(args.id || ""));
      if (!record) return null;
      const conversationId = String(args.conversationId || "");
      const nextScope = new Map(
        (Array.isArray(args.browserProfiles) ? args.browserProfiles : [])
          .filter((item) => item && typeof item.name === "string" && ["clawbrowser", "dasbrowser", "camoufox"].includes(item.runtime))
          .map((item) => {
            const previous = record.profileScope.get(item.name);
            return [item.name, {
              runtime: item.runtime,
              conversationId,
              ownerConversationId: typeof item.ownerConversationId === "string" ? item.ownerConversationId : "",
              wasRunning: previous?.wasRunning ?? item.running === true,
            }];
          }),
      );
      record.profileScope = nextScope;
      agentControlScopes.set(record.controlToken, nextScope);
      const previousDesktop = agentControlArtifactScopes.get(record.controlToken);
      if (args.workspaceId) agentControlArtifactScopes.set(record.controlToken, {
        workspaceId: String(args.workspaceId),
        conversationId,
        agentId: String(args.agentId || record.agentId || "codex"),
        desktopSettings: previousDesktop?.desktopSettings,
        comparison: previousDesktop?.workspaceId === args.workspaceId && previousDesktop.comparison
          ? (previousDesktop.conversationId === conversationId ? previousDesktop.comparison :
              {scope:previousDesktop.comparison.scope,run:harness2.createComparisons()}) : undefined,
        miniApps: previousDesktop?.miniApps?.workspaceId === args.workspaceId ? previousDesktop.miniApps : undefined,
      });
      else agentControlArtifactScopes.delete(record.controlToken);
      await fs.writeFile(record.profileScopeFile, JSON.stringify(mcpProfileScope(nextScope, args.multiloginSelection)), "utf8");
      if (args.workingDir) await ensureWorkspaceInstructions(args.workingDir, String(args.browserContext || ""));
      return null;
    }
    case "terminal_input": {
      const record = terminals.get(String(args.id || ""));
      if (record) record.process.write(String(args.data || "").slice(0, 1024 * 1024));
      return null;
    }
    case "terminal_interrupt": {
      const record = terminals.get(String(args.id || ""));
      if (record?.process?.pid) {
        // Deliver the interactive cancel even when the renderer's key event is
        // still in flight, then terminate any separate one-shot CLI subtree.
        record.process.write("\x1b");
        await terminateProcessTree(record.process.pid, { includeRoot: false, nextctlOnly: true });
      }
      if (record?.profileScope) {
        const nextctlBin = await resolveOrInstallNextctl().catch(() => null);
        if (nextctlBin) {
          for (const delayMs of [300, 900, 1_800]) {
            await new Promise((resolve) => setTimeout(resolve, delayMs));
            await Promise.all([...record.profileScope.entries()].map(async ([profile, access]) => {
              const owner = agentControlProfileOwners.get(profile) || access.ownerConversationId;
              if (owner && owner !== access.conversationId) return;
              if (!owner && access.wasRunning) return;
              const status = await executeNextctl(["status", "--profile", profile, "--runtime", access.runtime, "--format", "json"], { timeoutMs: 15_000 }).catch(() => null);
              if (!status || status.code !== 0 || !/"status"\s*:\s*"running"/i.test(status.stdout)) return;
              await executeNextctl(["stop", "--profile", profile, "--runtime", access.runtime, "--format", "json"]).catch(() => undefined);
              agentControlProfileOwners.delete(profile);
              emit("profile:host-stopped", [profile, access.conversationId]);
            }));
          }
        }
      }
      return null;
    }
    case "terminal_resize": {
      const record = terminals.get(String(args.id || ""));
      if (record) record.process.resize(
        Math.max(2, Math.min(500, Number(args.cols) || 80)),
        Math.max(2, Math.min(300, Number(args.rows) || 24)),
      );
      return null;
    }
    case "terminal_kill": {
      const id = String(args.id || "");
      const record = terminals.get(id);
      if (record) record.closedByApp = true;
      if (record) record.process.kill();
      if (record) agentControlScopes.delete(record.controlToken);
      if (record) agentControlArtifactScopes.delete(record.controlToken);
      if (record?.profileScopeFile) await fs.unlink(record.profileScopeFile).catch(() => undefined);
      terminals.delete(id);
      return null;
    }
    case "cdp_page_ws_url": {
      const response = await fetch(`${String(args.httpBase).replace(/\/$/, "")}/json/list`); if (!response.ok) throw new Error(`CDP target request failed (${response.status}).`);
      const targets = await response.json(); const target = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl) || targets.find((t) => t.webSocketDebuggerUrl);
      if (!target?.webSocketDebuggerUrl) throw new Error("No page targets found. Open a tab in Nextbrowser first."); return target.webSocketDebuggerUrl;
    }
    case "remote_signal_open": {
      const id = randomUUID();
      const url = String(args.url || "");
      if (!/^wss?:\/\//.test(url)) throw new Error("Remote signaling URL must be ws or wss.");
      await new Promise((resolve, reject) => {
        const socket = new WebSocket(url);
        let opened = false;
        socket.addEventListener("open", () => {
          opened = true;
          remoteSignalSockets.set(id, socket);
          emit("remote_signal_event", { id, type: "open" });
          resolve();
        }, { once: true });
        socket.addEventListener("message", (event) => emit("remote_signal_event", { id, type: "message", data: String(event.data || "") }));
        socket.addEventListener("close", (event) => {
          remoteSignalSockets.delete(id);
          emit("remote_signal_event", { id, type: "close", code: event.code, reason: event.reason });
        });
        socket.addEventListener("error", () => {
          emit("remote_signal_event", { id, type: "error", message: "Remote signaling failed." });
          if (!opened) reject(new Error("Remote signaling failed."));
        }, { once: true });
      });
      return id;
    }
    case "remote_signal_send": {
      const socket = remoteSignalSockets.get(String(args.id || ""));
      // A send that loses the race with the socket's close is not a failure
      // of its own: the viewer handles the close event.
      if (!socket || socket.readyState !== WebSocket.OPEN) throw Object.assign(new Error("Remote signaling socket is not open."), { expected: true });
      socket.send(String(args.data || ""));
      return null;
    }
    case "remote_signal_close": {
      const id = String(args.id || "");
      const socket = remoteSignalSockets.get(id);
      if (socket) socket.close();
      remoteSignalSockets.delete(id);
      return null;
    }
    default: throw new Error(`Unknown Electron IPC command: ${command}`);
  }
}

function appIconPath() {
  return path.join(__dirname, "..", "build", "icon.png");
}
function loadAppIcon() {
  const iconFile = appIconPath();
  if (!fsSync.existsSync(iconFile)) return null;
  const image = nativeImage.createFromPath(iconFile);
  return image.isEmpty() ? null : image;
}
function applyAppIcon() {
  const image = loadAppIcon();
  if (process.platform === "darwin" && app.dock) {
    if (image) app.dock.setIcon(image);
    if (isDevBuild) app.dock.setBadge("DEV");
  }
  return image;
}

function createWindow() {
  const icon = loadAppIcon();
  const size = restoredWindowSize(appSettings(), screen.getPrimaryDisplay().workAreaSize);
  const window = new BrowserWindow({
    title: isDevBuild ? "Nextbrowser DEV" : "Nextbrowser", width: size.width, height: size.height,
    minWidth: MIN_WINDOW_SIZE.width, minHeight: MIN_WINDOW_SIZE.height,
    backgroundColor: "#0e0e0e", show: false,
    // macOS Live shows the local browser window through the Processes panel.
    ...(process.platform === "darwin" ? { transparent: true, backgroundColor: "#00000000" } : {}),
    ...windowChromeOptions(process.platform, nativeTheme.shouldUseDarkColors),
    // The native menu looks like Electron chrome in the Windows product UI.
    // Keep keyboard access through Alt without reserving visual space for it.
    ...(process.platform === "win32" ? { autoHideMenuBar: true } : {}),
    ...(icon ? { icon } : {}),
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true, webviewTag: true, backgroundThrottling: false,
      additionalArguments: process.platform === "darwin" ? [] : ["--nextbrowser-custom-caption",
        ...(headlessLive ? ["--nextbrowser-headless-live"] : [])] },
  });
  chromeWindows.add(window);
  if (process.platform === "win32") fitWindowSize(window, size);
  rememberWindowSize(window, appSettings(), size);
  accountActivity.bind(window);
  miniApps().guardWindow(window);
  if (process.platform === "win32" || process.platform === "darwin") {
    const syncLiveWindow = () => liveWindows.syncBounds(window);
    window.on("move", syncLiveWindow);
    window.on("resize", syncLiveWindow);
    window.on("restore", syncLiveWindow);
    window.on("minimize", syncLiveWindow);
    window.on("hide", syncLiveWindow);
    window.on("show", syncLiveWindow);
    window.on("resized", syncLiveWindow);
  }
  let nativeWindowCloseReady = false;
  let nativeWindowClosing = false;
  watchWindowState(window);
  window.once("ready-to-show", () => {
    if (!scheduleWorker) {
      if (size.maximized) window.maximize();
      window.show();
    }
  });
  window.webContents.once("did-finish-load", () => {
    if (!scheduleWorker) window.webContents.send("schedule:foreground");
  });
  window.on("close", (event) => {
    // Quitting closes the browsers first; a second click must not skip that.
    if (browserStopPromise && !browsersStopped) {
      event.preventDefault();
      return;
    }
    const mainWindows = BrowserWindow.getAllWindows().filter(candidate => chromeWindows.has(candidate));
    // Outside macOS closing the last window quits the app, and quitting
    // releases the Live browser itself, after it has been closed.
    const quits = process.platform !== "darwin" && !appQuitting && mainWindows.length === 1;
    if (!quits && !nativeWindowCloseReady && liveWindows.hasWork(window)) {
      event.preventDefault();
      if (nativeWindowClosing) return;
      nativeWindowClosing = true;
      void liveWindows.close(window).catch(error => console.warn("[live-window]", error.message)).finally(() => {
        nativeWindowCloseReady = true;
        if (window.isDestroyed()) return;
        window.close();
      });
      return;
    }
    if (appQuitting || allowedWindowClose.has(window)) return;
    if (mainWindows.length !== 1) return;
    event.preventDefault();
    if (checkingWindowClose.has(window)) return;
    checkingWindowClose.add(window);
    void prepareScheduleQuit(window).then(() => {
      if (window.isDestroyed() || appQuitting) return;
      if (process.platform !== "darwin" || restartForSchedules) {
        app.quit();
      } else {
        scheduleQuitPrepared = false;
        scheduleQuitPreparation = undefined;
        allowedWindowClose.add(window);
        window.close();
      }
    });
  });
  window.on("unresponsive", () => {
    if (appQuitting) return;
    errorReporter.capture({
      source: "main",
      kind: "process_gone",
      name: "renderer unresponsive",
      message: "The app window stopped responding.",
      context: { process_type: "renderer", state: "unresponsive" },
    });
  });
  // Reloading a WebContents that just displayed a WebRTC video can leave its
  // macOS compositor surface blank even though React and the DOM are healthy.
  // A fresh window gives the renderer a fresh surface while preserving the
  // account and browser sessions managed outside the renderer.
  let refreshPending = false;
  window.webContents.on("before-input-event", (event, input) => {
    const zoom = interfaceZoomShortcut(input, process.platform);
    if (zoom) {
      event.preventDefault();
      window.webContents.send("interface-zoom-shortcut", zoom);
      return;
    }
    if (input.type !== "keyDown" || String(input.key).toLowerCase() !== "r"
      || !(input.meta || input.control) || input.alt || input.shift) return;
    event.preventDefault();
    if (refreshPending) return;
    refreshPending = true;
    saveWindowSize(window, appSettings());
    const replacement = createWindow();
    replacement.once("ready-to-show", () => {
      if (!window.isDestroyed()) window.close();
    });
  });
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === "about:blank" && frameName === "nextbrowser-live-viewer") {
      return { action: "allow", overrideBrowserWindowOptions: { autoHideMenuBar: true, minWidth: 420, minHeight: 280 } };
    }
    if (/^https?:/.test(url)) shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("did-create-window", (viewer, { frameName }) => {
    if (frameName !== "nextbrowser-live-viewer") return;
    viewer.webContents.on("will-navigate", (event) => event.preventDefault());
    viewer.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    viewer.webContents.on("did-attach-webview", (_event, guest) => guest.setWindowOpenHandler(() => ({ action: "deny" })));
  });
  window.webContents.on("did-attach-webview", (_event, webContents) => {
    webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  });
  const windowWebContentsId = window.webContents.id;
  const contents = window.webContents;
  if (headlessLive) contents.once('destroyed', () => headlessLive.reset(contents));
  window.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      headlessLive?.reset(contents);
      accountActivity.owner(window, null);
      killTerminalsForWebContents(windowWebContentsId);
      if (liveWindows.hasWork(window)) void liveWindows.reset(window).catch(() => undefined);
    }
  });
  window.webContents.on("render-process-gone", () => {
    headlessLive?.reset(contents);
    accountActivity.owner(window, null);
    killTerminalsForWebContents(windowWebContentsId);
    if (liveWindows.hasWork(window)) void liveWindows.reset(window).catch(() => undefined);
  });
  window.on("closed", () => killTerminalsForWebContents(windowWebContentsId));
  const query = scheduleWorker ? { backgroundSchedule: "1" } :
    process.argv.includes("--setup-account") ? { setupAccount: "1" } : {};
  if (process.env.VITE_DEV_SERVER_URL) {
    const url = new URL(process.env.VITE_DEV_SERVER_URL);
    for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
    void window.loadURL(url.href);
  } else {
    void window.loadFile(path.join(__dirname, "..", "dist", "index.html"), { query });
  }
  return window;
}

function prepareScheduleQuit(window) {
  if (!scheduleQuitPreparation) {
    scheduleQuitPreparation = (async () => {
      saveWindowSize(window, appSettings());
      await flushScheduleWindow(ipcMain, window);
      await appSettings().flush();
      await accountActivity.flush();
      restartForSchedules = await hasEnabledSchedules(dataDir());
    })().catch(error => {
      logCrash("schedule-handoff", { message: error.message });
    }).finally(() => {
      scheduleQuitPrepared = true;
    });
  }
  return scheduleQuitPreparation;
}

// Crash breadcrumbs. The app has been seen dying without a trace in stdout, so
// every abnormal process exit is appended to a file the next session can read.
function logCrash(kind, detail) {
  try {
    const line = `${new Date().toISOString()} ${kind} ${JSON.stringify(detail)}\n`;
    require("node:fs").appendFileSync(path.join(dataDir(), "crash.log"), line);
  } catch {}
}
function reportMainError(kind, error) {
  // With stdout closed every console write fails with EPIPE; reporting that
  // would only report itself.
  if (error?.code === "EPIPE") return;
  const isError = error instanceof Error;
  errorReporter.capture({
    source: "main",
    kind,
    name: isError ? error.name : "NonErrorRejection",
    message: isError ? error.message : typeof error === "string" ? error : `Rejected with ${Object.prototype.toString.call(error)}`,
    stack: isError ? error.stack : undefined,
    context: typeof error?.code === "string" ? { code: error.code } : undefined,
  });
}
function reportProcessGone(processType, details, contentsType) {
  if (appQuitting) return;
  errorReporter.capture({
    source: "main",
    kind: "process_gone",
    name: `${processType} ${details.reason}`,
    message: `A ${processType} process ended: ${details.reason} (exit code ${details.exitCode})`,
    context: {
      process_type: processType,
      reason: details.reason,
      exit_code: details.exitCode,
      ...(contentsType ? { contents_type: contentsType } : {}),
      ...(details.serviceName ? { service_name: details.serviceName } : {}),
      ...(details.name ? { process_name: details.name } : {}),
    },
  });
}
process.on("uncaughtException", (error) => {
  logCrash("main-uncaught", { message: error?.message, stack: String(error?.stack || "").split("\n").slice(0, 12) });
  reportMainError("exception", error);
  // Rethrowing would abort with the default handler; the app stays up and the
  // breadcrumb tells us what would have taken it down.
});
process.on("unhandledRejection", (reason) => {
  logCrash("main-unhandled-rejection", { message: reason instanceof Error ? reason.message : String(reason) });
  reportMainError("unhandled_rejection", reason);
});
app.on("render-process-gone", (_event, webContents, details) => {
  if (details.reason === "clean-exit") return;
  logCrash("renderer-gone", details);
  let contentsType;
  try { contentsType = webContents?.getType?.(); } catch { /* already destroyed */ }
  reportProcessGone("renderer", details, contentsType);
});
app.on("child-process-gone", (_event, details) => {
  if (details.reason === "clean-exit" || details.type === "Utility") return;
  logCrash("child-gone", details);
  reportProcessGone(String(details.type || "child").toLowerCase(), details);
});

const macBundle = process.platform === "darwin" && app.isPackaged && macSetup.bundleFor(process.execPath);
let resumeMacSetup = false;
if (macBundle) {
  try {
    const saved = JSON.parse(fsSync.readFileSync(path.join(dataDir(), macSetup.preferencesFile), "utf8"));
    resumeMacSetup = saved.pending === true && saved.target === macBundle;
  } catch { /* A fresh install has no setup state. */ }
}
const gotLock = app.requestSingleInstanceLock();
if (macBundle && (path.basename(macBundle) === macSetup.installerName || resumeMacSetup)) {
  app.whenReady().then(async () => {
    if (!gotLock) {
      await dialog.showMessageBox({ type: "info", message: "Close Nextbrowser and retry." });
      app.quit();
      return;
    }
    await macSetup.openMacSetup({ app, BrowserWindow, ipcMain, dialog, shell, userData: dataDir(), bundle: macBundle,
      api: (route, options) => apiFetchJSON(undefined, route, { ...options, redirect: "error", signal: AbortSignal.timeout(20000) }),
      saveKey: async key => {
        if (process.arch === "x64") {
          // Intel preview has no nextctl executable. Use the same private runtime config as Desktop.
          const file = path.join(nextbrowserRuntimeRoot(), "config", "config.json");
          await macSetup.writePrivateJSON(file, { ...await macSetup.readJSON(file), api_key: key });
        } else {
          const result = await executeNextctl(["config", "set", "--api-key", key]);
          if (result.code !== 0) throw Error("Account sign-in failed");
        }
      },
      installBrowser: installSetupBrowserOnMac,
      // DEV builds install beside production instead of replacing it.
      installName: isDevPackage ? "NextBrowser DEV.app" : macSetup.appName,
      testBrowser: async id => windowsSetup.testBrowser(id, await setupBrowserExecutable(id)),
      setConsent: enabled => errorReporter.setUserEnabled(enabled),
      componentSizes: setupComponentSizes,
      // Back stops the browser download in flight; the app copy and sign-in steps finish first.
      cancelInstall: step => { if (macSetupBrowser(step)) browserRuntimeInstaller?.cancel(step); },
      // The install page's live status: the browser installer's item for that runtime.
      progress: step => {
        const item = macSetupBrowser(step) && browserRuntimeInstaller?.snapshot().items.find(entry => entry.runtime === step);
        return item?.status === "installing" ? { phase: item.phase, receivedBytes: item.receivedBytes, totalBytes: item.totalBytes } : undefined;
      },
    });
  }).catch(() => { dialog.showErrorBox("Nextbrowser Setup", "Application installation failed."); app.exit(1); });
} else if (windowsSetupFolder) {
  if (!gotLock) app.exit(2);
  else app.whenReady().then(() => windowsSetup.runSetup({
    folder: windowsSetupFolder, userData: dataDir(),
    setConsent: enabled => errorReporter.setUserEnabled(enabled),
    connectAccount: async key => {
      const result = await executeNextctl(["config", "set", "--api-key", key]);
      if (result.code !== 0) throw Error("Account sign-in failed");
    },
    resolve: setupBrowserExecutable,
    install: installSetupBrowser,
    progress: id => runtimeInstaller().snapshot().items.find(item => item.runtime === id)?.percent,
  })).then(ok => app.exit(ok ? 0 : 1)).catch(error => {
    fsSync.writeFileSync(path.join(windowsSetupFolder, "status.json"), JSON.stringify({ stage: "failed", message: error.message }));
    app.exit(1);
  });
} else if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, argv) => {
    if (windowsSetup.sessionDirectory(argv)) return;
    openScheduledWorkerWindow();
    for (const arg of argv) handleDeepLink(arg);
  });
  const pendingReset = fsSync.existsSync(path.join(dataDir(), RESET_MARKER));
  finishPendingWorkspaceReset({
    userData: dataDir(),
    sessionData: app.getPath("sessionData"),
    runtime: nextbrowserRuntimeRoot(),
    nextctl: managedNextctlRoot(),
    workspace: localAgentWorkspace(),
    protectedRoots: [home(), app.getPath("appData"), app.getAppPath()],
  }).then(() => {
    if (pendingReset) {
      errorReporter = createClientErrorReporter(errorReporterOptions);
      clientEnvironment = createClientEnvironment(clientEnvironmentOptions);
    }
    return app.whenReady();
  }).then(() => {
    // Start the GitHub request before migrations and renderer loading. The
    // header joins this same request when it mounts.
    if (!scheduleWorker) void requestGitHubStars();
    return migrateLegacyData();
  }).then(() => {
    return migrateLegacyRuntimeConfig();
  }).then(async () => {
    if (scheduleWorker && !await hasEnabledSchedules(dataDir())) {
      app.quit();
      return;
    }
    applyAppIcon();
    if (scheduleWorker) app.dock?.hide();
    // The account-pairing flow is completed by polling, so a development build
    // never needs to own `nextbrowser://`. On macOS LaunchServices associates a
    // dev registration with Electron.app itself and silently drops the script
    // argument; a browser callback then opens Electron's generic welcome window
    // instead of the running Nextbrowser app. Clean up only that stale dev
    // handler. Packaged builds keep the normal protocol registration.
    if (devStorage) {
      // Development builds must not change the production protocol handler.
    } else if (!app.isPackaged) {
      if (app.getApplicationNameForProtocol(`${DEEP_LINK_PROTOCOL}://`) === "Electron") {
        app.removeAsDefaultProtocolClient(DEEP_LINK_PROTOCOL);
      }
    } else if (!scheduleWorker) {
      app.setAsDefaultProtocolClient(DEEP_LINK_PROTOCOL);
    }
    ipcMain.handle("nextbrowser:invoke", async (event, command, args) => {
      if (miniApps().isGuest(event.sender) || workspaceApps.isGuest(event.sender)) throw Error("Desktop commands are unavailable.");
      // Both connect without another click, so only the desktop window may start them.
      if (command === "multilogin_login_password" || command === "multilogin_login_open") {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(win) || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame) {
          throw userError("Open Multilogin in the desktop window.");
        }
      }
      if (command === "pick_screen_color") {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(win) || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame || !win.isFocused()) {
          throw Error("Screen picker requires the active desktop window.");
        }
        return require("./screen-color.cjs").pickScreenColor();
      }
      if (command === "workspace_apps_list") {
        const win = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(win) || event.sender !== win.webContents || event.senderFrame !== event.sender.mainFrame) {
          throw Error("Workspace apps require the desktop window.");
        }
        return workspaceApps.list(args?.owner);
      }
      if (command === "start_page_pins" && event.senderFrame !== event.sender.mainFrame) throw Error("Shortcuts require the main desktop window.");
      if (command === 'local_home_pins' || command === 'local_home_sessions') {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (workspaceResetInProgress || !chromeWindows.has(window) || window.webContents !== event.sender ||
            event.senderFrame !== event.sender.mainFrame) throw Error('Local Home requires the desktop window.');
        return command === 'local_home_pins'
          ? localHome.pins(event.sender, args?.pins, args?.expectedRevision)
          : localHome.sessions(args?.content);
      }
      if (command === 'headless_live') {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!headlessLive || workspaceResetInProgress || !chromeWindows.has(window) || window.webContents !== event.sender ||
            event.senderFrame !== event.sender.mainFrame) throw Error('Unavailable Live viewer');
        // Never include raw URLs, browser input or subprocess errors in IPC diagnostics.
        return headlessLive.invoke(event.sender, args ?? {}).catch(() => { throw Error('Could not operate the local Live viewer'); });
      }
      if (command === "app_input_languages" || command === "app_set_interface_language") {
        const owner = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(owner) || event.sender !== owner.webContents || event.senderFrame !== event.sender.mainFrame) {
          throw Error("Interface language settings require the desktop window.");
        }
      }
      if ((typeof command === "string" && command.startsWith("account_github_")) || command === "account_manage_identity") {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(window) || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) {
          throw userError("Open account settings in the desktop window.");
        }
      }
      if (command === "device_sessions_list" && event.senderFrame !== event.sender.mainFrame) throw Error("Open device sessions in the desktop window.");
      if (typeof command === 'string' && command.startsWith('personal_profiles_')) {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(window) || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) throw Error('Personal profiles require the desktop window.');
        const scope = miniApps().agentScope(event.sender, args?.workspaceId);
        const current = () => !!scope && !window.isDestroyed() && miniApps().agentScope(event.sender, args.workspaceId) === scope && scope.owner === args.owner;
        return require('./personal-profiles.cjs').personalCommand({ base: path.join(dataDir(),'personal-browser-profiles'), scope, current, dialog, shell, command, args });
      }
      if (typeof command === 'string' && command.startsWith('stock_mcp_')) {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(window) || event.sender !== window.webContents || event.senderFrame !== event.sender.mainFrame) throw Error('Permissions require the main desktop window.');
        const scope = miniApps().agentScope(event.sender, args?.workspaceId);
        if (args?.owner !== undefined && args.owner !== scope?.owner) throw Error('The active account or workspace changed.');
        if (command === 'stock_mcp_pending') return agentPermissions().get(scope);
        if (command === 'stock_mcp_answer') return agentPermissions().answer(scope, args);
        const result = await stockTools().settings(scope, command, args);
        if (command !== 'stock_mcp_get' && currentAgentScope(scope)) {
          window.webContents.send('stock-mcp:settings-changed', { owner: scope.owner, workspaceId: scope.workspaceId });
        }
        return result;
      }
      if ((command === 'agent_run' || command === 'terminal_start') && event.senderFrame !== event.sender.mainFrame) throw Error('Agent sessions require the desktop window.');
      if (typeof command === "string" && command.startsWith("mini_apps_")) {
        const window = BrowserWindow.fromWebContents(event.sender);
        if (!chromeWindows.has(window) || event.senderFrame !== event.sender.mainFrame || window.webContents !== event.sender) throw Error("Mini apps require the desktop window.");
        const result = await miniApps().command(command, args ?? {}, window);
        if (command === 'mini_apps_context') headlessLive?.revalidate(event.sender);
        if (command === 'mini_apps_context' && args?.owner && !window.isDestroyed()) {
          window.webContents.send('stock-mcp:settings-changed', { owner: args.owner, workspaceId: args.workspaceId });
        }
        return result;
      }
      if (command === "product_journey") {
        if (event.senderFrame !== event.sender.mainFrame || event.sender.getType() !== "window") return;
        return invokeCommand(command, { event: args?.event }, event.sender);
      }
      if (command === 'support_diagnostics_copy' && (event.senderFrame !== event.sender.mainFrame || event.sender.getType() !== 'window')) throw userError('Support diagnostics are only available in the application window.');
      if (String(command).startsWith('user_mcp_') && (event.senderFrame !== event.sender.mainFrame || event.sender.getType() !== 'window')) throw userError('MCP setup is only available in the application window.');
      if ((command === "live_window" || command === "live_window_available" || command === "live_window_permission") &&
          event.senderFrame !== event.sender.mainFrame) return null;
      const action = /^[a-z0-9_]{1,64}$/.test(String(command)) ? command : "unknown";
      // nbc calls get their own, more specific breadcrumb from run().
      if (action !== "nextctl_run") errorReporter.breadcrumb("ipc", action);
      const pending = reportingContext.run({ action }, async () => {
        try {
          return await invokeCommand(command, args, event.sender);
        } catch (error) {
          // The renderer still gets the error; most of them it only displays.
          reportInvokeFailure(action, error);
          throw error;
        }
      });
      if (command === "workspace_emergency_reset") return pending;
      pendingDesktopCommands.add(pending);
      return pending.finally(() => pendingDesktopCommands.delete(pending));
    });
    // Fire-and-forget reports from the app window; webviews have no say.
    const fromAppWindow = (event) => {
      try { return event.sender.getType() === "window" && !workspaceApps.isGuest(event.sender); } catch { return false; }
    };
    ipcMain.on("nextbrowser:client-error", (event, payload) => {
      if (fromAppWindow(event)) errorReporter.captureFromRenderer(payload);
    });
    accountActivity.bindPower(require("electron").powerMonitor);
    ipcMain.on("account-activity:owner", (event, owner) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      if (!chromeWindows.has(win) || event.senderFrame !== event.sender.mainFrame) return;
      if (owner === null || (typeof owner === "string" && owner.length > 0 && owner.length <= 256)) {
        accountActivity.owner(win, owner);
        if (owner && !scheduleWorker) void deviceSessions.heartbeat();
      }
    });
    ipcMain.on("nextbrowser:client-breadcrumb", (event, payload) => {
      if (fromAppWindow(event)) errorReporter.breadcrumbFromRenderer(payload);
    });
    // Synchronous on purpose: the window needs its settings before the first
    // render (theme, zoom, active workspace), and the file is small.
    ipcMain.on("nextbrowser:settings-read", (event) => {
      try {
        event.returnValue = fromAppWindow(event) ? appSettings().snapshot() : null;
      } catch {
        event.returnValue = null;
      }
    });
    // Fire-and-forget like error reports: messages from one window arrive in
    // order, and dragging the sidebar must not flood the IPC breadcrumbs.
    ipcMain.on("nextbrowser:settings-update", (event, patch) => {
      if (!fromAppWindow(event) || workspaceResetInProgress) return;
      appSettings().update(patch).catch((error) => console.warn("[app_settings] could not save settings", error));
    });
    createWindow();
    if (pendingWorkspaceAppLink) {
      const link = pendingWorkspaceAppLink;
      pendingWorkspaceAppLink = undefined;
      handleDeepLink(link);
    }
    for (const arg of process.argv) handleDeepLink(arg);
    if (!scheduleWorker) {
      const timer = setInterval(() => {
        if (BrowserWindow.getAllWindows().some(win => chromeWindows.has(win))) void deviceSessions.heartbeat();
      }, 5 * 60_000);
      timer.unref();
      app.once("before-quit", () => clearInterval(timer));
      startAutoUpdater();
      startBrowserRuntimeUpdateChecks();
    }
    const stopOnlineReporting = desktopActivityReporter.start(() => !scheduleWorker && !appQuitting);
    app.once("will-quit", stopOnlineReporting);
    clientEnvironment.start();
    void refreshSystemProxyEnv();
    setInterval(() => { void refreshSystemProxyEnv(); }, 60_000).unref?.();
    app.on("activate", () => {
      if (scheduleWorker) openScheduledWorkerWindow();
      else if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch(error => {
    logCrash("startup", { message: error.message });
    if (fsSync.existsSync(path.join(dataDir(), RESET_MARKER))) {
      dialog.showErrorBox("Nextbrowser data reset incomplete", "Close any running Nextbrowser browser profiles and reopen Nextbrowser to finish the reset.");
      scheduleQuitPrepared = true;
    }
    app.quit();
  });
}
app.on("open-url", (event, url) => {
  event.preventDefault();
  handleDeepLink(url);
});
function stopLocalWork() {
  for (const child of children.values()) child.kill();
  for (const run of builtinAgentRuns.values()) run.abort();
  for (const terminal of terminals.values()) terminal.process.kill();
  terminals.clear();
  agentControlScopes.clear();
  agentControlArtifactScopes.clear();
  agentControlProfileOwners.clear();
  cancelAllCommands();
  cancelAllAutomationRecipes();
  cancelAllAutomationElementPicks();
  cancelAllAutomationPageRecordings();
}
// nextctl starts browsers detached, so they outlive this process unless they
// are stopped here. Agents and launches stop first: they could open another.
function stopBrowsersForQuit() {
  browserStopPromise ??= (async () => {
    stopLocalWork();
    const nextctl = verifiedNextctlBin || await resolveNextctl().catch(() => null);
    await stopLocalBrowsers({
      runtimeRoot: nextbrowserRuntimeRoot(),
      nextctl: async (args, timeoutMs) => {
        if (!nextctl) throw new Error("nextctl not found");
        return run(nextctl, ["--verify-on-start-only", ...args], {}, { timeoutMs });
      },
    });
    browsersStopped = true;
  })();
  return browserStopPromise;
}
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("before-quit", (event) => {
  if (gotLock && !scheduleWorker && !quittingForUpdate && !scheduleQuitPrepared) {
    event.preventDefault();
    if (!scheduleQuitPreparation) {
      const window = BrowserWindow.getAllWindows().find(candidate => chromeWindows.has(candidate));
      void prepareScheduleQuit(window).then(() => app.quit());
    } else {
      void scheduleQuitPreparation.then(() => { if (!appQuitting) app.quit(); });
    }
    return;
  }
  // Browsers close before the app window: detaching a Live browser or hiding
  // the app first would leave the browser alone on the screen meanwhile.
  if (gotLock && !browsersStopped) {
    event.preventDefault();
    appQuitting = true;
    void stopBrowsersForQuit().finally(() => { browsersStopped = true; app.quit(); });
    return;
  }
  if (drainingLiveWindows) {
    event.preventDefault();
    return;
  }
  const liveHosts = BrowserWindow.getAllWindows().filter(window => liveWindows.hasWork(window));
  if (liveHosts.length) {
    event.preventDefault();
    drainingLiveWindows = true;
    void Promise.allSettled(liveHosts.map(window => liveWindows.close(window))).then(() => {
      drainingLiveWindows = false;
      app.quit();
    });
    return;
  }
  appQuitting = true;
  // One bounded attempt (at most 2 s) to send queued error reports; whatever
  // is left stays in userData for the next launch.
  if (!quitFlushStarted && !quittingForUpdate && errorReporter.pendingCount() > 0) {
    quitFlushStarted = true;
    event.preventDefault();
    void errorReporter.flushBeforeQuit(2_000).finally(() => app.quit());
  } else {
    errorReporter.persistSync();
  }
  if (browserRuntimeUpdateTimer) clearInterval(browserRuntimeUpdateTimer);
  if (appUpdateTimer) clearInterval(appUpdateTimer);
  clientEnvironment.stop();
  for (const socket of remoteSignalSockets.values()) socket.close();
  remoteSignalSockets.clear();
  stopLocalWork();
  agentControlServer?.close();
  void startPageServer?.close();
  startPageTransports.close();
  for (const pending of startPageRequests.values()) { clearTimeout(pending.timer); pending.reject(new Error('Nextbrowser is closing.')); }
  startPageRequests.clear();
  agentControlServer = null;
});
app.on("will-quit", () => {
  // A scheduler handoff or reset relaunches this executable immediately.
  // Leave a downloaded update pending instead of replacing files under it.
  if (gotLock && !scheduleWorker && process.platform === "win32" && !quittingForUpdate &&
      (restartForSchedules || workspaceResetInProgress || browserRuntimeInstaller?.isActive())) {
    autoUpdater.autoInstallOnAppQuit = false;
  }
  if (!gotLock || scheduleWorker || !restartForSchedules || quittingForUpdate) return;
  const args = process.argv.slice(1).filter(arg => arg !== SCHEDULE_WORKER_ARG && !arg.startsWith(`${DEEP_LINK_PROTOCOL}:`));
  app.relaunch({ args: [...args, SCHEDULE_WORKER_ARG] });
});
