import { translate } from "../shared/lib/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { AGENTS, agentById, isBuiltinAgent } from "../agents";
import { AgentInstallLink } from "./AgentInstallLink";
import { UserFacingError } from "./UserFacingError";
import { invoke } from "../electronBridge";
import { BUILTIN_PROVIDERS, builtinAgentSettings, builtinProvider, freeOpenRouterOptions, type BuiltinAgentStatus, type BuiltinModelList, type BuiltinModelOption, type BuiltinProviderId } from "../lib/builtinAgent";
import { Dialog, Glyph, IconButton, Popover, Select } from "../shared/ui";
import { BuiltinAgentSetup } from "./BuiltinAgentSetup";
import "./agent-model-picker.css";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
  .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, "");

// Gemini CLI and Google Gemini share an id, but only API choices need a model.
const apiOptions = BUILTIN_PROVIDERS.map(p => ({ value: `api:${p.id}`, label: p.name }));
const cliOptions = AGENTS.filter(a => !isBuiltinAgent(a)).map(a => ({ value: `cli:${a.id}`, label: a.name }));

/** Composer entry point to the same encrypted keys and API settings as Agent settings. */
export function AgentModelPicker({ agentId, version, disabled, apiBusy, connectionOnly, connection, onActivate, onRefresh }: {
  apiBusy?: boolean; connectionOnly?: boolean;
  connection?: {
    ready: boolean; busy: boolean; needsLogin: boolean; error?: string; opensSession: boolean;
    onChoose?: (id: string) => void; onConnect: () => void; onSetup: () => void;
  };
  agentId: string; version?: string; disabled?: boolean; onActivate: () => void; onRefresh: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [setup, setSetup] = useState<BuiltinProviderId>();
  const [status, setStatus] = useState<BuiltinAgentStatus>();
  const [apiChoice, setApiChoice] = useState<BuiltinProviderId>();
  const saved = builtinAgentSettings(status);
  const provider = apiChoice ?? saved.provider;
  const builtin = isBuiltinAgent(agentId);
  const showApi = !connectionOnly && (builtin || !connection || (!!apiChoice && !apiBusy));
  const [model, setModel] = useState("");
  const [models, setModels] = useState<BuiltinModelOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const changeOpen = useCallback((value: boolean) => { if (!saving) setOpen(value); }, [saving]);
  const [error, setError] = useState<string>();
  const [modelsNote, setModelsNote] = useState<string>();
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const preset = builtinProvider(provider);
  const baseURL = provider === "custom" ? status?.settings.baseURL ?? "" : "";
  const keyReady = !!status && (provider === "nvidia" || !preset.keyRequired || !!status.keys[provider]);
  const apiLocked = apiBusy || connection?.busy || saving;
  const canChoose = showApi && !apiBusy && keyReady && (provider !== "custom" || !!baseURL);

  useEffect(() => {
    if (!open || apiBusy) setApiChoice(undefined);
    if (!open) setError(undefined);
  }, [open, apiBusy]);

  useEffect(() => {
    if (!open || !showApi) { setStatus(undefined); return; }
    let active = true;
    setStatus(undefined); setError(undefined); setModels([]); setModel("");
    void invoke<BuiltinAgentStatus>("builtin_agent_status").then(next => {
      if (!active) return;
      if (!next?.settings || !next.keys) throw new Error("Provider settings are unavailable. Try again.");
      setStatus(next);
    }).catch(failure => { if (active) setError(message(failure)); });
    return () => { active = false; };
  }, [open, showApi, statusAttempt]);

  useEffect(() => {
    setModel(provider === saved.provider ? saved.model : "");
  }, [provider, saved.provider, saved.model]);

  useEffect(() => {
    setModels([]); setModelsNote(undefined);
    if (!open || !canChoose) { setLoading(false); return; }
    let active = true;
    setLoading(true);
    void invoke<BuiltinModelList>("builtin_agent_models", { provider, baseURL }).then(list => {
      if (!active) return;
      const offered = list.models.filter(item => item.tools !== false && (provider !== "openrouter" || item.free));
      setModels(offered);
      setModel(current => {
        if (current && (provider !== "openrouter" || list.error || offered.some(item => item.id === current))) return current;
        if (provider === "openrouter") return offered.find(item => item.id === list.defaultModel)?.id || offered[0]?.id || "";
        return list.defaultModel || offered[0]?.id || "";
      });
      setModelsNote(list.error);
    }).catch(failure => { if (active) setModelsNote(message(failure)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [open, provider, baseURL, canChoose, catalogAttempt]);

  const activate = async () => {
    setSaving(true); setError(undefined);
    try {
      const next = await invoke<BuiltinAgentStatus>("builtin_agent_settings_save", { provider, baseURL, model });
      if (!mounted.current) return;
      if (!next?.configured) throw new Error(next?.problem || "Configure the provider before using this model.");
      setStatus(next);
      onActivate();
      await onRefresh();
      setOpen(false);
    } catch (failure) { setError(message(failure)); }
    finally { setSaving(false); }
  };
  const label = builtin ? (version || "Choose model") : agentById(agentId).name;
  const agent = agentById(agentId);
  const value = showApi ? `api:${provider}` : `cli:${agentId}`;
  const options = [
    ...(!connectionOnly ? apiOptions.filter(item => !apiBusy || item.value === value) : []),
    ...cliOptions.filter(item => connection?.onChoose || item.value === value),
  ];
  const filterProviders = (term: string) => options
    .filter(item => item.label.toLowerCase().includes(term))
    .sort((a, b) => Number(b.label.toLowerCase() === term) - Number(a.label.toLowerCase() === term));
  const chooseProvider = (next: string) => {
    if ((next === value && (!showApi || status)) || connectionOnly || saving || connection?.busy) return;
    const api = BUILTIN_PROVIDERS.find(item => `api:${item.id}` === next);
    if (api) {
      if (apiBusy) return;
      // Preview settings; the conversation changes only after “Use model”.
      setApiChoice(api.id);
      if (showApi && !status && error !== undefined) setStatusAttempt(attempt => attempt + 1);
      setError(undefined);
      return;
    }
    const cli = AGENTS.find(item => !isBuiltinAgent(item) && `cli:${item.id}` === next);
    if (!cli || !connection?.onChoose) return;
    try {
      if (cli.id !== agentId) connection.onChoose(cli.id);
      setApiChoice(undefined);
      setError(undefined);
      if (cli.id !== agentId && connection.opensSession) setOpen(false);
    } catch (failure) { setError(message(failure)); }
  };
  const freeModels = freeOpenRouterOptions(models);
  const managedNvidia = provider === "nvidia" && !status?.keys.nvidia;
  const modelFields = <>
    <div className="agent-model-picker-field"><span>{translate("Model")}</span>
      <Select overlay label={translate("Provider model")} searchPlaceholder={translate("Search provider models")} value={model}
        options={models.map(item => ({ value: item.id, label: item.id, description: item.free ? "Free" : undefined }))}
        disabled={!canChoose || loading || saving} onChange={setModel} />
      {loading && <div role="status">{translate("Loading models…")}</div>}
      {!loading && canChoose && !models.length && <div>{managedNvidia ? translate("NVIDIA model list is unavailable.") : translate("No models available. Enter a model ID below.")}</div>}
    </div>
    {!managedNvidia && <label className="agent-model-picker-field">{translate("Model ID")}<input aria-label={translate("Agent model ID")} value={model} spellCheck={false} disabled={!status || saving} onChange={event => setModel(event.target.value)} placeholder={translate("Model ID")} />
    </label>}
  </>;
  return <>
    <Popover label={translate("Agent provider and model")} open={open && !disabled} onOpenChange={changeOpen} side="top" align="start"
      className="agent-model-picker shared-scrollbarless"
      trigger={props => <IconButton {...props} label={translate("Choose agent provider and model")} hint={open ? false : disabled ? translate("Stop the agent to change its model. API providers run locally.") : label}
        appearance="embedded" size="small" className="agent-model-picker-trigger" data-learn="agent-picker" text={label} disabled={disabled}>
        <Glyph name="sparkles" size={14} />
      </IconButton>}>
      <div className="agent-model-picker-heading">
        <strong>{translate("Provider & model")}</strong>
        {!showApi && connection?.ready && <span className="agent-model-ready" role="status">
          <span className="start-dot running" />{translate("Agent connected")}
        </span>}
      </div>
      <div className="agent-model-source">
        <Select overlay autoFocus label={translate("Agent provider")} searchPlaceholder={translate("Search providers")}
          value={value} options={options} filterOptions={filterProviders} onChange={chooseProvider}
          disabled={connectionOnly || connection?.busy || saving || (!connection && (!status || apiBusy))} />
      </div>
      {connection?.onChoose && connection.opensSession && !showApi && <p className="agent-model-picker-note">{translate("Switching agent creates a new chat.")}</p>}
      {connection && (!showApi || (builtin && provider === saved.provider)) && !connection.ready && <div className="agent-model-connection">
        {connection.error && <div className="agent-model-picker-note" role="status">
          <UserFacingError message={connection.error} surface="agent_chat" />
          <AgentInstallLink agent={agent} error={connection.error} surface="agent_chat" />
        </div>}
        <button type="button" className="agent-model-connect" data-learn="agent-connect"
          disabled={connection.busy || saving || (builtin && apiBusy)}
          onClick={() => {
            if (builtin) { setOpen(false); connection.onSetup(); }
            else connection.onConnect();
          }}>
          {connection.busy ? translate("Checking…") : builtin ? `${translate("Set up")} ${agent.name}`
            : connection.needsLogin ? translate("Sign in to %1", agent.name)
            : connection.error ? translate("Check again") : translate("Connect %1", agent.name)}
        </button>
      </div>}
      {error && <div className="agent-model-picker-note" role="alert">{error}</div>}
      {showApi && <>
        {apiBusy ? <p className="agent-model-picker-note">{translate("Stop the agent to change its model. API providers run locally.")}</p>
          : status && !canChoose ? <div className="agent-model-picker-note">{keyReady ? translate("Add a base URL in provider settings.") : translate("Add your %1 API key to choose a model.", preset.name)}</div> : provider === "openrouter" ? <>
          <div className="agent-model-picker-field">
            <span>{translate("Free model")}</span>
            <Select overlay label={translate("Free OpenRouter model")} searchPlaceholder={translate("Search free models…")} value={model}
              options={freeModels} onChange={setModel} disabled={!canChoose || loading || saving || !freeModels.length} />
            {loading && <div role="status">{translate("Loading free models…")}</div>}
          </div>
        </> : modelFields}
        {modelsNote && <div className="agent-model-picker-note" role="status">{modelsNote}</div>}
        <p className="agent-model-picker-note">{builtin ? translate("Applies to your Nextbrowser agent chats.") : translate("Uses the API agent. Your current chat is kept; a new session opens if it has messages.")}{provider === "nvidia" && !status?.keys.nvidia ? translate(" NVIDIA is included with your Nextbrowser account.") : provider !== "openrouter" && translate(" Paid models use your provider balance.")}</p>
        <div className="agent-model-picker-actions">
          {provider === "openrouter" && modelsNote && <button type="button" disabled={loading || saving} onClick={() => setCatalogAttempt(attempt => attempt + 1)}>{translate("Retry model list")}</button>}
          <button type="button" disabled={!status || apiLocked} onClick={() => { setOpen(false); setSetup(provider); }}>{translate("Provider settings")}</button>
          <button type="button" disabled={!canChoose || !model.trim() || apiLocked || disabled || (provider === "openrouter" && !freeModels.some(item => item.value === model))} onClick={() => void activate()}>{saving ? translate("Saving…") : translate("Use model")}</button>
        </div>
      </>}
    </Popover>
    {!connectionOnly && setup && <Dialog title={translate("Agent provider settings")} onClose={() => setSetup(undefined)} className="agent-model-setup">
      <BuiltinAgentSetup initialProvider={setup} activateOnSave={false} onReady={() => { onActivate(); setSetup(undefined); }} />
    </Dialog>}
  </>;
}
