import { useContext, useEffect } from 'react';
import { UNSAFE_NavigationContext, type Navigator } from 'react-router-dom';
import { useMt } from '../i18n/marketing';

const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

// Runs before the router's own popstate listener, because main.tsx imports this file before the router mounts.
let onBackOrForward: ((e: PopStateEvent) => void) | null = null;
window.addEventListener('popstate', e => onBackOrForward?.(e));

// A window over a page: both can have unsaved text, and either can be saved first. They ask once, together.
let asking = 0;
let stopAsking = () => {};

/** Asks before anything leaves the page; returns how to stop asking. */
function askBeforeLeaving(navigator: Navigator, question: string): () => void {
  if (asking++ === 0) stopAsking = listen(navigator, question);
  return () => {
    if (--asking === 0) stopAsking();
  };
}

function listen(navigator: Navigator, question: string): () => void {
  const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener('beforeunload', onUnload);

  const push = navigator.push;
  navigator.push = (...args) => {
    if (!window.confirm(question)) return;
    push.apply(navigator, args);
    index = historyIndex(); // what is still unsaved can be on a page that stays
  };

  // The browser has already moved by now: hide it from the router and move back.
  let index = historyIndex();
  onBackOrForward = e => {
    const moved = index - historyIndex();
    if (moved === 0) return;
    if (window.confirm(question)) {
      index = historyIndex();
      return;
    }
    e.stopImmediatePropagation();
    window.history.go(moved);
  };

  return () => {
    window.removeEventListener('beforeunload', onUnload);
    navigator.push = push;
    onBackOrForward = null;
  };
}

/**
 * While `dirty`, asks before the page is left: closing the tab, any link or in-app navigation, and the
 * browser's Back and Forward. `navigate(…, { replace: true })` is not asked about: pages use it after saving.
 * React Router's own useBlocker needs a data router; the app uses BrowserRouter.
 */
export function useUnsavedWarning(dirty: boolean) {
  const { navigator } = useContext(UNSAFE_NavigationContext);
  const question = useMt()('Leave without saving? Your changes will be lost.');
  useEffect(() => (dirty ? askBeforeLeaving(navigator, question) : undefined), [dirty, navigator, question]);
}
