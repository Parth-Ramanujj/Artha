import { BookOpen, CheckCircle2, Edit2, Plus, Trash2 } from 'lucide-react';
import type { SocialAccount } from '../../types/socialAutomation';
import { PlatformIcon } from './PlatformIcon';
import { isMeta, platformName } from './socialLogic';
import { WebhookBox } from './WebhookBox';

type Safety = { dryRun?: boolean; paused?: boolean; requireApproval?: boolean };

interface AccountActions {
  onEdit: (acc: SocialAccount) => void;
  onTest: (acc: SocialAccount) => void;
  onSafety: (acc: SocialAccount, patch: Safety) => void;
  onDisconnect: (acc: SocialAccount) => void;
}

function parseMeta(json: string | null | undefined): {
  lastError?: string;
  webhookError?: string;
  profilePictureUrl?: string;
} {
  try {
    const v: unknown = JSON.parse(json || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

const AVATAR = {
  width: 36,
  height: 36,
  borderRadius: '50%',
  border: '2px solid var(--border)',
  flexShrink: 0,
} as const;

function AccountRow({ acc, onEdit, onTest, onSafety, onDisconnect }: { acc: SocialAccount } & AccountActions) {
  const meta = parseMeta(acc.metadata);
  const connected = acc.status === 'connected';
  const problem = connected ? meta.webhookError : meta.lastError;
  return (
    <tr>
      <td>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          {meta.profilePictureUrl ? (
            <img
              src={meta.profilePictureUrl}
              alt=""
              style={{ ...AVATAR, objectFit: 'cover' }}
              onError={e => {
                e.currentTarget.style.display = 'none';
              }}
            />
          ) : (
            <span
              style={{
                ...AVATAR,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                background: 'var(--bg-secondary, #f3f4f6)',
              }}
            >
              <PlatformIcon platform={acc.platform} size={18} />
            </span>
          )}
          <div>
            <strong>{acc.accountName}</strong>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '0.1rem' }}>
              <span
                className={`social-platform-badge ${acc.platform}`}
                style={{ fontSize: '0.7rem', padding: '0.1rem 0.4rem' }}
              >
                <PlatformIcon platform={acc.platform} size={10} />
                {platformName(acc.platform)}
              </span>
              {acc.aiAutoReply && (
                <span className="sa-help" style={{ fontSize: '0.7rem' }}>
                  🤖 AI DMs
                </span>
              )}
              {acc.dryRun && (
                <span
                  className="sa-chip warn"
                  style={{ fontSize: '0.7rem' }}
                  title="Automated sends are logged, not sent"
                >
                  🧪 Test mode
                </span>
              )}
              {acc.paused && (
                <span className="sa-chip warn" style={{ fontSize: '0.7rem' }}>
                  ⏸ Paused
                </span>
              )}
            </div>
          </div>
        </div>
      </td>
      <td>
        <code>{acc.accountId}</code>
      </td>
      <td>{isMeta(acc.platform) && acc.pageId ? <code>{acc.pageId}</code> : '—'}</td>
      <td>
        <span className={`sa-chip ${connected ? 'whatsapp' : 'warn'}`}>
          {connected ? 'Connected' : 'Not connected'}
        </span>
        {problem ? (
          <div className="sa-help" title={problem} style={{ marginTop: '0.25rem', maxWidth: 260 }}>
            {connected ? 'Webhooks off: ' : ''}
            {problem}
          </div>
        ) : null}
      </td>
      <td>
        <div className="sa-actions">
          <button className="btn btn-secondary btn-sm" onClick={() => onEdit(acc)} title="Edit / Update credentials">
            <Edit2 size={12} /> Edit
          </button>
          <button className="btn btn-secondary btn-sm" onClick={() => onTest(acc)} title="Test the connection">
            <CheckCircle2 size={12} /> Test
          </button>
          {isMeta(acc.platform) && (
            <>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => onSafety(acc, { dryRun: !acc.dryRun })}
                title={
                  acc.dryRun
                    ? 'Start really sending automated replies and posts'
                    : 'Log automated sends instead of sending them'
                }
              >
                {acc.dryRun ? 'Go live' : 'Test mode'}
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={() => onSafety(acc, { requireApproval: acc.requireApproval === false })}
                title="When on, every post waits in Approvals until a person approves it"
              >
                {acc.requireApproval === false ? 'Approval: off' : 'Approval: on'}
              </button>
            </>
          )}
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => onSafety(acc, { paused: !acc.paused })}
            title={acc.paused ? 'Allow sending again' : 'Stop every send and publish on this account'}
          >
            {acc.paused ? 'Resume' : 'Pause'}
          </button>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => onDisconnect(acc)}
            aria-label={`Disconnect ${acc.accountName}`}
            title="Disconnect account"
          >
            <Trash2 size={12} color="#ef4444" aria-hidden="true" />
          </button>
        </div>
      </td>
    </tr>
  );
}

export function AccountsTab({
  accounts,
  webhookUrl,
  onConnect,
  onGuide,
  onPauseAll,
  ...actions
}: {
  accounts: SocialAccount[];
  webhookUrl: string;
  onConnect: () => void;
  onGuide: () => void;
  onPauseAll: (paused: boolean) => void;
} & AccountActions) {
  const allPaused = accounts.every(a => a.paused);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div className="sa-panel">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h3 style={{ margin: 0, fontSize: '1rem' }}>Connected Accounts ({accounts.length})</h3>
            <p className="sa-help" style={{ marginTop: '0.2rem' }}>
              Your Instagram, Facebook, Telegram, YouTube, X and LinkedIn accounts.
            </p>
          </div>
          <div className="sa-actions">
            <button className="btn btn-secondary" onClick={onGuide}>
              <BookOpen size={14} /> Setup Guide
            </button>
            {accounts.length > 0 && (
              <button
                className="btn btn-secondary"
                onClick={() => onPauseAll(!allPaused)}
                title="Kill switch: stop or restart every send, reply and publish"
              >
                {allPaused ? '▶ Resume all' : '⏸ Pause all'}
              </button>
            )}
            <button className="btn btn-primary" onClick={onConnect}>
              <Plus size={14} /> Connect Account
            </button>
          </div>
        </div>

        {accounts.length === 0 ? (
          <div className="social-empty">
            <PlatformIcon platform="instagram" size={36} />
            <h3>No social accounts connected</h3>
            <p>Connect your Instagram Professional / Business Account or Facebook Page.</p>
            <p>First time? The Setup Guide walks you through every step on Instagram, Facebook and Meta.</p>
            <div className="sa-actions" style={{ justifyContent: 'center' }}>
              <button className="btn btn-secondary btn-sm" onClick={onGuide}>
                <BookOpen size={14} /> Open Setup Guide
              </button>
              <button className="btn btn-primary btn-sm" onClick={onConnect}>
                <Plus size={14} /> Connect Account
              </button>
            </div>
          </div>
        ) : (
          <div style={{ overflowX: 'auto', marginTop: '0.75rem' }}>
            <table className="social-table">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Account ID</th>
                  <th>Linked Page ID</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map(acc => (
                  <AccountRow key={acc.id} acc={acc} {...actions} />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <WebhookBox accounts={accounts} webhookUrl={webhookUrl} />
    </div>
  );
}
