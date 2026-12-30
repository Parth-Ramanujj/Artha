import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useUnsavedWarning } from '../../../hooks/useUnsavedWarning';
import { useMt } from '../../../i18n/marketing';
import { LoadError } from '../../LoadError';
import { Modal } from '../../Modal';
import { useToast } from '../texts/useToast';
import { AiDraft } from '../assist/AiDraft';
import { ProductPhotos } from '../photos/ProductPhotos';
import { serverText } from '../texts/serverText';
import { FORM, formApi } from './form/api';
import {
  EMPTY,
  FIRST_ROW,
  changesOf,
  isDirty,
  keyOf,
  placeErrors,
  plainSku,
  savedTexts,
  type Draft,
} from './form/draft';
import { PROBLEM_LABEL, SECTION_HELP_LABEL, SECTION_LABEL } from './form/labels';
import type { FieldError, FormProduct, UpdateProduct } from './form/types';
import { ProductField } from './ProductField';
import { ProductHistory } from './ProductHistory';
import { ProductVariants } from './ProductVariants';
import './form/form.css';

export interface ProductFormProps {
  /** null: a new product. */
  productId: string | null;
  onClose: () => void;
}

type Section = keyof typeof SECTION_LABEL;
/** A field the API adds later shows up in the last section. */
const BASICS = ['name', 'brand', 'category', 'title', 'bullets', 'description', 'keywords'];
const TAX = ['hsn', 'gstRate', 'weightG', 'lengthCm', 'widthCm', 'heightCm', 'countryOfOrigin'];

