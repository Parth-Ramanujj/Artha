import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Search, Filter, Loader2, FileText, AlertCircle } from 'lucide-react';
import type { AuditLog } from '../services/api';
import { auditApi } from '../services/api';
import { useDocumentTitle } from '../hooks/useDocumentTitle';
import { useLogsQuery } from '../hooks/queries';
import { PageHeader } from '../components/PageHeader';
import { CustomSelect } from '../components/CustomSelect';
import { pageWindow } from '../utils/pageWindow';
import { fetchAllPages } from '../utils/fetchAllPages';
import { escapeCsvCell } from '../utils/csv';
import { sellerChangeText } from '../utils/sellerChange';
import './Logs.css';

/** One readable line: the API call and its result, or the server message and where it came from. */
function auditDetails(log: AuditLog): string {
  if (log.action === 'api_request')
    return `${log.method ?? ''} ${log.path ?? ''} → ${log.statusCode ?? ''}${log.errorMessage ? ` · ${log.errorMessage}` : ''}`;
  if (log.action === 'seller_data_changed') return sellerChangeText(log.metadata);
  if (log.action === 'system_log') return `[${log.path ?? 'server'}] ${log.errorMessage ?? ''}`;
  return [log.method, log.path, log.errorMessage].filter(Boolean).join(' ');
}

