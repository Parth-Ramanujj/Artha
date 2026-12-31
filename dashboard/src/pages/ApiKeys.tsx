import { useState, useEffect, useMemo } from 'react';
import { Trans, useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  createColumnHelper,
  type VisibilityState,
} from '@tanstack/react-table';
import {
  Plus,
  Copy,
  RefreshCw,
  Trash2,
  Eye,
  EyeOff,
  Loader2,
  Check,
  KeyRound,
  AlertTriangle,
  AlertCircle,
  Download,
  Upload,
} from 'lucide-react';
import { businessApi, apiKeyApi, trialApi, type ApiKey, type AllCredentialsExport } from '../services/api';
import { canOpenPage } from '../utils/features';
import { EXPIRY_UNITS, expiresAtFrom, type ExpiryUnit } from '../utils/expiry';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import {
  useApiKeysQuery,
  useCreateApiKeyMutation,
  useDeleteApiKeyMutation,
  useRevokeApiKeyMutation,
} from '../hooks/queries';
import { PageHeader } from '../components/PageHeader';
import { Modal } from '../components/Modal';
import { PagePicker } from '../components/PagePicker';
import { allNavItems } from '../components/navItems';
import { CredentialsExportModal } from '../components/CredentialsExportModal';
import { useToast } from '../components/Toast';
import type { UserRole } from '../types/role';
import { copyToClipboard } from '../utils/clipboard';
import './ApiKeys.css';

const roleNames = ['admin', 'operator', 'viewer'] as const;
/** The key gets a new empty workspace that closes when the key ends: nobody else's data can be in it. */
const TRIAL = 'trial';
/** A key without a business of its own reaches the numbers and messages of every business. */
const PLATFORM = 'platform';
const emptyKey = {
  name: '',
  role: 'operator',
  businessId: TRIAL,
  expiryAmount: '30',
  expiryUnit: 'days' as ExpiryUnit,
  pages: [] as string[],
  /** The person will see what is already in the chosen workspace: said out loud, never by accident. */
  sharesData: false,
};

