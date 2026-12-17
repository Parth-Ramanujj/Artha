import type { Mt } from '../../i18n/plainMt';
import type { ContentLanguage } from '../../types/socialAutomation';

export const contentLanguages = (mt: Mt): { value: ContentLanguage; label: string }[] => [
  { value: 'gu-latn', label: mt('Gujarati (English letters)') },
  { value: 'gu', label: mt('Gujarati (ગુજરાતી)') },
  { value: 'hi', label: mt('Hindi (हिंदी)') },
  { value: 'en', label: mt('English') },
];
