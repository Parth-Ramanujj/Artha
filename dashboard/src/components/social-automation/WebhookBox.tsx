import { useState } from 'react';
import { Check, Copy, Radio } from 'lucide-react';
import type { SocialAccount } from '../../types/socialAutomation';
import { copyToClipboard } from '../../utils/clipboard';

function CopyField({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (!(await copyToClipboard(value))) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div style={{ display: 'flex', gap: '0.4rem', marginBottom: '0.4rem' }}>
      <input className="input" readOnly aria-label={label} value={value} style={{ fontSize: '0.85rem' }} />
      <button
        type="button"
        className="btn btn-secondary btn-sm"
        aria-label={copied ? `Copied: ${label}` : `Copy ${label}`}
        onClick={() => void copy()}
      >
        {copied ? <Check size={14} color="#10b981" aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
      </button>
    </div>
  );
}

const heading = { display: 'block', marginBottom: '0.25rem' };

/** The callback URL and verify tokens to paste into the Meta app. */
export function WebhookBox({ accounts, webhookUrl }: { accounts: SocialAccount[]; webhookUrl: string }) {
  const tokens = accounts.filter(a => a.webhookVerifyToken);
  return (
    <div className="sa-panel">
      <h3 style={{ margin: 0, fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <Radio size={16} color="var(--primary)" /> Meta Webhooks Configuration
      </h3>
      <p className="sa-help">
        To receive live comments, add these in your Meta App Dashboard &gt; Webhooks (Instagram: <code>comments</code>;
        Page: <code>feed</code>). The server must have <code>META_APP_SECRET</code> set, or production refuses the
        deliveries.
      </p>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
          gap: '1rem',
          marginTop: '0.5rem',
        }}
      >
        <div>
          <span className="sa-muted" style={heading}>
            CALLBACK URL
          </span>
          <CopyField value={webhookUrl} label="callback URL" />
        </div>
        <div>
          <span className="sa-muted" style={heading}>
            VERIFY TOKEN
          </span>
          {tokens.length === 0 ? (
            <p className="sa-help">Connect an account first; each account gets its own verify token.</p>
          ) : (
            tokens.map(a => (
              <CopyField key={a.id} value={a.webhookVerifyToken ?? ''} label={`verify token for ${a.accountName}`} />
            ))
          )}
        </div>
      </div>
    </div>
  );
}
