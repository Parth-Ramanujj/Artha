import { useState } from 'react';
import { useMt } from '../../i18n/marketing';
import { MAX_IMAGE_BYTES, type AdForm } from './createAdForm';

interface Props {
  form: AdForm;
  set: (patch: Partial<AdForm>) => void;
}

/** Ad text, headline, button and image. */
export function AdContentFields({ form: f, set }: Props) {
  const mt = useMt();
  const [preview, setPreview] = useState<string>('');
  const [imageError, setImageError] = useState<string | null>(null);

  const pickImage = (file: File | undefined) => {
    setImageError(null);
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) return setImageError(mt('Use a JPG or PNG image.'));
    if (file.size > MAX_IMAGE_BYTES) return setImageError(mt('Image is bigger than 8 MB. Use a smaller one.'));
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      setPreview(dataUrl);
      set({ imageBase64: dataUrl.slice(dataUrl.indexOf(',') + 1), imageName: file.name });
    };
    reader.onerror = () => setImageError(mt('Could not read that file.'));
    reader.readAsDataURL(file);
  };

  return (
    <fieldset>
      <legend>{mt('4. The ad')}</legend>
      <label>
        {mt('Ad text')}
        <textarea
          className="input"
          rows={4}
          maxLength={2000}
          value={f.primaryText}
          onChange={e => set({ primaryText: e.target.value })}
          placeholder={mt(
            'Looking for a trusted insurance advisor near you? Chat with us on WhatsApp for a free quote.',
          )}
        />
      </label>
      <label>
        {mt('Headline (short, bold)')}
        <input
          className="input"
          maxLength={255}
          value={f.headline}
          onChange={e => set({ headline: e.target.value })}
          placeholder={mt('Free insurance quote')}
        />
      </label>
      {f.goal === 'website' && (
        <label>
          {mt('Button')}
          <select
            className="input"
            value={f.callToAction}
            onChange={e => set({ callToAction: e.target.value as AdForm['callToAction'] })}
          >
            <option value="LEARN_MORE">{mt('Learn more')}</option>
            <option value="SIGN_UP">{mt('Sign up')}</option>
            <option value="APPLY_NOW">{mt('Apply now')}</option>
            <option value="GET_QUOTE">{mt('Get quote')}</option>
            <option value="CONTACT_US">{mt('Contact us')}</option>
          </select>
        </label>
      )}
      {f.goal === 'whatsapp' && <p className="sa-help">{mt('The button will say "Send WhatsApp message".')}</p>}
      <label>
        {mt('Image (JPG or PNG, square 1080×1080 works everywhere)')}
        <input
          className="input"
          type="file"
          accept="image/jpeg,image/png"
          onChange={e => pickImage(e.target.files?.[0])}
        />
      </label>
      {imageError && (
        <p className="sa-error" role="alert">
          {imageError}
        </p>
      )}
      {f.imageBase64 && preview && (
        <img
          src={preview}
          alt={mt('Ad image preview: {{name}}', { name: f.imageName })}
          style={{ maxWidth: 220, borderRadius: 8 }}
        />
      )}
    </fieldset>
  );
}
