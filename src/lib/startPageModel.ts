import type { BrowserToolset, Conversation, Profile, Workspace } from '../types';

export type StartScope = { workspaceId: string; profile: string; runtime: BrowserToolset };
export type StartPin = { id: string; name: string; url: string };
export type StartProfileSummary = {
  profile: string; workspace: string; runtime: string;
  connection: string; country?: string; ip?: string; verified: boolean; status: string;
  sessions: { id: string; title: string; updatedAt: number; preview: string; messages: number }[];
};
export type StartSnapshot = StartProfileSummary & {
  language?: string; theme: string; agent: string;
  pins: StartPin[];
};

export function localStartScope(workspace: Workspace, profiles: Profile[], profile: string): StartScope | undefined {
  if (!workspace.profileNames.includes(profile) || (profile !== '__default' && !profiles.some(p => p.name === profile))) return;
  const runtime = workspace.profileToolsets[profile] ?? 'clawbrowser';
  if (runtime !== 'clawbrowser' && runtime !== 'camoufox' && runtime !== 'dasbrowser') return;
  return { workspaceId: workspace.id, profile, runtime };
}

export function startScopeWorkspace(scope: StartScope, workspaces: Workspace[], profiles: Profile[]) {
  const workspace = workspaces.find(w => w.id === scope.workspaceId);
  const local = workspace && localStartScope(workspace, profiles, scope.profile);
  if (!workspace || !local || local.runtime !== scope.runtime) throw new Error('This profile is no longer available in its workspace. Reopen Profiles.');
  return workspace;
}

export function startPageConversations(scope: StartScope, conversations: Conversation[], owners: Record<string, string>) {
  return conversations.filter(c => c.workspaceId === scope.workspaceId && c.executionTarget !== 'vps' &&
    // Legacy associations may lack a runtime; a recorded one must match even for the current owner.
    (c.profileToolsets?.[scope.profile] === undefined || c.profileToolsets[scope.profile] === scope.runtime) &&
    (c.profileNames?.includes(scope.profile) || owners[scope.profile] === c.id))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export const webSearchEngines = [
  { id: 'google', name: 'Google', search: 'https://www.google.com/search?q=' },
  { id: 'bing', name: 'Bing', search: 'https://www.bing.com/search?q=' },
  { id: 'duckduckgo', name: 'DuckDuckGo', search: 'https://duckduckgo.com/?q=' },
] as const;
export type WebSearchEngine = typeof webSearchEngines[number]['id'];

export function webDestination(text: string, engine: WebSearchEngine = 'google'): string | undefined {
  const value = text.trim();
  if (!value) return;
  if (/^[a-z][a-z\d+.-]*:/i.test(value) && !/^https?:/i.test(value)) return;
  const address = /^https?:\/\//i.test(value) ? value : /^[\w.-]+\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(value) ? `https://${value}` : undefined;
  if (address) {
    try { const url = new URL(address); return !url.username && !url.password ? url.href : undefined; } catch { return; }
  }
  const provider = webSearchEngines.find(item => item.id === engine);
  if (!provider) return;
  try { return provider.search + encodeURIComponent(value); } catch { return; }
}
