import type { DraftLanguage, DraftPart } from './types';

export const PART_LABEL: Record<DraftPart, string> = {
  title: 'Title',
  bullets: 'Bullet points',
  description: 'Description',
  keywords: 'Keywords',
  hsn: 'HSN code',
};

export const USE_LABEL: Record<DraftPart, string> = {
  title: 'Use this title',
  bullets: 'Use these bullet points',
  description: 'Use this description',
  keywords: 'Use these keywords',
  hsn: 'Use this HSN code',
};

export const LANGUAGE_LABEL: Record<DraftLanguage, string> = { en: 'English', hi: 'Hindi', gu: 'Gujarati' };
