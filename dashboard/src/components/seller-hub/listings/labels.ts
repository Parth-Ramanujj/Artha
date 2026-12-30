import type { FixIn, ListingState, ListingStatus } from './types';

// English texts, shown through mt(). areaLabels.test.ts checks them against gu and hi.

export const STATE_LABEL: Record<ListingState, string> = {
  ready: 'Ready',
  problems: 'Has problems',
  submitted: 'Sent',
  live: 'Live',
  rejected: 'Refused',
};

/** The colour of a state. */
export const CHIP: Record<ListingState, string> = {
  ready: 'is-ready',
  problems: 'is-warn',
  submitted: '',
  live: 'is-ready',
  rejected: 'is-error',
};

/** What a person can set by hand. */
export const STATUS_LABEL: Record<ListingStatus, string> = {
  draft: 'Not sent yet',
  submitted: 'Sent',
  live: 'Live',
  rejected: 'Refused',
};

/** The button beside a problem. */
export const FIX_LABEL: Record<FixIn, string> = {
  listing: 'Change it here',
  catalog: 'Fix in the catalog',
  images: 'Fix in photos',
  mapping: 'Fix in categories and columns',
};
