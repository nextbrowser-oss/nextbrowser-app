import { Globe, MessageCircle, Search } from "lucide-react";
import { useRef, useState } from "react";
import { clawbrowserTargetKey } from "../lib/liveProfileSwitch";
import { chatStartScope } from "../lib/startPageBridge";
import { webDestination, webSearchEngines, type WebSearchEngine } from "../lib/startPageModel";
import { translate } from "../shared/lib/i18n";
import { IconButton, Select } from "../shared/ui";
import { useStore } from "../store";
import { ComposerSurface, type Skin } from "./composer-skins/ComposerSkins";
import "./chatSearch.css";

// Keep this state local to the empty chat. An agent draft, its attachments and
// the URL/query are separate; switching modes never copies text between them.
export function ChatSearch({ web, onMode, skin, onOpenBrowser }: {
  web: boolean;
  onMode: (web: boolean) => void;
  skin: Skin;
  onOpenBrowser: ReturnType<typeof useStore.getState>["openLiveSession"];
}) {
  const [query, setQuery] = useState("");
  const [engine, setEngine] = useState<WebSearchEngine>("google");
  const [error, setError] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const options = webSearchEngines.map(({ id, name }) => ({ value: id,
    label: name,
    decoration: <img src={`./search-engines/${id}.png`} alt="" draggable={false} width={18} height={18} /> }));

  function search() {
    const url = webDestination(query, engine);
    if (!url) { setError(translate("Enter a search or an HTTP / HTTPS address without credentials.")); return; }
    const state = useStore.getState();
    const workspace = state.workspaces.find(w => w.id === state.activeWorkspaceId);
    const scope = workspace && chatStartScope(state, workspace);
    if (!scope) { setError(translate("Choose a profile in this workspace")); return; }
    setError("");
    onOpenBrowser(clawbrowserTargetKey(scope.profile), { runtime: scope.runtime, url });
  }

  return <>
    <div className="chat-input-modes" role="group" aria-label={translate("Search or agent task")}>
      <button type="button" aria-pressed={!web} onClick={() => onMode(false)}>
        <MessageCircle size={15} />{translate("Agent chat")}
      </button>
      <button type="button" aria-pressed={web} onClick={() => { onMode(true); input.current?.focus(); }}>
        <Globe size={15} />{translate("Web search")}
      </button>
    </div>
    {web && <ComposerSurface skin={skin}>
      <form className="chat-web-search" role="search" onSubmit={event => { event.preventDefault(); search(); }}>
        <Select overlay label={translate("Search engine")} value={engine} options={options} onChange={value => {
          const selected = webSearchEngines.find(item => item.id === value);
          if (selected) setEngine(selected.id);
          queueMicrotask(() => input.current?.focus());
        }} />
        <input type="search" ref={input} autoFocus autoComplete="off" spellCheck={false} maxLength={12000}
          aria-label={translate("Search or enter an address")} placeholder={translate("Search or enter an address")}
          value={query} onChange={event => { setQuery(event.target.value); setError(""); }} />
        <IconButton label={translate("Search")} appearance="embedded" type="submit" disabled={!query.trim()}>
          <Search size={19} />
        </IconButton>
      </form>
    </ComposerSurface>}
    {web && error && <div role="alert" className="chat-action-error error small">{error}</div>}
  </>;
}
