import { useState } from 'react';
import { MAX_IMAGE_BYTES, type AdForm } from './createAdForm';

interface Props {
  form: AdForm;
  set: (patch: Partial<AdForm>) => void;
}

/** Ad text, headline, button and image. */
export function AdContentFields({ form: f, set }: Props) {
  const [preview, setPreview] = useState<string>('');
  const [imageError, setImageError] = useState<string | null>(null);

  const pickImage = (file: File | undefined) => {
    setImageError(null);
    if (!file) return;
    if (!['image/jpeg', 'image/png'].includes(file.type)) return setImageError('Use a JPG or PNG image.');
    if (file.size > MAX_IMAGE_BYTES) return setImageError('Image is bigger than 8 MB. Use a smaller one.');
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result);
      setPreview(dataUrl);
      set({ imageBase64: dataUrl.slice(dataUrl.indexOf(',') + 1), imageName: file.name });
    };
    reader.onerror = () => setImageError('Could not read that file.');
    reader.readAsDataURL(file);
  };

  return (
    <fieldset>
      <legend>4. The ad</legend>
      <label>
        Ad text
        <textarea
          className="input"
          rows={4}
          maxLength={2000}
          value={f.primaryText}
          onChange={e => set({ primaryText: e.target.value })}
          placeholder="Looking for a trusted insurance advisor near you? Chat with us on WhatsApp for a free quote."
        />
      </label>
      <label>
        Headline (short, bold)
        <input
          className="input"
          maxLength={255}
          value={f.headline}
          onChange={e => set({ headline: e.target.value })}
          placeholder="Free insurance quote"
        />
      </label>
      {f.goal === 'website' && (
        <label>
          Button
          <select
            className="input"
            value={f.callToAction}
            onChange={e => set({ callToAction: e.target.value as AdForm['callToAction'] })}
          >
            <option value="LEARN_MORE">Learn more</option>
            <option value="SIGN_UP">Sign up</option>
            <option value="APPLY_NOW">Apply now</option>
            <option value="GET_QUOTE">Get quote</option>
            <option value="CONTACT_US">Contact us</option>
          </select>
        </label>
      )}
      {f.goal === 'whatsapp' && <p className="sa-help">The button will say &quot;Send WhatsApp message&quot;.</p>}
      <label>
        Image (JPG or PNG, square 1080×1080 works everywhere)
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
        <img src={preview} alt={`Ad image preview: ${f.imageName}`} style={{ maxWidth: 220, borderRadius: 8 }} />
      )}
    </fieldset>
  );
}
