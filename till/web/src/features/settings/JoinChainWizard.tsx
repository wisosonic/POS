import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, get, post } from '../../lib/api';
import { useT } from '../../store/lang';

/** What `GET /sync/request` says (branch-server `modules/sync/join.ts`). The secret made for the request is never part of it. */
export type JoinView =
  | { state: 'none' }
  | {
      state: 'pending' | 'declined' | 'failed';
      hqUrl: string;
      name: string;
      kind: 'sale' | 'stock';
      codeWanted: string | null;
      note: string | null;
      requestedAt: string;
      checkedAt: string | null;
      declineReason: string | null;
      error: string | null;
    };

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '–');

/**
 * Asking to join the chain (docs/12 §26). Step 1: where HQ is and what this shop is called; step 2: wait while an HQ admin accepts (this branch is not
 * active yet, so no tills can be added); step 3, shown by the page once HQ has accepted: the branch is connected and tills can be added. Nothing here
 * handles a password or a code: the branch makes its own secret on the server, and the connection happens by itself when HQ says yes.
 */
export function JoinChainWizard({ onHaveCode, onWaiting }: { onHaveCode: () => void; onWaiting: () => void }) {
  const t = useT();
  const queryClient = useQueryClient();
  const request = useQuery({ queryKey: ['hq-request'], queryFn: () => get<JoinView>('/sync/request'), refetchInterval: 4000 });
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'sale' | 'stock'>('sale');
  const [code, setCode] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['hq-request'] });
  const fail = (e: unknown, fallback: string) => setError(e instanceof ApiError ? e.message : fallback);
  const v = request.data;
  const waiting = v?.state === 'pending';
  useEffect(() => {
    if (waiting) onWaiting(); // the page shows "connected, add your tills" when the request turns into a connection
  }, [waiting, onWaiting]);

  const send = useMutation({
    mutationFn: () =>
      post<JoinView>('/sync/request', {
        url: url.trim(),
        name: name.trim(),
        kind,
        ...(code.trim() ? { code: code.trim() } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
      }),
    onSuccess: async () => {
      setError('');
      await refresh();
    },
    onError: (e) => fail(e, t('Could not send the request to HQ.')),
  });
  const check = useMutation({
    mutationFn: () => post<JoinView>('/sync/request/check'),
    onSuccess: async () => {
      setError('');
      await refresh();
      await queryClient.invalidateQueries({ queryKey: ['hq-link'] });
    },
    onError: (e) => fail(e, t('Could not ask HQ.')),
  });
  const cancel = useMutation({
    mutationFn: () => post('/sync/request/cancel'),
    onSuccess: async () => {
      setError('');
      await refresh();
    },
    onError: (e) => fail(e, t('Could not cancel the request.')),
  });

  function submit(e: FormEvent) {
    e.preventDefault();
    setError('');
    if (!url.trim()) return setError(t('Type HQ’s address, for example https://hq.yourshop.com'));
    if (!name.trim()) return setError(t('Type the name of this shop.'));
    send.mutate();
  }

  if (request.isLoading) return <p className="muted">{t('Loading…')}</p>;

  const errorBox = error && (
    <div className="warning" role="alert" style={{ marginBottom: 12 }}>
      {error}
    </div>
  );

  // Step 2: waiting for HQ's answer.
  if (v && v.state === 'pending') {
    return (
      <section className="card" style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560 }} data-testid="join-waiting">
        <p className="muted" style={{ margin: 0 }} data-testid="join-step">
          {t('Step {n} of {total}', { n: '2', total: '3' })}
        </p>
        <h2 style={{ margin: 0 }}>{t('Waiting for HQ to accept')}</h2>
        <p style={{ margin: 0 }}>
          {t(
            'The request for “{name}” was sent to HQ. An HQ admin has to accept it (HQ → Branches). This page notices by itself: you do not need to do anything here.',
            {
              name: v.name,
            },
          )}
        </p>
        <div className="muted">
          {t('HQ address')}:{' '}
          <span dir="ltr" className="num">
            {v.hqUrl}
          </span>
        </div>
        <div className="muted">
          {t('Sent {when}', { when: when(v.requestedAt) })} · {t('Last asked {when}', { when: when(v.checkedAt) })}
        </div>
        {v.error && <div className="muted">{v.error}</div>}
        <div className="banner warn">{t('Until HQ accepts, tills cannot be added to this branch.')}</div>
        {errorBox}
        <div className="toolbar" style={{ margin: 0 }}>
          <button className="btn" onClick={() => check.mutate()} disabled={check.isPending}>
            {check.isPending ? t('Asking…') : t('Check now')}
          </button>
          <button className="btn" onClick={() => cancel.mutate()} disabled={cancel.isPending} data-testid="join-cancel">
            {t('Cancel the request')}
          </button>
        </div>
      </section>
    );
  }

  // HQ said no, or could not be joined: say why, and let the person ask again or work alone.
  if (v && (v.state === 'declined' || v.state === 'failed')) {
    return (
      <section className="card" style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560 }} data-testid="join-ended">
        <h2 style={{ margin: 0 }}>{v.state === 'declined' ? t('HQ declined the request') : t('The request could not be completed')}</h2>
        {v.state === 'declined' && (
          <p style={{ margin: 0 }}>{v.declineReason ? t('HQ says: {reason}', { reason: v.declineReason }) : t('HQ gave no reason.')}</p>
        )}
        {v.state === 'failed' && <p style={{ margin: 0 }}>{v.error}</p>}
        <div className="banner warn">
          {t('Tills cannot be added while the request is open. Cancel it to ask again, or to work on your own.')}
        </div>
        {errorBox}
        <div className="toolbar" style={{ margin: 0 }}>
          <button className="btn primary" onClick={() => cancel.mutate()} disabled={cancel.isPending} data-testid="join-clear">
            {t('Cancel the request')}
          </button>
        </div>
      </section>
    );
  }

  // Step 1: ask.
  return (
    <form onSubmit={submit} className="card" style={{ display: 'grid', gap: 12, padding: 16, maxWidth: 560 }} data-testid="join-form">
      <p className="muted" style={{ margin: 0 }} data-testid="join-step">
        {t('Step {n} of {total}', { n: '1', total: '3' })}
      </p>
      <h2 style={{ margin: 0 }}>{t('Join the chain')}</h2>
      <p style={{ margin: 0 }}>
        {t(
          'This shop is not part of a chain yet. Tell HQ who you are: an HQ admin accepts the request, and then this branch is active and its tills can be added. The products, prices and exchange rate then come from HQ.',
        )}
      </p>
      {errorBox}
      <label className="field">
        {t('HQ address')}
        <input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://hq.yourshop.com"
          autoComplete="off"
          spellCheck={false}
          dir="ltr"
          autoFocus
          data-testid="join-url"
        />
      </label>
      <label className="field">
        {t('Name of this shop')}
        <input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoComplete="off" data-testid="join-name" />
      </label>
      <label className="field">
        {t('What is it?')}
        <select value={kind} onChange={(e) => setKind(e.target.value === 'stock' ? 'stock' : 'sale')} data-testid="join-kind">
          <option value="sale">{t('A shop with tills (sells to customers)')}</option>
          <option value="stock">{t('A warehouse (keeps stock, no tills)')}</option>
        </select>
      </label>
      <label className="field">
        {t('Short code you would like (optional)')}
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          maxLength={8}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          dir="ltr"
          placeholder="HAMRA"
        />
        <span className="hint">{t('1 to 8 letters or digits. HQ may change it.')}</span>
      </label>
      <label className="field">
        {t('A note for HQ (optional)')}
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} autoComplete="off" />
      </label>
      <div className="toolbar" style={{ margin: 0 }}>
        <button type="submit" className="btn primary big" disabled={send.isPending} data-testid="join-send">
          {send.isPending ? t('Sending…') : t('Send the request to HQ')}
        </button>
        <button type="button" className="btn" onClick={onHaveCode}>
          {t('I have a one-time code from HQ')}
        </button>
      </div>
    </form>
  );
}
