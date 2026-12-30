import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useMt } from '../../../i18n/marketing';
import { DEFAULT_LISTING_RULES, type ListingRules } from '../../../types/sellerHub';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useHub } from '../hub';
import { PlatformSelect } from '../kit';
import { keysOf } from '../labels';
import { photosApi, refresh } from '../photos/api';
import { assistApi } from './api';
import { LANGUAGE_LABEL, PART_LABEL, USE_LABEL } from './labels';
import { bannedIn, savedForm, shownForm, sizeOf } from './text';
import type { DraftLanguage, DraftPart, ListingDraft } from './types';
import './assist.css';
import { serverText } from '../texts/serverText';

export interface AiDraftProps {
  productId: string;
  /** The marketplace whose limits the text must fit. Left out: the person chooses one. */
  platformId?: string;
  /** After a part of the draft was saved on the product. */
  onApplied?: () => void;
  /** Whether a part was changed by hand and is not saved. Pass a function that stays the same. */
  onEdited?: (edited: boolean) => void;
}

/** The most characters the catalog keeps; a marketplace can allow fewer. */
const CATALOG_MAX: Record<DraftPart, number> = { title: 200, bullets: 1500, description: 2000, keywords: 500, hsn: 8 };

type Texts = Record<DraftPart, string>;
interface Written {
  answer: ListingDraft;
  /** Whose limits it was written for: the choice above can change afterwards. */
  platformId: string;
  before: Texts;
}

