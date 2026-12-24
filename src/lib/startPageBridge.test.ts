import { beforeEach, expect, it, vi } from 'vitest';
import { chatStartProfile, handleStartPageRequest } from './startPageBridge';
import { stageStartPageDraft } from './startPageDraft';
const mocked = vi.hoisted(() => ({ state: {} as any }));
vi.mock('../store', () => ({ useStore: { getState: () => mocked.state } }));
vi.mock('./startPageDraft', () => ({ stageStartPageDraft: vi.fn() }));
const scope = { workspaceId: 'one', profile: 'browser', runtime: 'clawbrowser' } as const;
beforeEach(() => {
  vi.clearAllMocks();
  const conversation = { id: 'chat', agent: 'codex', workspaceId: 'one', profileNames: ['browser'], title: 'Research', updatedAt: 1, messages: [{ role: 'user', text: 'Research task' }] };
  mocked.state = { authed: true, agentId: 'codex', workspaces: [{ id: 'one', name: 'Work', profileNames: ['browser'], profileToolsets: { browser: 'clawbrowser' } }],
    profiles: [{ name: 'browser', country: 'US' }], conversations: [conversation, { ...conversation, id: 'private', workspaceId: 'two', title: 'Other workspace secret' }],
    profileChatOwners: {}, profileIdentities: {}, profileSessions: {}, statuses: { browser: 'running' },
    activeConversation: () => conversation, selectConversation: vi.fn(), selectProfile: vi.fn(), setTerminalChat: vi.fn(), setTab: vi.fn(),
    selectWorkspace: vi.fn(), createProject: vi.fn(() => { mocked.state.conversations.push({ ...conversation, id: 'new' }); return 'new'; }), rememberConversationProfile: vi.fn(),
  };
});
it('offers up to three recent nonempty local chats for the selected workspace profile', () => {
  const state = mocked.state;
  state.activeWorkspaceId = 'one';
  state.selectedProfile = 'browser';
  const first = state.conversations[0];
  state.conversations.push(...[2, 3, 4].map(updatedAt => ({ ...first, updatedAt, id: String(updatedAt) })),
    { ...first, id: 'empty', messages: [], updatedAt: 6 }, { ...first, id: 'remote', executionTarget: 'vps', updatedAt: 8 });
  const summary = chatStartProfile(state, state.workspaces[0]);
  expect(summary?.scope).toEqual(scope);
  expect(summary?.data.sessions.map(session => session.id)).toEqual(['4', '3', '2']);
  expect(summary?.data).toMatchObject({ workspace: 'Work', runtime: 'ClawBrowser', country: 'US', status: 'running' });
  for (const changed of [{ authed: false }, { selectedProfile: 'other' }, { profiles: [] }, { activeWorkspaceId: 'two' }]) {
    expect(chatStartProfile({ ...state, ...changed }, state.workspaces[0])).toBeUndefined();
  }
});
it('only authorizes Desktop shortcuts for the current local profile', async () => {
  const state = mocked.state;
  const check = () => handleStartPageRequest(scope, { type: 'authorize-pins' });
  Object.assign(state, { activeWorkspaceId: 'one', selectedProfile: 'browser' });
  await expect(check()).resolves.toEqual({});
  for (const change of [{ selectedProfile: 'other' }, { activeWorkspaceId: 'two' }, { authed: false }]) {
    mocked.state = { ...state, ...change };
    await expect(check()).rejects.toThrow();
  }
});
it('opens a draft in the owning chat without enqueuing or moving the browser', async () => {
  await handleStartPageRequest(scope, { type: 'draft', text: ' Compare products ' });
  expect(mocked.state.selectConversation).toHaveBeenCalledWith('chat');
  expect(stageStartPageDraft).toHaveBeenCalledWith('chat', 'Compare products');
  expect(mocked.state.createProject).not.toHaveBeenCalled();
});
it('rejects resume outside this profile and workspace', async () => {
  await expect(handleStartPageRequest(scope, { type: 'resume', id: 'private' })).rejects.toThrow();
  expect(mocked.state.selectConversation).not.toHaveBeenCalled();
});
it('creates and remembers a new local chat when no associated session exists', async () => {
  mocked.state.conversations = [];
  await handleStartPageRequest(scope, { type: 'draft', text: 'A new task' });
  expect(mocked.state.selectWorkspace).toHaveBeenCalledWith('one');
  expect(mocked.state.rememberConversationProfile).toHaveBeenCalledWith('new', 'browser', 'clawbrowser');
  expect(stageStartPageDraft).toHaveBeenCalledWith('new', 'A new task');
});
it('revokes access when signed out or the runtime changes', async () => {
  mocked.state.authed = false;
  await expect(handleStartPageRequest(scope, { type: 'authorize' })).rejects.toThrow();
  mocked.state.authed = true;
  await expect(handleStartPageRequest({ ...scope, runtime: 'camoufox' }, { type: 'authorize' })).rejects.toThrow();
});
