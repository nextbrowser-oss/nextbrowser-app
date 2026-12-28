// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { TooltipProvider } from '../shared/ui';
import { ChatHome } from '../components/ChatHome';
import { StartPage } from './StartPage';
import { StartPins } from './StartPins';

vi.mock('../store', () => ({ useStore: () => ({
  authed: true, activeWorkspaceId: 'one', selectedProfile: 'work', profiles: [{ name: 'work' }],
  workspaces: [{ id: 'one', profileNames: ['work'], profileToolsets: {} }],
  conversations: [], statuses: {}, profileIdentities: {}, profileSessions: {},
}) }));

const docs = { id: 'docs', name: 'Docs', url: 'https://example.org/docs' };
const news = { id: 'news', name: 'News', url: 'https://example.org/news' };
const initial = { pins: [docs], pinsRevision: 'original' };
const conflict = { pins: [docs, news], pinsRevision: 'changed', conflict: true };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('browser keeps the draft after a 409 and resubmits only on explicit retry against the new list', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ ...initial, sessions: [], theme: 'dark', language: 'en' }))
    .mockResolvedValueOnce(Response.json(conflict, { status: 409 }))
    .mockImplementationOnce(async (_, init) => Response.json({ pins: JSON.parse(init.body).pins, pinsRevision: 'saved' }));
  vi.stubGlobal('fetch', request);
  render(<TooltipProvider><StartPage /></TooltipProvider>);
  await screen.findByText('Docs');
  fireEvent.click(screen.getByRole('button', { name: /Add a site/ }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Wiki' } });
  fireEvent.change(screen.getByLabelText('Website'), { target: { value: 'example.org/wiki' } });
  fireEvent.click(screen.getByText('Save shortcut'));
  await screen.findByRole('alert');
  expect(request).toHaveBeenCalledTimes(2);
  const first = JSON.parse(request.mock.calls[1][1].body);
  expect(first.expectedRevision).toBe('original');
  expect(screen.getByText('News')).toBeTruthy();
  expect(screen.getByDisplayValue('Wiki')).toBeTruthy();
  fireEvent.click(screen.getByText('Save shortcut'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(JSON.parse(request.mock.calls[2][1].body)).toEqual({ pins: [docs, news, first.pins[1]], expectedRevision: 'changed' });
  expect(screen.getByText('Wiki')).toBeTruthy();
});

it('Desktop shows the browser change before retrying a removal with the current revision', async () => {
  const invoke = vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(conflict)
    .mockResolvedValueOnce({ pins: [news], pinsRevision: 'saved' });
  vi.stubGlobal('nextbrowser', { invoke });
  render(<TooltipProvider><ChatHome onOpenBrowser={vi.fn()} /></TooltipProvider>);
  const remove = () => {
    fireEvent.click(screen.getByLabelText('Options for Docs'));
    fireEvent.click(screen.getByText('Remove shortcut'));
  };
  await screen.findByText('Docs');
  remove();
  await screen.findByText('News');
  expect(screen.getByRole('alert').textContent).toContain('Review and retry');
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(invoke).toHaveBeenLastCalledWith('start_page_pins', expect.objectContaining({ pins: [], expectedRevision: 'original' }));
  remove();
  await waitFor(() => expect(screen.queryByText('Docs')).toBeNull());
  expect(invoke).toHaveBeenLastCalledWith('start_page_pins', expect.objectContaining({ pins: [news], expectedRevision: 'changed' }));
});

it('a live refresh closes an old removal menu and cannot make an editor overwrite or resurrect a shortcut', () => {
  const save = vi.fn().mockResolvedValue(initial);
  const view = (pins: typeof docs[], pinsRevision: string) => <TooltipProvider>
    <StartPins snapshot={{ pins, pinsRevision }} saving={false} onSave={save} />
  </TooltipProvider>;
  const { rerender } = render(view([docs], 'original'));
  fireEvent.click(screen.getByLabelText('Options for Docs'));
  expect(screen.getByText('Remove shortcut')).toBeTruthy();
  rerender(view([docs, news], 'another'));
  expect(screen.queryByText('Remove shortcut')).toBeNull();
  fireEvent.click(screen.getByLabelText('Options for Docs'));
  fireEvent.click(screen.getByText('Edit shortcut', { selector: 'button' }));
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Draft' } });
  rerender(view([{ ...docs, url: news.url }], 'changed'));
  fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Draft')).toBeTruthy();
  expect(screen.getByRole('alert').textContent).toContain('Review and retry');
  fireEvent.click(screen.getByRole('button', { name: 'Reload' }));
  expect(screen.getByDisplayValue(news.url)).toBeTruthy();
  rerender(view([], 'removed'));
  fireEvent.submit(screen.getByLabelText('Name').closest('form')!);
  expect(save).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('Not available');
});