function useWindowSize() {
  const [width, setWidth] = useState(window.innerWidth);
  useEffect(() => {
    const handleResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);
  return width;
}

const columnHelper = createColumnHelper<ApiKey>();

export function ApiKeys() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  useDocumentTitle(t('apiKeys.title'));
  const { data: apiKeys = [], isLoading: loading, isError: apiKeysError } = useApiKeysQuery();
  const createMutation = useCreateApiKeyMutation();
  const deleteMutation = useDeleteApiKeyMutation();
  const revokeMutation = useRevokeApiKeyMutation();
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());
  const [showModal, setShowModal] = useState(false);
  const [newKey, setNewKey] = useState(emptyKey);
  const { data: businesses = [] } = useQuery({
    queryKey: ['businesses'],
    queryFn: businessApi.list,
    staleTime: 30_000,
  });
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [trial, setTrial] = useState<{ workspace: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<{ type: 'delete' | 'revoke'; id: string; name: string } | null>(
    null,
  );
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportData, setExportData] = useState<AllCredentialsExport | null>(null);
  const [isExporting, setIsExporting] = useState(false);

  const handleOpenExportModal = async () => {
    try {
      setIsExporting(true);
      const data = await apiKeyApi.exportAll();
      setExportData(data);
      setShowExportModal(true);
    } catch (err) {
      console.error('Failed to export credentials:', err);
      toast.error('Export Failed', err instanceof Error ? err.message : 'Could not export credentials');
    } finally {
      setIsExporting(false);
    }
  };

  const [isImporting, setIsImporting] = useState(false);

  // Restores social accounts, integrations and AI keys from a file saved with "Extract All Credentials".
  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      setIsImporting(true);
      const r = await apiKeyApi.importAll(JSON.parse(await file.text()) as AllCredentialsExport);
      toast.success(
        'Credentials restored',
        `${r.socialAccounts} social accounts, ${r.integrations} integrations, ${r.aiSecrets.length} AI keys` +
          (r.envOnly.length ? `. Set these in Render env: ${r.envOnly.join(', ')}` : '') +
          (r.skipped.length ? `. Skipped: ${r.skipped.join('; ')}` : ''),
      );
    } catch (err) {
      toast.error('Restore Failed', err instanceof Error ? err.message : 'Could not read that file');
    } finally {
      setIsImporting(false);
    }
  };

  const windowWidth = useWindowSize();
  const isMobile = windowWidth < 768;
  const isSmall = windowWidth < 640;
  const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});

  useEffect(() => {
    setColumnVisibility({ key: !isSmall, lastUsed: !isMobile });
  }, [isMobile, isSmall]);

  const expiryValid = expiresAtFrom(newKey.expiryAmount, newKey.expiryUnit) !== null;
  const isTrial = newKey.businessId === TRIAL;
  const keyBusinessId = isTrial || newKey.businessId === PLATFORM ? '' : newKey.businessId;
  const sharedWorkspace = businesses.find(b => b.id === keyBusinessId)?.name;
  // A key for somebody else always carries its pages.
  const limited = newKey.businessId !== PLATFORM;
  const pages = newKey.pages.filter(p => canOpenPage(p, newKey.role as UserRole, null));
  const canCreate =
    newKey.name.trim().length >= 3 &&
    expiryValid &&
    (!limited || pages.length > 0) &&
    (!keyBusinessId || newKey.sharesData);

  const handleCreate = async () => {
    // Computed at click time, so "5 minutes" means five minutes from creation, not from opening the form.
    const expiresAt = expiresAtFrom(newKey.expiryAmount, newKey.expiryUnit);
    if (!canCreate || expiresAt === null) return;
    try {
      if (isTrial) {
        if (!expiresAt) return;
        const started = await trialApi.start({ name: newKey.name, role: newKey.role, pages, expiresAt });
        setTrial(started);
        setCreatedKey(started.apiKey);
        setNewKey(emptyKey);
        await queryClient.invalidateQueries();
        return;
      }
      const created = await createMutation.mutateAsync({
        name: newKey.name,
        role: newKey.role,
        ...(keyBusinessId && { businessId: keyBusinessId }),
        ...(limited && { allowedFeatures: pages }),
        ...(expiresAt && { expiresAt }),
      });
      setCreatedKey(created.apiKey || null);
      setNewKey(emptyKey);
    } catch (err) {
      console.error('Failed to create:', err);
      toast.error(t('apiKeys.createBtn'), err instanceof Error ? err.message : t('common.unknownError'));
    }
  };

  const handleRevoke = async (id: string) => {
    try {
      await revokeMutation.mutateAsync(id);
    } catch (err) {
      console.error('Failed to revoke:', err);
      toast.error(t('apiKeys.actions.revoke'), err instanceof Error ? err.message : t('common.unknownError'));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteMutation.mutateAsync(id);
    } catch (err) {
      console.error('Failed to delete:', err);
      toast.error(t('apiKeys.actions.delete'), err instanceof Error ? err.message : t('common.unknownError'));
    }
  };

  const confirmAndExecute = () => {
    if (!confirmAction) return;
    if (confirmAction.type === 'delete') handleDelete(confirmAction.id);
    else handleRevoke(confirmAction.id);
    setConfirmAction(null);
  };

  const toggleKeyVisibility = (id: string) => {
    setVisibleKeys(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopy = async (text: string, id: string) => {
    if (await copyToClipboard(text)) {
      setCopied(id);
      setTimeout(() => setCopied(null), 2000);
    }
  };

  const columns = useMemo(
    () => [
      columnHelper.accessor('name', {
        header: () => t('apiKeys.columns.name'),
        cell: info => <span className="name-cell">{info.getValue()}</span>,
      }),
      columnHelper.accessor('keyPrefix', {
        id: 'key',
        header: () => t('apiKeys.columns.key'),
        cell: info => {
          const apiKey = info.row.original;
          return (
            <span className="key-cell">
              <code>{visibleKeys.has(apiKey.id) ? apiKey.keyPrefix + '...' : apiKey.keyPrefix + '****'}</code>
              <button
                className="icon-btn-sm"
                onClick={() => toggleKeyVisibility(apiKey.id)}
                aria-label={visibleKeys.has(apiKey.id) ? t('common.hideApiKey') : t('common.showApiKey')}
              >
                {visibleKeys.has(apiKey.id) ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </span>
          );
        },
      }),
      columnHelper.accessor('role', {
        header: () => t('apiKeys.columns.role'),
        cell: info => <span className="permission-badge">{info.getValue()}</span>,
      }),
      columnHelper.display({
        id: 'access',
        header: () => t('apiKeys.columns.access'),
        cell: info => {
          const apiKey = info.row.original;
          const expired = !!apiKey.expiresAt && new Date(apiKey.expiresAt) < new Date();
          const business = businesses.find(b => b.id === apiKey.businessId)?.name ?? apiKey.businessId;
          return (
            <span className="access-cell">
              <span>{apiKey.businessId ? business : t('apiKeys.access.platform')}</span>
              <small>
                {apiKey.allowedFeatures == null
                  ? t('apiKeys.access.allFeatures')
                  : apiKey.allowedFeatures.some(f => f.startsWith('/'))
                    ? apiKey.allowedFeatures.map(f => t(`nav.${allNavItems.find(i => i.to === f)?.key}`)).join(', ')
                    : t('apiKeys.access.featureCount', { count: apiKey.allowedFeatures.length })}
                {' · '}
                {apiKey.expiresAt
                  ? t(expired ? 'apiKeys.access.expired' : 'apiKeys.access.expires', {
                      // Time too: keys can now live for minutes or hours.
                      date: new Date(apiKey.expiresAt).toLocaleString(),
                    })
                  : t('apiKeys.access.noExpiry')}
              </small>
            </span>
          );
        },
      }),
      columnHelper.accessor('isActive', {
        header: () => t('apiKeys.columns.status'),
        cell: info => (
          <span className={`status-badge ${info.getValue() ? 'active' : 'inactive'}`}>
            {info.getValue() ? t('apiKeys.statuses.active') : t('apiKeys.statuses.revoked')}
          </span>
        ),
      }),
      columnHelper.accessor('lastUsedAt', {
        id: 'lastUsed',
        header: () => t('apiKeys.columns.lastUsed'),
        cell: info => (
          <span className="last-used">
            {info.getValue() ? new Date(info.getValue()!).toLocaleDateString() : t('common.never')}
          </span>
        ),
      }),
      columnHelper.display({
        id: 'actions',
        header: () => t('apiKeys.columns.actions'),
        cell: info => {
          const apiKey = info.row.original;
          return (
            <span className="actions-cell">
              {/* No per-row copy: the full key only exists once (post-creation modal); the row
                  only has the prefix, so a copy button here could only copy a useless fragment. */}
              {apiKey.isActive && (
                <button
                  className="icon-btn"
                  onClick={() => setConfirmAction({ type: 'revoke', id: apiKey.id, name: apiKey.name })}
                  title={t('apiKeys.actions.revoke')}
                >
                  <RefreshCw size={16} />
                </button>
              )}
              <button
                className="icon-btn danger"
                onClick={() => setConfirmAction({ type: 'delete', id: apiKey.id, name: apiKey.name })}
                title={t('apiKeys.actions.delete')}
              >
                <Trash2 size={16} />
              </button>
            </span>
          );
        },
      }),
    ],
    [visibleKeys, t, businesses],
  );

  const table = useReactTable({
    data: apiKeys,
    columns,
    state: { columnVisibility },
    onColumnVisibilityChange: setColumnVisibility,
    getCoreRowModel: getCoreRowModel(),
  });

  if (loading) {
    return (
      <div
        className="api-keys-page"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '400px' }}
      >
        <Loader2 className="animate-spin" size={32} />
      </div>
    );
  }

  return (
    <div className="api-keys-page">
      <PageHeader
        title={t('apiKeys.title')}
        subtitle={t('apiKeys.subtitle')}
        actions={
          <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              className="btn-secondary"
              onClick={handleOpenExportModal}
              disabled={isExporting}
              title="Extract all API keys, WhatsApp credentials, AI keys, and connected accounts"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.5rem',
                backgroundColor: 'var(--surface-hover, #232730)',
                color: '#fff',
                border: '1px solid var(--border-color, #374151)',
                padding: '0.5rem 0.85rem',
                borderRadius: '0.375rem',
                cursor: 'pointer',
                fontWeight: 500,
                fontSize: '0.875rem',
              }}
            >
              {isExporting ? <Loader2 size={16} className="animate-spin" /> : <Download size={16} />}
              Extract All Credentials
            </button>
            <label
              className="btn-secondary"
              title="Upload a file saved with Extract All Credentials to restore social accounts, integrations and AI keys"
              style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
            >
              {isImporting ? <Loader2 size={16} className="animate-spin" /> : <Upload size={16} />}
              Restore from Export
              <input
                aria-label="Restore from Export"
                type="file"
                accept="application/json,.json"
                onChange={handleImportFile}
                disabled={isImporting}
                style={{ display: 'none' }}
              />
            </label>
            <button className="btn-primary" onClick={() => setShowModal(true)}>
              <Plus size={18} />
              {t('apiKeys.createBtn')}
            </button>
          </div>
        }
      />

      {apiKeysError && (
        <div className="error-banner" role="alert">
          <AlertCircle size={20} />
          <span className="error-banner-text">{t('dashboard.loadError')}</span>
        </div>
      )}

      {showModal && (
        <Modal
          open
          onClose={() => {
            setShowModal(false);
            setCreatedKey(null);
            setTrial(null);
          }}
          title={createdKey ? t('apiKeys.createdTitle') : t('apiKeys.modalTitle')}
          closeLabel={t('common.close')}
          footer={
            !createdKey ? (
              <>
                <button className="btn-secondary" onClick={() => setShowModal(false)}>
                  {t('common.cancel')}
                </button>
                <button
                  className="btn-primary"
                  onClick={handleCreate}
                  disabled={createMutation.isPending || !canCreate}
                >
                  {createMutation.isPending ? <Loader2 className="animate-spin" size={16} /> : t('common.create')}
                </button>
              </>
            ) : undefined
          }
        >
          {createdKey ? (
            <div>
              <p style={{ marginBottom: '1rem', color: 'var(--text-muted)' }}>{t('apiKeys.createdHint')}</p>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                <code
                  style={{
                    flex: 1,
                    padding: '0.75rem',
                    background: 'var(--bg-secondary)',
                    borderRadius: '6px',
                    wordBreak: 'break-all',
                  }}
                >
                  {createdKey}
                </code>
                <button className="btn-primary" onClick={() => void handleCopy(createdKey, 'modal')}>
                  {copied === 'modal' ? <Check size={16} /> : <Copy size={16} />}
                </button>
              </div>
              {trial && (
                <>
                  <p style={{ marginTop: '1rem' }}>
                    {t('apiKeys.access.trialLogin', {
                      url: window.location.origin,
                      date: new Date(trial.expiresAt).toLocaleString(),
                    })}
                  </p>
                  <p className="trial-note">
                    {t('apiKeys.access.trialKeep', { workspace: trial.workspace, page: t('nav.workspaces') })}
                  </p>
                </>
              )}
            </div>
          ) : (
            <>
              <label>{t('common.name')}</label>
              <input
                aria-label={t('common.name')}
                type="text"
                placeholder={t('apiKeys.namePlaceholder')}
                value={newKey.name}
                onChange={e => setNewKey({ ...newKey, name: e.target.value })}
              />
              <label>{t('common.role')}</label>
              <select
                aria-label={t('common.role')}
                value={newKey.role}
                onChange={e =>
                  setNewKey({
                    ...newKey,
                    role: e.target.value,
                    businessId: e.target.value === 'admin' ? PLATFORM : newKey.businessId,
                  })
                }
              >
                {roleNames
                  // Customer keys are never admin: admin routes are server-wide (the API refuses it too).
                  .filter(r => r !== 'admin' || newKey.businessId === PLATFORM)
                  .map(r => (
                    <option key={r} value={r}>
                      {t(`apiKeys.roles.${r}`)}
                    </option>
                  ))}
              </select>
              <label htmlFor="apiKeyBusiness">{t('apiKeys.access.business')}</label>
              <select
                id="apiKeyBusiness"
                value={newKey.businessId}
                onChange={e =>
                  setNewKey({
                    ...newKey,
                    businessId: e.target.value,
                    sharesData: false,
                    role: e.target.value !== PLATFORM && newKey.role === 'admin' ? 'operator' : newKey.role,
                    expiryUnit: e.target.value === TRIAL && newKey.expiryUnit === 'never' ? 'days' : newKey.expiryUnit,
                  })
                }
              >
                <option value={TRIAL}>{t('apiKeys.access.newWorkspace')}</option>
                <optgroup label={t('apiKeys.access.existing')}>
                  {businesses.map(b => (
                    <option key={b.id} value={b.id} disabled={!b.isActive}>
                      {b.name}
                    </option>
                  ))}
                </optgroup>
                <option value={PLATFORM}>{t('apiKeys.access.platform')}</option>
              </select>
              {isTrial && <span className="trial-note">{t('apiKeys.access.newWorkspaceHint')}</span>}
              {newKey.businessId === PLATFORM && newKey.role !== 'admin' && (
                <span className="expiry-error" role="alert">
                  {t('apiKeys.access.platformWarning', { fresh: t('apiKeys.access.newWorkspace') })}
                </span>
              )}
              {keyBusinessId && (
                <>
                  <span className="expiry-error" role="alert">
                    {t('apiKeys.access.existingWarning', {
                      name: sharedWorkspace,
                      fresh: t('apiKeys.access.newWorkspace'),
                    })}
                  </span>
                  <label className="feature-option">
                    <input
                      type="checkbox"
                      checked={newKey.sharesData}
                      onChange={e => setNewKey({ ...newKey, sharesData: e.target.checked })}
                    />
                    {t('apiKeys.access.existingConfirm', { name: sharedWorkspace })}
                  </label>
                </>
              )}
              <label htmlFor="apiKeyExpiryAmount">{t('apiKeys.access.validity')}</label>
              <div className="expiry-row">
                {newKey.expiryUnit !== 'never' && (
                  <input
                    id="apiKeyExpiryAmount"
                    type="number"
                    min={1}
                    step={1}
                    value={newKey.expiryAmount}
                    onChange={e => setNewKey({ ...newKey, expiryAmount: e.target.value })}
                    aria-invalid={!expiryValid}
                  />
                )}
                <select
                  aria-label={t('apiKeys.access.validityUnit')}
                  value={newKey.expiryUnit}
                  onChange={e => setNewKey({ ...newKey, expiryUnit: e.target.value as ExpiryUnit })}
                >
                  {EXPIRY_UNITS.filter(u => !(isTrial && u === 'never')).map(u => (
                    <option key={u} value={u}>
                      {t(`apiKeys.access.units.${u}`)}
                    </option>
                  ))}
                </select>
              </div>
              {!expiryValid && <span className="expiry-error">{t('apiKeys.access.validityInvalid')}</span>}
              {limited && (
                <PagePicker
                  role={newKey.role as UserRole}
                  value={pages}
                  onChange={next => setNewKey({ ...newKey, pages: next })}
                />
              )}
            </>
          )}
        </Modal>
      )}

      <div className="api-keys-content">
        <div className="keys-table-container">
          {apiKeys.length === 0 ? (
            <div className="empty-table-state">
              <KeyRound size={48} strokeWidth={1} />
              <h3>{t('apiKeys.empty.title')}</h3>
              <p>{t('apiKeys.empty.description')}</p>
            </div>
          ) : (
            <table className="keys-table">
              <thead>
                {table.getHeaderGroups().map(headerGroup => (
                  <tr key={headerGroup.id} className="table-row header">
                    {headerGroup.headers.map(header => (
                      <th key={header.id}>
                        {header.isPlaceholder ? null : flexRender(header.column.columnDef.header, header.getContext())}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map(row => (
                  <tr key={row.id} className="table-row">
                    {row.getVisibleCells().map(cell => (
                      <td key={cell.id}>{flexRender(cell.column.columnDef.cell, cell.getContext())}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="permissions-reference">
          <h3>{t('apiKeys.rolesTitle')}</h3>
          <div className="permissions-list">
            {roleNames.map(r => (
              <div key={r} className="perm-item">
                <code>{r}</code>
                <span>{t(`apiKeys.roleDescriptions.${r}`)}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {confirmAction && (
        <Modal
          open
          onClose={() => setConfirmAction(null)}
          title={confirmAction.type === 'delete' ? t('apiKeys.confirm.deleteTitle') : t('apiKeys.confirm.revokeTitle')}
          className="confirm-modal"
          closeLabel={t('common.close')}
          footer={
            <>
              <button className="btn-secondary" onClick={() => setConfirmAction(null)}>
                {t('common.cancel')}
              </button>
              <button className="btn-danger" onClick={confirmAndExecute}>
                {confirmAction.type === 'delete' ? t('apiKeys.confirm.delete') : t('apiKeys.confirm.revoke')}
              </button>
            </>
          }
        >
          <div className="confirm-icon-wrapper">
            <AlertTriangle size={48} className="confirm-warning-icon" />
          </div>
          <p className="confirm-message">
            <Trans
              i18nKey={
                confirmAction.type === 'delete' ? 'apiKeys.confirm.deleteMessage' : 'apiKeys.confirm.revokeMessage'
              }
              values={{ name: confirmAction.name }}
              components={{ strong: <strong /> }}
            />
          </p>
        </Modal>
      )}

      {showExportModal && exportData && (
        <CredentialsExportModal open={showExportModal} onClose={() => setShowExportModal(false)} data={exportData} />
      )}
    </div>
  );
}
