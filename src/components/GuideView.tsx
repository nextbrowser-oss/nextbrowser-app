import { translate } from "../shared/lib/i18n";
import { useEffect, useState } from "react";
import { agentById } from "../agents";
import { brandName } from "../constants";
import { trackEvent } from "../lib/analytics";
import {
  GUIDE_FEATURE_GROUPS,
  type GuideAction,
  type GuideFeature,
} from "../lib/guideFeatures";
import {
  filterGuideGroups,
  guideFeaturesInUse,
  pickGuideSuggestions,
  readGuideExplored,
  rememberGuideExplored,
} from "../lib/guideSuggestions";
import { guideBrowserSession, guideFirstTaskSent, guideSessionEverStarted, guideSessionSetupEvent, guideWorkspaceProfileNames, rememberGuideSessionStarted } from "../lib/guideQuickStart";
import { sequentialProgress } from "../lib/sequentialProgress";
import { useStore } from "../store";
import { clawbrowserTargetKey } from "../lib/liveProfileSwitch";
import { BrandLogo } from "./BrandLogo";
import {
  GuideActionModal,
  type GuideActionConfirmation,
} from "./GuideActionModal";
import { GuideUsageSection } from "./GuideUsageDemos";

// Examples section is hidden for now; set to true to show it again.
const SHOW_GUIDE_EXAMPLES = false;
import { ArticleList, ArticleReader, LearningView, articleById, useLearning } from "../features/learning";
import { Icon } from "./Icon";

export function GuideFeatureCard({
  feature,
  tint,
  actionLabel,
  isNew = false,
  onActivate,
}: {
  feature: GuideFeature;
  /** The group's color; the feature's own when shown outside a group. */
  tint?: string;
  actionLabel?: string;
  isNew?: boolean;
  onActivate: () => void;
}) {
  const label = actionLabel ?? feature.actionLabel;
  const color = tint ?? feature.tint;

  return (
    <button
      type="button"
      className="feature-card claw-card"
      data-guide-feature={feature.id}
      aria-label={`${label}: ${feature.title}`}
      onClick={onActivate}
    >
      <span className="feature-icon" style={{ background: `color-mix(in srgb, ${color} 15%, transparent)`, color }}>
        <Icon name={feature.icon} size={19} strokeWidth={2} />
      </span>
      <span className="feature-card-copy">
        <span className="feature-title-line">
          <strong className="feature-title">{feature.title}</strong>
          {isNew && <span className="feature-new-badge">{translate("New to you")}</span>}
        </span>
        <span className="muted small feature-caption">{feature.caption}</span>
      </span>
      <Icon name="chevron.right" size={15} className="feature-card-chevron" />
    </button>
  );
}

