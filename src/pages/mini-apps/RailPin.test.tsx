// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { invoke } from '../../electronBridge';
import { TooltipProvider } from '../../shared/ui';
import { useStore } from '../../store';
import { MiniAppsPage } from './index';

vi.mock('../../electronBridge', () => ({ invoke: vi.fn() }));
vi.mock('../../components/DesktopShell', () => ({
  TitlebarActions: ({ children }: { children: ReactNode }) => children,
}));
vi.mock('../../components/MiniAppGuest', () => ({ OpenGuest: () => null }));

afterEach(() => {
  cleanup();
  useStore.setState({ accountOwnerId: undefined, selectedMiniApp: undefined });
  vi.resetAllMocks();
});

it('shows a pin immediately while saving and restores the saved value if an unpin fails', async () => {
  const owner = 'account/test';
  useStore.setState({ accountOwnerId: 'test', selectedMiniApp: { owner, id: 'kanban' } });
  let pinned = false;
  let finish!: () => void;
  let fail!: (error: Error) => void;
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === 'mini_apps_list') return { installed: [{ id: 'kanban', name: 'Kanban', pinned }], catalog: [] };
    if (command === 'mini_apps_set_pinned') {
      await new Promise<void>((resolve, reject) => { finish = resolve; fail = reject; });
      pinned = args?.pinned === true;
    }
    return [];
  });

  render(<TooltipProvider><MiniAppsPage /></TooltipProvider>);
  const toggle = await screen.findByRole<HTMLInputElement>('switch', { name: 'Show in rail' });
  fireEvent.click(toggle);
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(true);
  finish();
  await waitFor(() => expect(toggle.disabled).toBe(false));
  expect(toggle.checked).toBe(true);

  fireEvent.click(toggle);
  expect(toggle.checked).toBe(false);
  fail(new Error('Could not save pin'));
  await screen.findByText('Could not save pin');
  expect(toggle.checked).toBe(true);
  expect(toggle.disabled).toBe(false);
});