/** Everything about one product: its texts, SKUs, prices, photos and history. */
export function ProductForm({ productId, onClose }: ProductFormProps) {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const formId = useId();
  const form = useRef<HTMLFormElement>(null);
  const photos = useRef<HTMLHeadingElement>(null);
  const [id, setId] = useState(productId); // a new product gets one with the first save, and stays open for its photos
  const [draft, setDraft] = useState<Draft>(() => (productId ? EMPTY : { ...EMPTY, added: [FIRST_ROW] }));
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [draftEdited, setDraftEdited] = useState(false); // the AI draft further down has its own save buttons

  const fieldList = useQuery({ queryKey: [...FORM, 'fields'], queryFn: formApi.fields, staleTime: Infinity });
  const stored = useQuery({
    queryKey: [...FORM, 'product', id],
    queryFn: () => formApi.get(id!),
    enabled: id !== null,
  });
  const categories = useQuery({ queryKey: [...FORM, 'categories'], queryFn: formApi.categories });
  const fields = fieldList.data?.items ?? [];
  const product = stored.data;
  const saved = savedTexts(fields, product);
  const textOf = (key: string) => draft.texts[key] ?? saved[key] ?? '';
  const dirty = isDirty(saved, draft, id === null);
  const archived = product?.status === 'archived';
  useUnsavedWarning(dirty || draftEdited);

  /** Shows this state of the product, without anything that was typed. */
  const show = (next: FormProduct) => {
    keep(next);
    setDraft(EMPTY);
    setMarks({});
  };
  const keep = (next: FormProduct) => {
    qc.setQueryData([...FORM, 'product', next.id], next);
    void qc.invalidateQueries({ queryKey: ['seller-hub'] });
  };
  const mark = (next: Record<string, string>) => {
    flushSync(() => setMarks(next));
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  };

  const save = useMutation({
    mutationFn: (body: UpdateProduct) =>
      id === null ? formApi.create({ fields: body.fields ?? {}, skus: body.addSkus ?? [] }) : formApi.update(id, body),
    onSuccess: next => {
      show(next);
      if (id !== null) {
        toast.success(mt('Saved'));
        if (!draftEdited && form.current) onClose(); // without the form: closed meanwhile, another window can be open
        return;
      }
      toast.success(mt('Saved'), mt('Now you can add photos.'));
      setId(next.id);
      photos.current?.focus();
    },
    onError: (e: Error & { errors?: FieldError[] }) => {
      const rows = new Map([
        ...(product?.skus ?? []).map(s => [s.sku, s.id] as const),
        ...draft.added.map(row => [plainSku(textOf(keyOf(row, 'sku'))), row] as const),
      ]);
      const errors = (e.errors ?? []).map(one => ({ ...one, message: serverText(mt, one.message) }));
      const { marks: next, rest } = placeErrors(errors, fields, rows);
      const found = Object.keys(next).length > 0;
      toast.error(
        mt('Could not save'),
        found ? [mt('Nothing was saved. Correct the marked fields and save again.'), ...rest].join(' ') : e.message,
      );
      mark(next);
    },
  });
  const setStatus = useMutation({
    mutationFn: () => (archived ? formApi.bringBack(id!) : formApi.archive(id!)),
    onSuccess: next => {
      toast.success(archived ? mt('The product is back in the catalog') : mt('The product is archived'));
      keep(next);
    },
    onError: e => toast.error(mt('Could not save'), e.message),
  });
  const remove = useMutation({
    mutationFn: () => formApi.remove(id!),
    onSuccess: () => {
      toast.success(mt('The product is deleted'));
      if (form.current) onClose();
      void qc.invalidateQueries({ queryKey: ['seller-hub'] });
    },
    onError: (e: Error & { status?: number }) => {
      if (e.status !== 409 || archived) toast.error(mt('Could not delete'), e.message);
      else if (window.confirm(`${serverText(mt, e.message)}\n\n${mt('Archive it now?')}`)) setStatus.mutate();
    },
  });
  const busy = save.isPending || setStatus.isPending || remove.isPending;

  const close = () => {
    if ((!dirty && !draftEdited) || window.confirm(mt('Close without saving? Your changes will be lost.'))) onClose();
  };
  const write = (key: string, text: string) => {
    if (save.isPending) return; // it would be lost: after the save the form shows what was saved, or closes
    setDraft(d => ({ ...d, texts: { ...d.texts, [key]: text } }));
    setMarks(m => ({ ...m, [key]: '' }));
  };
  const submit = () => {
    const { body, wrong } = changesOf(
      fields,
      saved,
      draft,
      (product?.skus ?? []).map(s => s.id),
    );
    const problems = Object.entries(wrong);
    if (problems.length) mark(Object.fromEntries(problems.map(([key, problem]) => [key, mt(PROBLEM_LABEL[problem])])));
    else save.mutate(body);
  };

  const section = (name: Section, keys: string[]) => (
    <section>
      <h3>{mt(SECTION_LABEL[name])}</h3>
      <p className="sh-muted">{mt(SECTION_HELP_LABEL[name])}</p>
      <div className="sh-fields">
        {keys.map(key => {
          const field = fields.find(f => f.key === key);
          return (
            field && (
              <ProductField
                key={key}
                field={field}
                text={textOf(key)}
                error={marks[key]}
                options={key === 'category' ? categories.data?.categories : undefined}
                onWrite={text => write(key, text)}
              />
            )
          );
        })}
      </div>
    </section>
  );
  const error = fieldList.error ?? stored.error;
  const ready = fieldList.data && (id === null || product);

  return (
    <Modal
      title={id === null ? mt('Add product') : (product?.name ?? mt('Product'))}
      onClose={close}
      closeLabel={mt('Close')}
      className="sh-modal is-wide sh-form-window"
      footer={
        <>
          {product && (
            <div className="sh-row sh-form-more">
              <button
                type="button"
                className="btn btn-secondary"
                aria-disabled={busy}
                onClick={() => !busy && setStatus.mutate()}
              >
                {archived ? mt('Bring back') : mt('Archive')}
              </button>
              <button
                type="button"
                className="btn btn-secondary"
                aria-disabled={busy}
                onClick={() => {
                  if (busy) return;
                  const question = mt('Delete this product for good? Its photos and its history are deleted too.');
                  if (window.confirm(question)) remove.mutate();
                }}
              >
                {remove.isPending ? mt('Deleting…') : mt('Delete')}
              </button>
            </div>
          )}
          <button type="button" className="btn btn-secondary" onClick={close}>
            {dirty ? mt('Cancel') : mt('Close')}
          </button>
          <button type="submit" form={formId} className="btn btn-primary" disabled={!dirty || busy}>
            {save.isPending ? mt('Saving…') : mt('Save')}
          </button>
        </>
      }
    >
      {!ready ? (
        error ? (
          <LoadError
            message={mt('Could not load the product: {{reason}}', { reason: serverText(mt, error.message) })}
            onRetry={() => [fieldList, stored].filter(q => q.error).forEach(q => void q.refetch())}
          />
        ) : (
          <p role="status">{mt('Loading…')}</p>
        )
      ) : (
        <>
          {archived && (
            <p className="sh-note is-warn">
              {mt('This product is archived: it is not in the catalog and not for sale. Bring it back to sell it.')}
            </p>
          )}
          <form
            id={formId}
            ref={form}
            className="sh-form"
            noValidate // the API checks the values, and its answers are shown at the fields
            onSubmit={e => {
              e.preventDefault();
              submit();
            }}
          >
            {section('basics', BASICS)}
            <ProductVariants
              fields={fields.filter(f => f.level === 'sku')}
              skus={product?.skus ?? []}
              draft={draft}
              textOf={textOf}
              marks={marks}
              onWrite={write}
              onRows={rows => {
                if (save.isPending) return;
                setDraft(d => {
                  const gone = d.added.filter(row => !rows.added.includes(row));
                  const texts = Object.entries(d.texts).filter(([key]) => !gone.some(row => key.startsWith(`${row}.`)));
                  return { ...rows, texts: Object.fromEntries(texts) };
                });
              }}
            />
            {section('tax', TAX)}
            {section(
              'other',
              fields.filter(f => f.level === 'product' && ![...BASICS, ...TAX].includes(f.key)).map(f => f.key),
            )}
          </form>
          <section>
            <h3 ref={photos} tabIndex={-1}>
              {mt('Photos')}
            </h3>
            {id === null ? (
              <p className="sh-muted">{mt('Save the product first. Then you can add its photos here.')}</p>
            ) : (
              <ProductPhotos productId={id} />
            )}
          </section>
          {id !== null && (
            <>
              <section>
                <h3>{mt('Write with AI')}</h3>
                <AiDraft
                  productId={id}
                  onApplied={() => void qc.invalidateQueries({ queryKey: ['seller-hub'] })}
                  onEdited={setDraftEdited}
                />
              </section>
              <section>
                <h3>{mt('History')}</h3>
                <ProductHistory
                  productId={id}
                  fields={fields}
                  dirty={dirty}
                  onRestored={next => {
                    show(next);
                    form.current?.querySelector('input')?.focus(); // up to the values that came back
                  }}
                />
              </section>
            </>
          )}
        </>
      )}
    </Modal>
  );
}
