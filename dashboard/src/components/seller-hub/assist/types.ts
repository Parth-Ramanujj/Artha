export interface AssistStatus {
  ready: boolean;
  /** What the owner of the server has to set. */
  message: string | null;
}

export type DraftLanguage = 'en' | 'hi' | 'gu';

/** The parts that can be saved on the product, with the names of its fields. */
export type DraftPart = 'title' | 'bullets' | 'description' | 'keywords' | 'hsn';

export interface ListingDraft {
  title: string;
  bullets: string[];
  description: string;
  keywords: string[];
  hsn: { code: string } | null;
  attributes: { name: string; value: string | null }[];
  warnings: string[];
}
