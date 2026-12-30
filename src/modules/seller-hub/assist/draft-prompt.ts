import { fence, UNTRUSTED_RULE } from '../../sales-agent/sales-rules';
import type { ChatMessage } from '../../social-automation/social-ai-providers';
import type { SellerProduct } from '../entities/seller-product.entity';
import type { SellerSku } from '../entities/seller-sku.entity';
import type { ListingRules } from '../seller-rules';

export const DRAFT_LANGUAGES = ['en', 'hi', 'gu'] as const;
export type DraftLanguage = (typeof DRAFT_LANGUAGES)[number];

const WRITE_IN: Record<DraftLanguage, string> = {
  en: 'Write in simple Indian English.',
  hi: 'Write in Hindi, in Devanagari script.',
  gu: 'Write in Gujarati, in Gujarati script.',
};

const text = { type: 'string' };
const texts = { type: 'array', items: text };
/** The answer; the lengths are in the prompt, because a schema for Claude cannot hold them. */
export const DRAFT_SCHEMA = {
  type: 'object',
  properties: {
    title: text,
    bullets: texts,
    description: text,
    keywords: texts,
    hsn: text,
    attributes: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: text, value: text },
        required: ['name', 'value'],
        additionalProperties: false,
      },
    },
  },
  required: ['title', 'bullets', 'description', 'keywords', 'hsn', 'attributes'],
  additionalProperties: false,
};

/** What the catalog knows, without prices, stock, costs or addresses: those do not belong in a listing text. */
export function productFacts(product: SellerProduct, skus: SellerSku[]): string {
  const each = (field: 'color' | 'size' | 'packSize') =>
    [...new Set(skus.flatMap(s => s[field] ?? []))].join(', ').slice(0, 400);
  const facts = {
    name: product.name,
    brand: product.brand,
    category: product.category,
    colours: each('color'),
    sizes: each('size'),
    packSizes: each('packSize'),
    material: product.material,
    care: product.care,
    weightGrams: product.weightG,
    lengthCm: product.lengthCm,
    widthCm: product.widthCm,
    heightCm: product.heightCm,
    countryOfOrigin: product.countryOfOrigin,
    shelfLifeDays: product.shelfLifeDays,
    hsn: product.hsn,
    presentTitle: product.title,
    presentBullets: product.bullets,
    presentKeywords: product.keywords,
    presentDescription: product.description,
  };
  return JSON.stringify(Object.fromEntries(Object.entries(facts).filter(([, value]) => value)), null, 1);
}

export function draftMessages(
  facts: string,
  marketplace: string,
  rules: ListingRules,
  language: DraftLanguage,
  notes: string,
): ChatMessage[] {
  return [
    {
      role: 'system',
      content: [
        'You write product listings for online marketplaces in India.',
        `Answer with one JSON object and nothing else: {"title": "", "bullets": [""], "description": "", "keywords": [""], "hsn": "", "attributes": [{"name": "", "value": ""}]}.`,
        WRITE_IN[language],
        'Keep the brand, model names, sizes, units and all numbers in Latin letters and digits (XL, 500 g, 32), exactly as given.',
        'Use only facts from the product details and the notes of the seller. Never invent a material, certificate, award, number, warranty, health effect or country. What you do not know, leave out.',
        'No price, discount, delivery promise, phone number, link, emoji, HTML or markdown.',
        `title: at most ${rules.titleMax} characters: brand, what it is, and the details buyers search for.`,
        `bullets: at most ${rules.bulletsMax}, each one line of at most 200 characters.`,
        `description: at most ${Math.min(rules.descriptionMax, 2000)} characters of plain text.`,
        'keywords: 5 to 15 search words of buyers, in small letters, each at most 40 characters.',
        'hsn: the Indian HSN code that fits, 4 to 8 digits, or "" when you are not sure.',
        'attributes: up to 15 details this kind of product usually needs on a marketplace, in English; value is "" when the product details do not say it.',
        ...(rules.bannedWords.length ? [`Never use these words: ${rules.bannedWords.join(', ')}.`] : []),
        UNTRUSTED_RULE,
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `Write the listing of this product for ${marketplace}.`,
        fence(facts, 'product-details'),
        ...(notes ? [`Notes of the seller:\n${notes}`] : []),
      ].join('\n'),
    },
  ];
}
