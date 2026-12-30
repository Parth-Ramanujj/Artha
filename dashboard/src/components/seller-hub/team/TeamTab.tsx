import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { LoadError } from '../../LoadError';
import { useToast } from '../texts/useToast';
import { useMt } from '../../../i18n/marketing';
import { ME, type SellerRole } from '../hub';
import { timeText } from '../connections/labels';
import { keysOf } from '../labels';
import { serverText } from '../texts/serverText';
import { teamApi, type TeamMember } from './api';
import { AREA_LABEL, ROLE_AREAS, ROLE_LABEL } from './labels';
import './team.css';

const LIST = ['seller-hub', 'team', 'list'];

/** Who works in the Seller Hub, and which parts each role opens. */
export default function TeamTab() {
  const mt = useMt();
  const toast = useToast();
  const qc = useQueryClient();
  const team = useQuery({ queryKey: LIST, queryFn: teamApi.list });
  const save = useMutation({
    mutationFn: ({ member, role }: { member: TeamMember; role: SellerRole }) => teamApi.setRole(member.id, role),
    onSuccess: () => toast.success(mt('Saved')),
    onError: e => toast.error(mt('Could not save'), e.message),
    // My own new role may close this tab, and its list with it.
    onSettled: (_, __, { member }) => qc.invalidateQueries({ queryKey: member.isMe ? ME : LIST }),
  });
  const saving = save.isPending ? save.variables : null;

  if (team.error && !team.data)
    return (
      <LoadError
        message={mt('Could not load the team: {{reason}}', { reason: serverText(mt, team.error.message) })}
        onRetry={() => void team.refetch()}
      />
    );
  if (!team.data) return <p role="status">{mt('Loading…')}</p>;

  return (
    <>
      <p className="sh-team-intro">
        {mt(
          'Everyone starts as Owner and opens everything. Give your staff a smaller role: then they see only their own work.',
        )}
      </p>
      {team.data.items.length ? (
        <div className="sh-table-wrap" role="region" aria-label={mt('Team')} tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">{mt('Name')}</th>
                <th scope="col">{mt('Role')}</th>
                <th scope="col">{mt('Last used')}</th>
              </tr>
            </thead>
            <tbody>
              {team.data.items.map(m => (
                <tr key={m.id}>
                  <th scope="row" className="sh-team-name">
                    {m.name} {m.isMe && <span className="sh-chip is-ready">{mt('This is you')}</span>}
                    <p className="sh-muted">{m.kind === 'login' ? mt('Login') : mt('API key')}</p>
                    {!m.canOpen && (
                      <p className="sh-note is-warn">
                        {m.kind === 'login'
                          ? mt(
                              'Cannot open the Seller Hub: switched off, or the permission for it is missing. Whoever made this login can change that under Businesses, Logins.',
                            )
                          : mt(
                              'Cannot open the Seller Hub: switched off, expired, or the permission for it is missing. Whoever made this key can change that under API Keys.',
                            )}
                      </p>
                    )}
                  </th>
                  <td>
                    <select
                      className="sh-select"
                      aria-label={mt('Role of {{name}}', { name: m.name })}
                      value={saving?.member.id === m.id ? saving.role : m.role}
                      onChange={e => {
                        const role = e.target.value as SellerRole;
                        const question = mt(
                          'This is your own role. As {{role}} you can no longer open this tab. Change it?',
                          {
                            role: mt(ROLE_LABEL[role]),
                          },
                        );
                        if (saving || (m.isMe && !window.confirm(question))) return;
                        save.mutate({ member: m, role });
                      }}
                    >
                      {keysOf(ROLE_LABEL).map(r => (
                        <option key={r} value={r}>
                          {mt(ROLE_LABEL[r])}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td>{m.lastUsedAt ? timeText(m.lastUsedAt) : mt('Never')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="sh-muted">{mt('This business has no logins or API keys yet.')}</p>
      )}

      <h2 className="sh-team-roles">{mt('What each role opens')}</h2>
      <div className="sh-table-wrap" role="region" aria-label={mt('What each role opens')} tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">{mt('Part')}</th>
              {keysOf(ROLE_LABEL).map(r => (
                <th key={r} scope="col">
                  {mt(ROLE_LABEL[r])}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {keysOf(AREA_LABEL).map(area => (
              <tr key={area}>
                <th scope="row">{mt(AREA_LABEL[area])}</th>
                {keysOf(ROLE_LABEL).map(r => (
                  <td key={r}>
                    {ROLE_AREAS[r].includes(area) ? mt('Yes') : <span className="sh-muted">{mt('No')}</span>}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="sh-muted sh-team-note">
        {mt('Business details and documents also need their own permission on the login or API key.')}
      </p>
    </>
  );
}
