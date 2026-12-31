import { useContext, useEffect } from 'react';
import { UNSAFE_NavigationContext, type Navigator } from 'react-router-dom';

const ASK = 'Leave without saving? Your changes will be lost.';
const historyIndex = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

// Runs before the router's own popstate listener, because main.tsx imports this file before the router mounts.
let onBackOrForward: ((e: PopStateEvent) => void) | null = null;
window.addEventListener('popstate', e => onBackOrForward?.(e));

/** Asks before anything leaves the page; returns how to stop asking. */
function askBeforeLeaving(navigator: Navigator): () => void {
  const onUnload = (e: BeforeUnloadEvent) => e.preventDefault();
  window.addEventListener('beforeunload', onUnload);

  const push = navigator.push;
  navigator.push = (...args) => {
    if (window.confirm(ASK)) push.apply(navigator, args);
  };

  // The browser has already moved by now: hide it from the router and move back.
  const index = historyIndex();
  onBackOrForward = e => {
    const moved = index - historyIndex();
    if (moved === 0 || window.confirm(ASK)) return;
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
  useEffect(() => (dirty ? askBeforeLeaving(navigator) : undefined), [dirty, navigator]);
}
