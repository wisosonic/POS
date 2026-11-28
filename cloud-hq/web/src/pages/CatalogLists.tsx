import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ApiError, patch, post } from '../lib/api';
import { canCatalog, type Me } from '../lib/session';
import { LIST_TITLES, useList, type ListKind, type ListRow } from './catalogData';

type Draft = { name: string; fractional: boolean; address: string; phone: string; email: string };
const emptyDraft = (): Draft => ({ name: '', fractional: false, address: '', phone: '', email: '' });
const draftOf = (r: ListRow): Draft => ({
  name: r.name,
  fractional: r.fractional === true,
  address: r.address ?? '',
  phone: r.phone ?? '',
  email: r.email ?? '',
});

/** What HQ is sent for a list row: only what the list has (a unit has "fractional", a supplier has contact details). */
function bodyOf(kind: ListKind, d: Draft): Record<string, unknown> {
  const name = d.name.trim();
  if (kind === 'units') return { name, fractional: d.fractional };
  if (kind === 'suppliers')
    return { name, address: d.address.trim() || null, phone: d.phone.trim() || null, email: d.email.trim() || null };
  return { name };
}

/** The four small lists of the catalog (categories, brands, units, suppliers): the whole chain uses these, HQ is the only place they change. */
export function CatalogLists({ me }: { me: Me }) {
  return (
    <div className="stack">
      <p className="muted">
        These lists belong to the whole chain. A change reaches every connected branch. A name already in use is refused, whatever the
        capital letters. Nothing is deleted: a product keeps its category even if a name changes.
      </p>
      {(['categories', 'brands', 'units', 'suppliers'] as const).map((k) => (
        <ListSection key={k} kind={k} edit={canCatalog(me)} />
      ))}
    </div>
  );
}

function ListSection({ kind, edit }: { kind: ListKind; edit: boolean }) {
  const queryClient = useQueryClient();
  const list = useList(kind);
  const title = LIST_TITLES[kind];
  const [adding, setAdding] = useState<Draft>(emptyDraft());
  const [editing, setEditing] = useState<{ id: number; draft: Draft } | null>(null);
  const [error, setError] = useState('');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['catalog-list', kind] });
  const fail = (e: unknown) => setError(e instanceof ApiError ? e.message : 'That could not be saved.');

  const create = useMutation({
    mutationFn: () => post(`/${kind}`, bodyOf(kind, adding)),
    onSuccess: async () => {
      setError('');
      setAdding(emptyDraft());
      await refresh();
    },
    onError: fail,
  });
  const update = useMutation({
    mutationFn: () => patch(`/${kind}/${editing!.id}`, bodyOf(kind, editing!.draft)),
    onSuccess: async () => {
      setError('');
      setEditing(null);
      await refresh();
    },
    onError: fail,
  });

  const fields = (d: Draft, change: (p: Partial<Draft>) => void, label: string) => (
    <>
      <input
        className="grow"
        value={d.name}
        onChange={(e) => change({ name: e.target.value })}
        maxLength={120}
        aria-label={label}
        placeholder={label}
        autoComplete="off"
      />
      {kind === 'units' && (
        <label className="check">
          <input type="checkbox" checked={d.fractional} onChange={(e) => change({ fractional: e.target.checked })} /> Can be sold in parts
          (kilos, litres)
        </label>
      )}
      {kind === 'suppliers' && (
        <>
          <input
            value={d.phone}
            onChange={(e) => change({ phone: e.target.value })}
            placeholder="Phone"
            aria-label={`${label}: phone`}
            maxLength={40}
          />
          <input
            value={d.email}
            onChange={(e) => change({ email: e.target.value })}
            placeholder="Email"
            aria-label={`${label}: email`}
            maxLength={120}
          />
          <input
            value={d.address}
            onChange={(e) => change({ address: e.target.value })}
            placeholder="Address"
            aria-label={`${label}: address`}
            maxLength={300}
          />
        </>
      )}
    </>
  );

  return (
    <section className="card stack" aria-label={title.many}>
      <h2>{title.many}</h2>
      {error && (
        <div className="banner warn" role="alert">
          {error}
        </div>
      )}
      {list.isLoading ? (
        <p className="muted">Loading&hellip;</p>
      ) : (list.data ?? []).length === 0 ? (
        <p className="muted">None yet.</p>
      ) : (
        <ul className="plain">
          {(list.data ?? []).map((r) => (
            <li key={r.id} data-testid={`${kind}-row`}>
              {editing?.id === r.id ? (
                <form
                  className="row"
                  onSubmit={(e: FormEvent) => {
                    e.preventDefault();
                    update.mutate();
                  }}
                >
                  {fields(editing.draft, (p) => setEditing({ id: r.id, draft: { ...editing.draft, ...p } }), `Name of ${title.one}`)}
                  <button className="btn primary" type="submit" disabled={update.isPending}>
                    Save
                  </button>
                  <button type="button" className="btn" onClick={() => setEditing(null)}>
                    Cancel
                  </button>
                </form>
              ) : (
                <div className="row">
                  <strong>{r.name}</strong>
                  {kind === 'units' && <span className="muted small">{r.fractional ? 'sold in parts' : 'sold whole'}</span>}
                  {kind === 'suppliers' && <span className="muted small">{[r.phone, r.email, r.address].filter(Boolean).join(' · ')}</span>}
                  {edit && (
                    <button className="btn" onClick={() => setEditing({ id: r.id, draft: draftOf(r) })} aria-label={`Change ${r.name}`}>
                      Change
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {edit && (
        <form
          className="row"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            create.mutate();
          }}
        >
          {fields(adding, (p) => setAdding((d) => ({ ...d, ...p })), `New ${title.one}`)}
          <button className="btn primary" type="submit" disabled={create.isPending || !adding.name.trim()}>
            Add {title.one}
          </button>
        </form>
      )}
    </section>
  );
}