export function Logs() {
  const { t } = useTranslation();
  useDocumentTitle(t('logs.title'));
  const [searchQuery, setSearchQuery] = useState('');
  const [severityFilter, setSeverityFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const limit = 20;

  // Search and dates go to the server, so they cover every page, and the CSV gets the same rows (FUNC-06).
  const [search, setSearch] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  useEffect(() => {
    const id = setTimeout(() => {
      setSearch(searchQuery.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(id);
  }, [searchQuery]);
  const filters = {
    severity: severityFilter !== 'all' ? severityFilter : undefined,
    search: search || undefined,
    // Local days: from the start of the first to the end of the last.
    from: fromDate ? new Date(`${fromDate}T00:00:00`).toISOString() : undefined,
    to: toDate ? new Date(`${toDate}T23:59:59.999`).toISOString() : undefined,
  };
  const { data, isLoading: loading, isError: logsError } = useLogsQuery({ ...filters, page, limit });
  const logs: AuditLog[] = data?.data ?? [];
  const total: number = data?.total ?? 0;
  const filteredLogs = logs;

  const totalPages = Math.ceil(total / limit);

  const formatTimestamp = (date: string) => new Date(date).toLocaleString();

  const buildCsv = (rows: AuditLog[]): string => {
    const headers = [
      'timestamp',
      'action',
      'severity',
      'session',
      'apiKey',
      'ip',
      'method',
      'path',
      'statusCode',
      'errorMessage',
      'details',
    ];
    const lines = rows.map(log =>
      [
        log.createdAt,
        log.action,
        log.severity,
        log.sessionName || log.sessionId || '',
        log.apiKeyName || log.apiKeyId || '',
        log.ipAddress,
        log.method,
        log.path,
        log.statusCode,
        log.errorMessage,
        log.action === 'seller_data_changed' ? sellerChangeText(log.metadata) : '',
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    return [headers.join(','), ...lines].join('\n');
  };

  const download = (csv: string) => {
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `artha-logs-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Export the WHOLE audit history (honouring the active severity filter + search), not just the
  // current page — paginate through the API up to a safety cap so a huge table can't OOM the tab. On
  // a fetch error, fall back to exporting the rows already on screen.
  const handleExportCsv = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const rows = await fetchAllPages<AuditLog>((limit, offset) => auditApi.list({ ...filters, limit, offset }));
      if (rows.length > 0) download(buildCsv(rows));
    } catch {
      if (filteredLogs.length > 0) download(buildCsv(filteredLogs)); // graceful fallback to the page
    } finally {
      setExporting(false);
    }
  };

  if (loading && logs.length === 0) {
    return (
      <div
        className="logs-page"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', minHeight: '400px' }}
      >
        <Loader2 className="animate-spin" size={32} />
      </div>
    );
  }

  return (
    <div className="logs-page">
      <PageHeader
        title={t('logs.title')}
        subtitle={t('logs.subtitle')}
        actions={
          <button className="btn-secondary" onClick={() => void handleExportCsv()} disabled={exporting || total === 0}>
            {exporting ? <Loader2 size={18} className="animate-spin" /> : <Download size={18} />}
            {t('logs.exportCsv')}
          </button>
        }
      />

      {logsError && (
        <div className="error-banner" role="alert">
          <AlertCircle size={20} />
          <span className="error-banner-text">{t('dashboard.loadError')}</span>
        </div>
      )}

      <div className="filters-bar">
        <div className="search-input">
          <Search size={18} />
          <input
            type="text"
            placeholder={t('logs.searchPlaceholder')}
            aria-label={t('logs.searchPlaceholder')}
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
          />
        </div>

        <div className="filter-group">
          <label htmlFor="logs-from">{t('logs.from', 'From')}</label>
          <input
            id="logs-from"
            type="date"
            value={fromDate}
            max={toDate || undefined}
            onChange={e => {
              setFromDate(e.target.value);
              setPage(1);
            }}
          />
          <label htmlFor="logs-to">{t('logs.to', 'To')}</label>
          <input
            id="logs-to"
            type="date"
            value={toDate}
            min={fromDate || undefined}
            onChange={e => {
              setToDate(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <div className="filter-group">
          <Filter size={16} />
          <CustomSelect
            value={severityFilter}
            onChange={value => {
              setSeverityFilter(value);
              setPage(1);
            }}
            options={[
              { value: 'all', label: t('logs.severity.all') },
              { value: 'info', label: t('logs.severity.info') },
              { value: 'warn', label: t('logs.severity.warn') },
              { value: 'error', label: t('logs.severity.error') },
            ]}
          />
        </div>
      </div>

      <div className="logs-table-container">
        <div className="logs-table">
          <div className="table-row header">
            <span>{t('logs.columns.timestamp')}</span>
            <span>{t('logs.columns.action')}</span>
            <span>{t('logs.columns.details', 'Details')}</span>
            <span>{t('logs.columns.session')}</span>
            <span>{t('logs.columns.apiKey')}</span>
            <span>{t('logs.columns.ip')}</span>
            <span>{t('logs.columns.severity')}</span>
          </div>
          {filteredLogs.length === 0 ? (
            <div className="empty-table-state">
              <FileText size={48} strokeWidth={1} />
              <h3>{t('logs.empty.title')}</h3>
              <p>{t('logs.empty.description')}</p>
            </div>
          ) : (
            filteredLogs.map(log => (
              <div key={log.id} className="table-row">
                <span className="timestamp">{formatTimestamp(log.createdAt)}</span>
                <span className="action">{log.action}</span>
                <span className="details" title={auditDetails(log)}>
                  {auditDetails(log) || '—'}
                </span>
                <span>{log.sessionName || log.sessionId || '—'}</span>
                <span className="api-key">{log.apiKeyName || '—'}</span>
                <span className="ip">{log.ipAddress || '—'}</span>
                <span>
                  <span className={`severity-badge ${log.severity}`}>{log.severity.toUpperCase()}</span>
                </span>
              </div>
            ))
          )}
        </div>
      </div>

      {totalPages > 1 && (
        <div className="pagination">
          <button disabled={page === 1} onClick={() => setPage(p => p - 1)}>
            {t('common.previous')}
          </button>
          <span className="page-numbers">
            {pageWindow(page, totalPages).map(p => (
              <button key={p} className={p === page ? 'active' : ''} onClick={() => setPage(p)}>
                {p}
              </button>
            ))}
          </span>
          <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)}>
            {t('common.next')}
          </button>
        </div>
      )}
    </div>
  );
}
