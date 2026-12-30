// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { BrowserRouter, useNavigate } from 'react-router-dom';
import { useUnsavedWarning } from './useUnsavedWarning';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Dirty({ dirty }: { dirty: boolean }) {
  useUnsavedWarning(dirty);
  return null;
}

function Page({ page, dialog }: { page: boolean; dialog: boolean }) {
  const navigate = useNavigate();
  return (
    <>
      <Dirty dirty={page} />
      <Dirty dirty={dialog} />
      <button onClick={() => void navigate(`/next-${Math.random()}`)}>Go</button>
    </>
  );
}

it('asks once for a page and a window over it, and goes on until both are saved, whichever is first', () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
  const show = (page: boolean, dialog: boolean) => (
    <BrowserRouter>
      <Page page={page} dialog={dialog} />
    </BrowserRouter>
  );
  const { rerender } = render(show(true, true));
  const go = () => fireEvent.click(screen.getByRole('button', { name: 'Go' }));
  const start = window.location.pathname;
  go();
  expect(confirm).toHaveBeenCalledTimes(1);
  rerender(show(false, true)); // the page was saved, the window over it was not
  go();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(window.location.pathname).toBe(start);
  rerender(show(false, false));
  go();
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(window.location.pathname).not.toBe(start);
});
