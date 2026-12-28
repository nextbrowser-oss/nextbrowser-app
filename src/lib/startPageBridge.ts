import { getLanguage, translate } from '../shared/lib/i18n';
import { useStore } from '../store';
import { invoke } from '../electronBridge';
import { agentById } from '../agents';
import { stageStartPageDraft } from './startPageDraft';
import { activeMultiloginSelectionForWorkspace } from './multiloginSelection';
import { localStartScope, startPageConversations, startScopeWorkspace, type StartScope, type StartProfileSummary } from './startPageModel';
import type { Workspace } from '../types';

type DesktopState = ReturnType<typeof useStore.getState>;

export function chatStartScope(state: DesktopState, workspace: Workspace) {
  if (!state.authed || state.activeWorkspaceId !== workspace.id || activeMultiloginSelectionForWorkspace(workspace.id)) return;
  // Only null means a deliberate workspace-wide view. An unresolved selection is unavailable.
  if (state.selectedProfile === undefined && !workspace.profileNames.includes('__default')) return null;
  return localStartScope(workspace, state.profiles, state.selectedProfile ?? '__default');
}

export function chatStartProfile(state: DesktopState, workspace: Workspace) {
  const scope = chatStartScope(state, workspace);
  if (!scope) return scope;
  const conversations = startPageConversations(scope, state.conversations, state.profileChatOwners);
  return { scope, data: profileSummary(state, scope, workspace, conversations) };
}

export async function handleStartPageRequest(scope: StartScope, action: { type: string; text?: string; id?: string },
  source: 'browser' | 'desktop' = 'browser') {
  let state = useStore.getState();
  const initialWorkspace = startScopeWorkspace(scope, state.workspaces, state.profiles);
  if (!state.authed) throw new Error('Sign in to Nextbrowser to use this profile.');
  if (source === 'desktop') {
    const local = chatStartProfile(state, initialWorkspace);
    const session = local?.scope.profile === scope.profile && local.data.sessions.find(item => item.id === action.id);
    if (action.type !== 'resume' || !session) throw new Error('This session no longer belongs to the profile.');
    // Selection restores the saved mode. Forcing chat mode would edit the session and its timestamp.
    state.selectConversation(session.id);
    state.setTab('chat');
    return { opened: true };
  }
  if (action.type === 'authorize-pins') {
    if (chatStartScope(state, initialWorkspace)?.profile !== scope.profile) {
      throw new Error('The active browser profile changed.');
    }
    return {};
  }
  if (action.type === 'authorize') return {};
  if (action.type === 'refresh') await state.refreshProfileStatuses();
  state = useStore.getState();
  if (!state.authed) throw new Error('Sign in to Nextbrowser to use this profile.');
  const workspace = startScopeWorkspace(scope, state.workspaces, state.profiles);
  const conversations = startPageConversations(scope, state.conversations, state.profileChatOwners);
  if (action.type === 'draft' || action.type === 'resume') {
    const text = action.text?.trim();
    if (action.type === 'draft' && (!text || text.length > 12000)) throw new Error('Enter a task of up to 12,000 characters.');
    const active = state.activeConversation();
    let conversation = action.type === 'resume' ? conversations.find(c => c.id === action.id)
      : conversations.find(c => c.id === state.profileChatOwners[scope.profile]) ?? conversations.find(c => c.id === active?.id) ?? conversations[0];
    if (action.type === 'resume' && !conversation) throw new Error('This session no longer belongs to the profile.');
    if (!conversation) {
      state.selectWorkspace(scope.workspaceId);
      const id = useStore.getState().createProject('Browser task', 'chat');
      if (!id) throw new Error('Could not create a chat. Open Projects and try again.');
      useStore.getState().rememberConversationProfile(id, scope.profile, scope.runtime);
      conversation = useStore.getState().conversations.find(c => c.id === id);
    }
    if (!conversation) throw new Error('Could not open the chat.');
    useStore.getState().selectConversation(conversation.id);
    useStore.getState().selectProfile(scope.profile === '__default' ? undefined : scope.profile);
    useStore.getState().setTerminalChat(false);
    if (action.type === 'draft') stageStartPageDraft(conversation.id, text!);
    useStore.getState().setTab('chat');
    return { opened: true };
  }
  if (!['state', 'refresh'].includes(action.type)) throw new Error('Unknown start page action.');
  return {
    ...profileSummary(state, scope, workspace, conversations),
    language: getLanguage(), theme: document.documentElement.dataset.theme || 'dark',
    agent: agentById(conversations[0]?.agent || state.agentId).name,
  };
}

export function recentStartSessions(conversations: DesktopState['conversations']): StartProfileSummary['sessions'] {
  return conversations.filter(c => c.messages.length).slice(0, 3).map(c => ({
    id: c.id, title: c.sessionTitle || c.title, updatedAt: c.updatedAt, messages: c.messages.length,
    preview: [...c.messages].reverse().find(m => m.role === 'user' && m.text)?.text.slice(0, 180) || '',
  }));
}

function profileSummary(state: DesktopState, scope: StartScope, workspace: Workspace,
  conversations: DesktopState['conversations']): StartProfileSummary {
  const profile = state.profiles.find(p => p.name === scope.profile);
  const identity = state.profileIdentities[scope.profile];
  return {
    profile: profile?.display_name || profile?.name || translate('Default browser'), workspace: workspace.name,
    runtime: { clawbrowser: 'ClawBrowser', camoufox: 'Camoufox', dasbrowser: 'DasBrowser' }[scope.runtime],
    connection: profile?.proxy_mode === 'direct' ? translate('Direct connection') : profile?.proxy_mode === 'manual' ? translate('Personal proxy') : translate('Managed proxy'),
    country: identity?.country || profile?.country || undefined, ip: identity?.ip,
    verified: !!identity?.ip && !identity.unverified,
    status: state.statuses[scope.profile] || state.profileSessions[scope.profile]?.status || (scope.profile === '__default' ? state.defaultSession?.status : undefined) || 'unknown',
    sessions: recentStartSessions(conversations),
  };
}

export function installStartPageBridge() {
  return window.nextbrowser?.on('start-page:request', payload => {
    const request = payload as { id: string; scope: StartScope; action: { type: string; text?: string; id?: string } };
    void handleStartPageRequest(request.scope, request.action).then(data => invoke('start_page_response', { id: request.id, data }),
      () => invoke('start_page_response', { id: request.id, error: 'This profile or session is unavailable. Return to Nextbrowser and reopen Live.' })).catch(() => undefined);
  });
}
