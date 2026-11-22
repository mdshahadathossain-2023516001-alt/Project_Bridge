import { useState, type FormEvent } from 'react';
import { usePagedList } from '../lib/usePagedList';
import { Alert } from './Alert';
import { FormField } from './FormField';
import { SelectField } from './FormControls';
import { LoadMore } from './LoadMore';
import { Button } from './ui/Button';

interface AuditEntry {
  id: string;
  action: string;
  actor: { id: string; name: string } | null;
  targetType: string | null;
  targetId: string | null;
  targetName: string | null;
  reason: string | null;
  oldValue: string | null;
  newValue: string | null;
  createdAt: string;
}

const EMPTY = { action: '', person: '', from: '', to: '' };

/** "ROLE_CHANGED" reads as "Role changed". */
const readable = (action: string) => action.charAt(0) + action.slice(1).toLowerCase().replace(/_/g, ' ');

/**
 * S5: every recorded action, newest first, for Admins only (the server refuses everyone else).
 * Shows who did what to which record, the change and the reason; never an email address.
 */
export function AdminAudit() {
  const [form, setForm] = useState(EMPTY);
  const [applied, setApplied] = useState(EMPTY);
  const query = new URLSearchParams(Object.entries(applied).filter(([, v]) => v)).toString();
  const { items, extra, hasMore, loadingMore, loadMore, error } = usePagedList<AuditEntry, { actions: string[] }>(`/admin/audit${query ? `?${query}` : ''}`);
  const filtered = Object.values(applied).some(Boolean);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setApplied({ ...form, person: form.person.trim() });
  };
  const clear = () => {
    setForm(EMPTY);
    setApplied(EMPTY);
  };
  const set = (key: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value }));

  return (
    <section className="stack" aria-labelledby="audit-title">
      <h2 id="audit-title">Audit log</h2>
      <p className="muted">Every recorded action, newest first: decisions, sign-ins, role and access changes, with the reason given.</p>
      <form className="audit-filters" onSubmit={submit} role="search" aria-label="Filter the audit log">
        <SelectField label="Action" value={form.action} onChange={set('action')}>
          <option value="">All actions</option>
          {(extra?.actions ?? []).map((a) => (
            <option key={a} value={a}>
              {readable(a)}
            </option>
          ))}
        </SelectField>
        <FormField label="Person" value={form.person} onChange={set('person')} placeholder="Name" maxLength={100} />
        <FormField label="From" type="date" value={form.from} onChange={set('from')} />
        <FormField label="To" type="date" value={form.to} onChange={set('to')} />
        <div className="row audit-filter-actions">
          <Button type="submit" variant="secondary" size="sm">
            Apply
          </Button>
          {filtered && (
            <Button type="button" variant="ghost" size="sm" onClick={clear}>
              Clear
            </Button>
          )}
        </div>
      </form>
      {error && <Alert tone="error">{error}</Alert>}
      {items?.length === 0 && <p className="muted">{filtered ? 'Nothing matches these filters.' : 'Nothing has been recorded yet.'}</p>}
      {items && items.length > 0 && (
        <ul className="audit-list audit-log card card-pad">
          {items.map((a) => (
            <li key={a.id} className="small">
              <time className="muted" dateTime={a.createdAt}>
                {new Date(a.createdAt).toLocaleString()}
              </time>{' '}
              <code>{a.action}</code> <strong>{a.actor?.name ?? 'System'}</strong>
              {a.targetType && (
                <span className="muted">
                  {' '}
                  on {a.targetName ? `account ${a.targetName}` : `${a.targetType.toLowerCase()} ${a.targetId ?? ''}`}
                </span>
              )}
              {a.oldValue && ` · ${a.oldValue} → ${a.newValue}`}
              {a.reason && ` · ${a.reason}`}
            </li>
          ))}
        </ul>
      )}
      <LoadMore hasMore={hasMore} loading={loadingMore} onClick={loadMore} />
    </section>
  );
}
