import { useMemo } from 'react';
import { useMt } from '../../../i18n/marketing';
import { useToast as usePlainToast } from '../../Toast';
import { serverText } from './serverText';

/** The toasts of the Seller Hub: the reason of an error is often a sentence of the API, so it is translated here. */
export function useToast() {
  const mt = useMt();
  const toast = usePlainToast();
  return useMemo(
    () => ({
      ...toast,
      error: (title: string, reason?: string) => toast.error(title, reason && serverText(mt, reason)),
    }),
    [mt, toast],
  );
}