export function GuideView({ onOpenAgentSettings }: { onOpenAgentSettings: () => void }) {
  const showTour = useStore((s) => s.showOnboardingAgain);
  const setTab = useStore((s) => s.setTab);
  const openLiveSession = useStore((s) => s.openLiveSession);
  const setTerminalChat = useStore((s) => s.setTerminalChat);
  const setDashboardKeyPromptOpen = useStore((s) => s.setDashboardKeyPromptOpen);
  const setSidebarCollapsed = useStore((s) => s.setSidebarCollapsed);
  const authed = useStore((s) => s.authed);
  const agentId = useStore((s) => s.agentId);
  const agentReady = useStore((s) => s.agentReady());
  const profiles = useStore((s) => s.profiles);
  const workspaces = useStore((s) => s.workspaces);
  const activeWorkspaceId = useStore((s) => s.activeWorkspaceId);
  const selectedProfile = useStore((s) => s.selectedProfile);
  const statuses = useStore((s) => s.statuses);
  const profileSessions = useStore((s) => s.profileSessions);
  const defaultSession = useStore((s) => s.defaultSession);
  const workspaceProfileNames = guideWorkspaceProfileNames(activeWorkspaceId, workspaces, profiles);
  const profileCount = workspaceProfileNames.length;
  const hasDefaultProfile = !!workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.profileNames.includes("__default") && !!defaultSession && defaultSession.status !== "unknown";
  const session = guideBrowserSession(
    workspaceProfileNames,
    selectedProfile,
    statuses,
    profileSessions,
    hasDefaultProfile ? defaultSession?.status : undefined,
    hasDefaultProfile,
  );
  const sessionRunning = session.state === "running";
  const accountOwnerId = useStore((s) => s.accountOwnerId);
  const scheduledRunCount = useStore((s) => s.scheduledRuns.length);
  const personalProxyCount = useStore((s) => s.personalProxies.length);
  const projectCount = useStore((s) => s.conversations.filter((conversation) => conversation.workspaceId === s.activeWorkspaceId).length);
  const [explored, setExplored] = useState(() => readGuideExplored(localStorage, accountOwnerId));
  useEffect(() => setExplored(readGuideExplored(localStorage, accountOwnerId)), [accountOwnerId]);
  const mode = useLearning((s) => s.mode);
  const setMode = useLearning((s) => s.setMode);
  const articleId = useLearning((s) => s.articleId);
  const openArticle = useLearning((s) => s.openArticle);
  const selectLevel = useLearning((s) => s.selectLevel);
  const article = articleById(articleId);
  const readArticle = (id: string) => {
    openArticle(id);
    setMode("docs");
  };
  const practiseLevel = (levelId: string) => {
    openArticle(undefined);
    selectLevel(levelId);
    setMode("learn");
  };
  const [query, setQuery] = useState("");
  const [groupFilter, setGroupFilter] = useState("all");
  useEffect(() => {
    if (sessionRunning) rememberGuideSessionStarted(accountOwnerId);
  }, [sessionRunning, accountOwnerId]);
  const sessionEverStarted = sessionRunning || guideSessionEverStarted(accountOwnerId);
  const sessionStarting = session.state === "starting";
  const sessionProfileLabel = session.profile === "__default" ? "default profile" : session.profile ?? undefined;
  const firstTaskSent = useStore((s) => guideFirstTaskSent(s.conversations, s.agentId, s.activeWorkspaceId));
  const inUse = guideFeaturesInUse({
    scheduledRuns: scheduledRunCount,
    personalProxies: personalProxyCount,
    workspaces: workspaces.length,
    projects: projectCount,
    profiles: profileCount,
    agentReady,
    sessionStarted: sessionEverStarted,
    firstTaskSent,
  });
  const suggestions = pickGuideSuggestions(explored, inUse);
  const isNewFeature = (feature: GuideFeature) => !explored.has(feature.id) && !inUse.has(feature.id);
  const allFeatures = GUIDE_FEATURE_GROUPS.flatMap((group) => group.features);
  const exploredCount = allFeatures.filter((feature) => !isNewFeature(feature)).length;
  const visibleGroups = filterGuideGroups(GUIDE_FEATURE_GROUPS, groupFilter, query);
  const [pendingAction, setPendingAction] = useState<{
    action: GuideAction;
    source: string;
    confirmation: GuideActionConfirmation;
  }>();
  const agentName = agentById(agentId).name;
  const readiness = [
    authed,
    agentReady,
    sessionEverStarted,
    firstTaskSent,
  ];
  const progress = sequentialProgress(readiness);

  const dispatchGuideEvent = (name: string) => {
    window.requestAnimationFrame(() => window.dispatchEvent(new CustomEvent(name)));
  };

  const runAction = (action: GuideAction, source: string) => {
    trackEvent("guide_action_opened", { action, source });
    if (action === "account") {
      if (authed) setTab("usage");
      else setDashboardKeyPromptOpen(true);
      return;
    }
    if (action === "agent") {
      onOpenAgentSettings();
      return;
    }
    if (action === "profiles") {
      if (!authed) {
        setDashboardKeyPromptOpen(true);
        return;
      }
      setSidebarCollapsed(false);
      dispatchGuideEvent(
        profileCount === 0
          ? "nextbrowser:open-profile-creator"
          : "nextbrowser:focus-profiles",
      );
      return;
    }
    if (action === "start_session") {
      if (sessionRunning) {
        openLiveSession(clawbrowserTargetKey(session.profile === "__default" ? undefined : session.profile ?? undefined));
        return;
      }
      setSidebarCollapsed(false);
      dispatchGuideEvent(guideSessionSetupEvent(session.profile));
      return;
    }
    if (action === "identity") {
      setSidebarCollapsed(false);
      dispatchGuideEvent(
        profileCount === 0
          ? "nextbrowser:open-profile-creator"
          : "nextbrowser:open-profile-actions",
      );
      return;
    }
    if (action === "personal_proxies") {
      if (!authed) {
        setDashboardKeyPromptOpen(true);
        return;
      }
      dispatchGuideEvent("nextbrowser:open-personal-proxies");
      return;
    }
    if (action === "projects") {
      dispatchGuideEvent("nextbrowser:open-projects");
      return;
    }
    if (action === "workspaces") {
      dispatchGuideEvent("nextbrowser:create-workspace");
      return;
    }
    if (action === "chat") setTerminalChat(false);
    setTab(action);
  };

  const quickSteps: Array<{
    label: string;
    detail: string;
    action: GuideAction;
    actionLabel: string;
    confirmTitle?: string;
    icon: string;
    tint: string;
  }> = [
    {
      label: authed ? translate("Account connected") : translate("Connect account"),
      detail: authed ? translate("Ready") : translate("Profiles, traffic, and skills"),
      action: "account",
      actionLabel: authed ? translate("View usage") : translate("Connect account"),
      icon: "key.fill",
      tint: "var(--info)",
    },
    {
      label: agentReady ? translate("%1 connected", agentName) : translate("Connect agent"),
      detail: progress.states[1] === "locked"
        ? translate("Complete step %1 first", progress.currentIndex + 1)
        : agentReady ? translate("Ready") : translate("Built-in agent or your own CLI"),
      action: "agent",
      actionLabel: translate("Open agent settings"),
      icon: "cpu.fill",
      tint: "var(--purple)",
    },
    {
      label: sessionRunning
        ? translate("Session running")
        : sessionStarting
          ? translate("Starting session…")
        : sessionEverStarted
          ? translate("First session completed")
        : session.profile
          ? translate("Start session")
          : translate("Create profile"),
      detail: progress.states[2] === "locked"
        ? translate("Complete step %1 first", progress.currentIndex + 1)
        : sessionEverStarted && !sessionRunning && !sessionStarting
          ? translate("Ready")
        : sessionProfileLabel
          ? sessionRunning
            ? translate("%1 is running", sessionProfileLabel)
            : sessionStarting
              ? translate("%1 is starting", sessionProfileLabel)
              : translate("Start %1", sessionProfileLabel)
          : translate("Create a browser profile"),
      action: "start_session",
      actionLabel: sessionRunning ? translate("Open Processes") : session.profile ? translate("Start profile") : translate("Create profile"),
      confirmTitle: sessionRunning
        ? translate("Open Processes?")
        : sessionProfileLabel
          ? translate("Start %1?", sessionProfileLabel)
          : translate("Create a profile?"),
      icon: "play.circle",
      tint: "var(--success)",
    },
    {
      label: firstTaskSent ? translate("Continue in Chat") : translate("Start a chat"),
      detail: progress.states[3] === "locked"
        ? translate("Complete step %1 first", progress.currentIndex + 1)
        : firstTaskSent ? translate("Ready") : translate("Chat with %1", agentName),
      action: "chat",
      actionLabel: translate("Open Chat"),
      icon: "bubble.left.and.bubble.right.fill",
      tint: "var(--pink)",
    },
  ];

  // Only starting a profile changes anything. Every other Guide action just
  // opens a view or a dialog of its own, so it goes there without a question.
  const requestAction = (
    action: GuideAction,
    source: string,
    confirmation: GuideActionConfirmation,
  ) => {
    if (action === "start_session" && !sessionRunning && session.profile) {
      setPendingAction({ action, source, confirmation });
      return;
    }
    runAction(action, source);
  };

  const confirmAction = () => {
    if (!pendingAction) return;
    const { action, source } = pendingAction;
    setPendingAction(undefined);
    runAction(action, source);
  };

  const featureActionLabel = (feature: GuideFeature) => {
    if (feature.action === "account") return authed ? translate("View usage") : translate("Connect account");
    if (feature.id === "profiles") {
      if (!authed) return translate("Connect account");
      return profileCount === 0 ? translate("Create profile") : translate("Show profiles");
    }
    if (feature.id === "identity" && profileCount === 0) return translate("Create profile");
    if (feature.action === "personal_proxies" && !authed) return translate("Connect account");
    return feature.actionLabel;
  };

  const activateFeature = (feature: GuideFeature) => {
    setExplored(rememberGuideExplored(localStorage, accountOwnerId, feature.id));
    const actionLabel = featureActionLabel(feature);
    requestAction(feature.action, `feature_${feature.id}`, {
      title: `${actionLabel}?`,
      confirmLabel: actionLabel,
      icon: feature.icon,
      tint: feature.tint,
    });
  };

  return (
    <div className="page guide-page">
      <div className="guide-header">
        <BrandLogo size={52} />
        <div>
          <h2>{brandName}</h2>
          <p className="muted">{translate("Connect what you need, then start a task.")}</p>
        </div>
        <span className="spacer" />
        <button
          className="btn-bordered"
          onClick={showTour}
        >
          <Icon name="play.circle" size={14} />{translate("Replay tour")}</button>
      </div>

      <div className="guide-mode-switch" role="tablist" aria-label={translate("Guide mode")}>
        {([
          ["learn", "star.fill", translate("Learning")],
          ["docs", "book.fill", translate("Documentation")],
        ] as const).map(([id, icon, label]) => (
          <button key={id} type="button" role="tab" id={`guide-mode-${id}`} aria-selected={mode === id}
            aria-controls="guide-mode-panel" className={mode === id ? "is-active" : undefined}
            onClick={() => { setMode(id); if (id === "learn") openArticle(undefined); }}>
            <Icon name={icon} size={14} />{label}
          </button>
        ))}
      </div>

      <div id="guide-mode-panel" role="tabpanel" aria-labelledby={`guide-mode-${mode}`}>
      {mode === "learn" ? (
        <LearningView onReadArticle={readArticle} />
      ) : article ? (
        <ArticleReader article={article} onBack={() => openArticle(undefined)} onOpen={openArticle} onPractice={practiseLevel} />
      ) : (<>

      <section className="guide-start-section" aria-labelledby="guide-start-title">
        <div className="guide-section-heading">
          <h3 id="guide-start-title">{translate("Get started")}</h3>
          <span className="muted small">
            {progress.currentIndex === -1
              ? translate("Ready")
              : translate("Next: %1", quickSteps[progress.currentIndex].label)}
          </span>
        </div>
        <div className="quick-start claw-card">
          {quickSteps.map((step, index) => {
            const state = progress.states[index];
            return (
              <button
                key={step.action}
                type="button"
                className={`quick-step is-${state}`}
                data-step-state={state}
                disabled={state === "locked" || (step.action === "start_session" && sessionStarting)}
                onClick={() => requestAction(
                  step.action,
                  `quick_step_${index + 1}`,
                  {
                    title: step.confirmTitle ?? `${step.actionLabel}?`,
                    confirmLabel: step.actionLabel,
                    icon: step.icon,
                    tint: step.tint,
                  },
                )}
                aria-label={`${step.label}. ${step.detail}`}
              >
                <span className="step-num">
                  {state === "complete" ? <Icon name="checkmark" size={12} strokeWidth={2.5} /> : index + 1}
                </span>
                <span className="quick-step-copy">
                  <strong>{step.label}</strong>
                  <span>{step.detail}</span>
                  {state !== "locked" && <span className="quick-step-action">{step.actionLabel}</span>}
                </span>
                <Icon name={state === "locked" ? "lock.fill" : "chevron.right"} size={13} className="quick-step-chevron" />
              </button>
            );
          })}
        </div>
      </section>

      {SHOW_GUIDE_EXAMPLES && <GuideUsageSection />}

      <ArticleList onOpen={openArticle} />

      <section className="guide-features" aria-labelledby="guide-features-title">
        <div className="guide-explore-head">
          <div>
            <h3 id="guide-features-title">{translate("Explore")}</h3>
            <p className="muted small">{translate("Everything you can do here. Pick a tool to open it.")}</p>
          </div>
          <div className="guide-explore-progress">
            <span className="guide-explore-progress-label">
              <span className="muted">{translate("Explored")}</span>
              <strong>{translate("%1 of %2", exploredCount, allFeatures.length)}</strong>
            </span>
            <span
              className="guide-explore-progress-track"
              role="progressbar"
              aria-label={translate("Explored")}
              aria-valuemin={0}
              aria-valuemax={allFeatures.length}
              aria-valuenow={exploredCount}
            >
              <span style={{ width: `${(exploredCount / allFeatures.length) * 100}%` }} />
            </span>
          </div>
        </div>

        <div className="guide-explore-tools">
          <label className="guide-search">
            <Icon name="magnifyingglass" size={15} />
            <input
              type="search"
              value={query}
              aria-label={translate("Search features")}
              placeholder={translate("Search, e.g. proxy, schedule, CLI")}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <div className="guide-filters" role="group" aria-label={translate("Filter by section")}>
            {[{ id: "all", title: translate("All") }, ...GUIDE_FEATURE_GROUPS].map((group) => (
              <button
                key={group.id}
                type="button"
                className={`chip${groupFilter === group.id ? " chip-active" : ""}`}
                aria-pressed={groupFilter === group.id}
                onClick={() => setGroupFilter(group.id)}
              >
                {group.title}
              </button>
            ))}
          </div>
        </div>

        {suggestions.length > 0 && (
          <div className="guide-suggestions claw-card">
            <strong>{translate("Try next")}</strong>
            <span className="muted small">{translate("You haven’t opened these yet.")}</span>
            {suggestions.map((feature) => {
              const tint = GUIDE_FEATURE_GROUPS.find((group) => group.features.includes(feature))?.tint ?? feature.tint;
              return (
                <button
                  key={feature.id}
                  type="button"
                  className="guide-suggestion"
                  data-guide-feature={feature.id}
                  aria-label={`${featureActionLabel(feature)}: ${feature.title}`}
                  onClick={() => activateFeature(feature)}
                >
                  <span className="guide-suggestion-icon" style={{ background: `color-mix(in srgb, ${tint} 15%, transparent)`, color: tint }}>
                    <Icon name={feature.icon} size={13} strokeWidth={2.25} />
                  </span>
                  {feature.title}
                </button>
              );
            })}
          </div>
        )}

        {visibleGroups.length === 0 && (
          <p className="guide-explore-empty muted" role="status">
            {translate("Nothing matches “%1”.", query.trim())}
          </p>
        )}

        {visibleGroups.map((group) => (
          <section key={group.id} className="guide-feature-group" aria-labelledby={`guide-group-${group.id}`}>
            <div className="guide-feature-group-intro">
              <div className="guide-feature-group-heading">
                <span className="guide-feature-group-dot" style={{ background: group.tint }} />
                <h4 id={`guide-group-${group.id}`}>{group.title}</h4>
                <span className="muted small">{group.features.length}</span>
              </div>
              <p className="muted small">{group.description}</p>
            </div>
            <div className="guide-feature-list">
              {group.features.map((feature) => (
                <GuideFeatureCard
                  key={feature.id}
                  feature={feature}
                  tint={group.tint}
                  isNew={isNewFeature(feature)}
                  actionLabel={featureActionLabel(feature)}
                  onActivate={() => activateFeature(feature)}
                />
              ))}
            </div>
          </section>
        ))}
      </section>
      </>)}
      </div>

      {pendingAction && (
        <GuideActionModal
          confirmation={pendingAction.confirmation}
          onCancel={() => setPendingAction(undefined)}
          onConfirm={confirmAction}
        />
      )}
    </div>
  );
}
