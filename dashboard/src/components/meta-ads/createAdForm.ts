import type { CreateAdCampaignInput } from '../../types/metaAds';

export interface AdForm {
  name: string;
  goal: 'whatsapp' | 'website';
  websiteUrl: string;
  callToAction: NonNullable<CreateAdCampaignInput['callToAction']>;
  dailyBudget: string;
  startDate: string;
  endDate: string;
  cities: Array<{ key: string; name: string }>;
  radiusKm: number;
  ageMin: number;
  ageMax: number;
  gender: 'all' | 'male' | 'female';
  placements: NonNullable<CreateAdCampaignInput['placements']>;
  specialAdCategory: NonNullable<CreateAdCampaignInput['specialAdCategory']>;
  primaryText: string;
  headline: string;
  imageBase64: string;
  imageName: string;
}

export const EMPTY_AD_FORM: AdForm = {
  name: '',
  goal: 'whatsapp',
  websiteUrl: '',
  callToAction: 'LEARN_MORE',
  dailyBudget: '300',
  startDate: '',
  endDate: '',
  cities: [],
  radiusKm: 25,
  ageMin: 18,
  ageMax: 65,
  gender: 'all',
  placements: 'automatic',
  specialAdCategory: 'NONE',
  primaryText: '',
  headline: '',
  imageBase64: '',
  imageName: '',
};

export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Checks the form and turns it into the API body. Returns a plain-language error instead when something is missing. */
export function toCreateInput(f: AdForm): { input: CreateAdCampaignInput } | { error: string } {
  const budget = Number(f.dailyBudget.replace(/,/g, ''));
  if (!f.name.trim()) return { error: 'Give the campaign a name (only you see it).' };
  if (!Number.isFinite(budget) || budget <= 0)
    return { error: 'Enter a daily budget greater than 0, for example 300.' };
  if (f.goal === 'website' && !/^https:\/\/\S+$/i.test(f.websiteUrl.trim())) {
    return { error: 'Enter the website link starting with https://' };
  }
  if (f.ageMin > f.ageMax) return { error: 'Minimum age must be lower than maximum age.' };
  if (f.startDate && f.endDate && f.endDate <= f.startDate) return { error: 'End date must be after the start date.' };
  if (!f.primaryText.trim()) return { error: 'Write the ad text people will read.' };
  if (!f.headline.trim()) return { error: 'Write a short headline.' };
  if (!f.imageBase64) return { error: 'Choose an image (JPG or PNG).' };

  return {
    input: {
      name: f.name.trim(),
      goal: f.goal,
      ...(f.goal === 'website' ? { websiteUrl: f.websiteUrl.trim(), callToAction: f.callToAction } : {}),
      dailyBudget: Math.round(budget * 100) / 100,
      // Dates are whole days in the browser's time zone.
      ...(f.startDate ? { startTime: new Date(`${f.startDate}T00:00:00`).toISOString() } : {}),
      ...(f.endDate ? { endTime: new Date(`${f.endDate}T23:59:00`).toISOString() } : {}),
      ...(f.cities.length
        ? { cities: f.cities.map(c => ({ key: c.key, name: c.name, radiusKm: f.radiusKm })) }
        : { countries: ['IN'] }),
      ageMin: f.ageMin,
      ageMax: f.ageMax,
      gender: f.gender,
      placements: f.placements,
      specialAdCategory: f.specialAdCategory,
      primaryText: f.primaryText.trim(),
      headline: f.headline.trim(),
      imageBase64: f.imageBase64,
    },
  };
}