/** A text for one product by the AI. Nothing is saved until the person presses the button of a part. */
export function AiDraft({ productId, platformId, onApplied, onEdited }: AiDraftProps) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const { platforms, platformName } = useHub();
  const [picked, setPicked] = useState(platforms[0]?.id ?? '');
  const [language, setLanguage] = useState<DraftLanguage>('en');
  const [notes, setNotes] = useState('');
  const [written, setWritten] = useState<Written | null>(null);
  const [texts, setTexts] = useState<Texts>({ title: '', bullets: '', description: '', keywords: '', hsn: '' });
  const target = platformId ?? picked;

  const status = useQuery({ queryKey: ['seller-hub', 'assist', 'status'], queryFn: assistApi.status });
  const ready = !!status.data?.ready;
  const productKey = ['seller-hub', 'catalog', 'texts', productId];
  const product = useQuery({ queryKey: productKey, queryFn: () => photosApi.product(productId), enabled: ready });

  const write = useMutation({
    mutationFn: () =>
      assistApi.draft({ productId, platformId: target, language, ...(notes.trim() && { notes: notes.trim() }) }),
    onSuccess: answer => {
      const before: Texts = {
        title: answer.title,
        bullets: answer.bullets.join('\n'),
        description: answer.description,
        keywords: answer.keywords.join(', '),
        hsn: answer.hsn?.code ?? '',
      };
      setTexts(before);
      setWritten({ answer, platformId: target, before });
    },
  });
  const apply = useMutation({
    mutationFn: (part: DraftPart) => assistApi.apply(productId, part, savedForm(part, texts[part])),
    onSuccess: () => {
      toast.success(mt('Saved'), mt('You can undo it in the history of the product.'));
      onApplied?.();
      void refresh(qc, 'listings', 'overview');
      return qc.invalidateQueries({ queryKey: ['seller-hub', 'catalog'] });
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });

  const now = product.data;
  const isSaved = (part: DraftPart) => savedForm(part, texts[part]) === (now?.[part] ?? '');
  const edited = !!written && !!now && keysOf(PART_LABEL).some(p => texts[p] !== written.before[p] && !isSaved(p));
  useEffect(() => onEdited?.(edited), [edited, onEdited]);

  if (status.data && !ready) return <p className="sh-note">{serverText(mt, status.data.message ?? '')}</p>;
  if (!now) {
    const failed = [status, product].find(q => q.error);
    return failed ? (
      <LoadError
        message={mt('Could not load the AI: {{reason}}', { reason: serverText(mt, failed.error!.message) })}
        onRetry={() => void failed.refetch()}
      />
    ) : (
      <p role="status">{mt('Loading…')}</p>
    );
  }

  const start = () => {
    if (!target || write.isPending) return;
    if (edited && !window.confirm(mt('Write a new draft? What you changed in this one will be lost.'))) return;
    write.mutate();
  };
  const rules: ListingRules = {
    ...DEFAULT_LISTING_RULES,
    ...platforms.find(p => p.id === written?.platformId)?.listingRules,
  };

  return (
    <div className="sh-assist">
      <p className="sh-muted">
        {mt('The AI gets the product details and your notes. Prices, stock and buyers are never sent to it.')}
      </p>
      <div className="sh-row">
        {!platformId && <PlatformSelect value={picked} onChange={setPicked} />}
        <select
          className="sh-select sh-inline"
          aria-label={mt('Language')}
          value={language}
          onChange={e => setLanguage(e.target.value as DraftLanguage)}
        >
          {keysOf(LANGUAGE_LABEL).map(id => (
            <option key={id} value={id}>
              {mt(LANGUAGE_LABEL[id])}
            </option>
          ))}
        </select>
      </div>
      <label>
        {mt('Notes for the AI (optional)')}
        <textarea
          className="input"
          rows={2}
          maxLength={1000}
          placeholder={mt('For example: who buys it, or what is special about it')}
          value={notes}
          onChange={e => setNotes(e.target.value)}
        />
      </label>
      <div className="sh-row">
        <button
          type="button"
          className="btn btn-primary sh-small"
          aria-disabled={!target || write.isPending} // `disabled` would take the keyboard focus away
          onClick={start}
        >
          <Sparkles size={14} aria-hidden="true" /> {written ? mt('Write a new draft') : mt('Write a draft')}
        </button>
        <span role="status" className="sh-muted">
          {write.isPending && mt('Writing… This can take a minute.')}
          {written &&
            !write.isPending &&
            mt('The draft for {{name}} is ready. Nothing is saved until you press the button of a part.', {
              name: platformName(written.platformId),
            })}
        </span>
      </div>
      {write.error && (
        <p className="sh-note is-warn" role="alert">
          {serverText(mt, write.error.message)}
        </p>
      )}
      {written && !write.isPending && (
        <>
          {written.answer.warnings.length > 0 && (
            <ul className="sh-note is-warn" aria-label={mt('Check in this draft')}>
              {written.answer.warnings.map(text => (
                <li key={text}>{serverText(mt, text)}</li>
              ))}
            </ul>
          )}
          {keysOf(PART_LABEL).map(part => (
            <Part
              key={part}
              part={part}
              now={shownForm(part, now[part])}
              text={texts[part]}
              onText={text => setTexts(old => ({ ...old, [part]: text }))}
              rules={rules}
              marketplace={platformName(written.platformId)}
              saved={isSaved(part)}
              saving={apply.isPending && apply.variables === part}
              busy={apply.isPending}
              onUse={() => apply.mutate(part)}
            />
          ))}
          {written.answer.attributes.length > 0 && (
            <section className="sh-assist-part">
              <h3>{mt('Details that marketplaces often ask for')}</h3>
              <p className="sh-muted">{mt('Only a hint. Fill them in on the product or in the seller panel.')}</p>
              <ul>
                {written.answer.attributes.map(a => (
                  <li key={a.name}>
                    {a.name}: {a.value ?? <em>{mt('not in your product details')}</em>}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}

function Part({
  part,
  now,
  text,
  onText,
  rules,
  marketplace,
  saved,
  saving,
  busy,
  onUse,
}: {
  part: DraftPart;
  now: string;
  text: string;
  onText: (text: string) => void;
  rules: ListingRules;
  marketplace: string;
  /** The product has exactly this text. */
  saved: boolean;
  saving: boolean;
  /** Any part is being saved. */
  busy: boolean;
  onUse: () => void;
}) {
  const mt = useMt();
  const id = useId();
  const size = sizeOf(part, text);
  const max =
    part === 'title' || part === 'description'
      ? Math.min(rules[`${part}Max`], CATALOG_MAX[part])
      : part === 'bullets'
        ? rules.bulletsMax
        : Infinity;
  const banned = part === 'hsn' ? [] : bannedIn(text, rules.bannedWords);
  const off = !savedForm(part, text) || saved || busy;
  const names = `${id}-name ${id}-draft`;
  const field = {
    className: 'input',
    maxLength: CATALOG_MAX[part],
    value: text,
  };

  return (
    <section className="sh-assist-part" aria-labelledby={`${id}-name`}>
      <h3 id={`${id}-name`}>{mt(PART_LABEL[part])}</h3>
      <div className="sh-fields">
        <div>
          <p className="sh-sub">{mt('On the product now')}</p>
          <p className="sh-text">{now || <span className="sh-muted">{mt('Nothing yet')}</span>}</p>
        </div>
        <div className="sh-assist-draft">
          <p className="sh-sub" id={`${id}-draft`}>
            {mt('Draft')}
          </p>
          {part === 'hsn' ? (
            <input
              {...field}
              aria-labelledby={names}
              inputMode="numeric"
              onChange={e => onText(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && e.preventDefault()} // not the form around it
            />
          ) : (
            <textarea
              {...field}
              aria-labelledby={names}
              rows={{ title: 3, bullets: 6, description: 8, keywords: 3 }[part]}
              onChange={e => onText(e.target.value)}
            />
          )}
          {(part === 'title' || part === 'description') && (
            <span className="sh-muted">{mt('{{count}} of {{max}} characters', { count: size, max })}</span>
          )}
          {part === 'bullets' && (
            <span className="sh-muted">
              {mt('{{count}} of {{max}} points, one on each line', { count: size, max })}
            </span>
          )}
          {part === 'keywords' && (
            <span className="sh-muted">
              {mt('Keywords: {{count}}. Put a comma between them. 5 to 15 is good.', { count: size })}
            </span>
          )}
          {part === 'hsn' && (
            <span className="sh-muted">
              {mt(
                'Check this code before you use it: on the bill of your supplier, with your accountant, or with the HSN search on the GST portal. A wrong code means the wrong GST.',
              )}
            </span>
          )}
          {size > max && (
            <p className="sh-note is-warn">{mt('Too long for {{name}}. Make it shorter.', { name: marketplace })}</p>
          )}
          {banned.length > 0 && (
            <p className="sh-note is-warn">
              {mt('{{name}} does not allow: {{words}}. Take it out first.', {
                name: marketplace,
                words: banned.join(', '),
              })}
            </p>
          )}
          <div className="sh-row">
            <button
              type="button"
              className="btn btn-secondary sh-small"
              aria-disabled={off}
              onClick={() => !off && onUse()}
            >
              {saving ? mt('Saving…') : mt(USE_LABEL[part])}
            </button>
            {saved && text && <span className="sh-chip is-ready">{mt('On the product')}</span>}
          </div>
        </div>
      </div>
    </section>
  );
}
