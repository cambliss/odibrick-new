'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, ErrorNote } from '@/components/ui';
import { api, ApiError } from '@/lib/api';

const EDITABLE_STATUSES = new Set(['SUBMITTED', 'UNDER_REVIEW', 'SHORTLISTED']);

function toDateInputValue(value?: string | null): string {
  if (!value) return '';
  const match = String(value).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : '';
}

function todayInIst(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

export function TenantApplicationActions({
  applicationId,
  status,
  initialMoveInDate,
  initialOccupants,
  initialTenureMonths,
  initialOfferedRent,
  initialMessage,
}: {
  applicationId: number;
  status: string;
  initialMoveInDate?: string | null;
  initialOccupants?: number | null;
  initialTenureMonths?: number | null;
  initialOfferedRent?: number | null;
  initialMessage?: string | null;
}) {
  const router = useRouter();
  const [mode, setMode] = useState<'IDLE' | 'EDIT' | 'WITHDRAW'>('IDLE');
  const [moveInDate, setMoveInDate] = useState(toDateInputValue(initialMoveInDate));
  const [occupants, setOccupants] = useState(initialOccupants ? String(initialOccupants) : '');
  const [tenureMonths, setTenureMonths] = useState(initialTenureMonths ? String(initialTenureMonths) : '');
  const [offeredRent, setOfferedRent] = useState(initialOfferedRent ? String(initialOfferedRent) : '');
  const [message, setMessage] = useState(initialMessage ?? '');
  const [withdrawReason, setWithdrawReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!EDITABLE_STATUSES.has(status)) return null;

  const handleSave = async () => {
    setBusy(true);
    setError(null);
    try {
      const payload: Record<string, unknown> = {};
      if (moveInDate) payload.moveInDate = moveInDate;
      if (occupants) payload.occupants = Number(occupants);
      if (tenureMonths) payload.tenureMonths = Number(tenureMonths);
      if (offeredRent) payload.offeredRent = Number(offeredRent);
      payload.message = message;

      await api(`/applications/${applicationId}`, {
        method: 'PATCH',
        body: JSON.stringify(payload),
      });
      setMode('IDLE');
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not update the application.');
    } finally {
      setBusy(false);
    }
  };

  const handleWithdraw = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/applications/${applicationId}/withdraw`, {
        method: 'POST',
        body: JSON.stringify({ reason: withdrawReason.trim() || undefined }),
      });
      setMode('IDLE');
      router.refresh();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not withdraw the application.');
    } finally {
      setBusy(false);
    }
  };

  if (mode === 'EDIT') {
    return (
      <div className="mt-3 w-full max-w-xl rounded-card border border-line bg-paper p-4">
        <p className="text-sm font-semibold">Update application #{applicationId}</p>
        <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor={`edit-movein-${applicationId}`}>
              Move-in date
            </label>
            <input
              id={`edit-movein-${applicationId}`}
              type="date"
              min={todayInIst()}
              className="field"
              value={moveInDate}
              onChange={(e) => setMoveInDate(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor={`edit-occupants-${applicationId}`}>
              Occupants
            </label>
            <input
              id={`edit-occupants-${applicationId}`}
              type="number"
              min={1}
              className="field"
              value={occupants}
              onChange={(e) => setOccupants(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor={`edit-tenure-${applicationId}`}>
              Tenure (months)
            </label>
            <input
              id={`edit-tenure-${applicationId}`}
              type="number"
              min={1}
              className="field"
              value={tenureMonths}
              onChange={(e) => setTenureMonths(e.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor={`edit-rent-${applicationId}`}>
              Offered rent (INR)
            </label>
            <input
              id={`edit-rent-${applicationId}`}
              type="number"
              min={1}
              className="field"
              value={offeredRent}
              onChange={(e) => setOfferedRent(e.target.value)}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor={`edit-msg-${applicationId}`}>
              Application message
            </label>
            <textarea
              id={`edit-msg-${applicationId}`}
              rows={2}
              className="field"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Share any updated details for the owner or agent."
            />
          </div>
        </div>
        {error ? <div className="mt-3"><ErrorNote>{error}</ErrorNote></div> : null}
        <div className="mt-3 flex gap-2">
          <Button size="sm" onClick={handleSave} disabled={busy}>
            {busy ? 'Saving…' : 'Save changes'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => { setError(null); setMode('IDLE'); }}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  if (mode === 'WITHDRAW') {
    return (
      <div className="mt-3 w-full max-w-md rounded-card border border-line bg-paper p-4">
        <p className="text-sm font-semibold">Withdraw application #{applicationId}?</p>
        <p className="mt-1 text-xs text-muted">
          Withdrawing marks this application as WITHDRAWN and notifies the listing host.
        </p>
        <div className="mt-2">
          <label className="label" htmlFor={`withdraw-reason-${applicationId}`}>
            Reason (optional)
          </label>
          <textarea
            id={`withdraw-reason-${applicationId}`}
            rows={2}
            className="field"
            value={withdrawReason}
            onChange={(e) => setWithdrawReason(e.target.value)}
            placeholder="Found another home / plans changed"
          />
        </div>
        {error ? <div className="mt-3"><ErrorNote>{error}</ErrorNote></div> : null}
        <div className="mt-3 flex gap-2">
          <Button size="sm" variant="danger" onClick={handleWithdraw} disabled={busy}>
            {busy ? 'Withdrawing…' : 'Confirm withdrawal'}
          </Button>
          <Button size="sm" variant="secondary" onClick={() => { setError(null); setMode('IDLE'); }}>
            Cancel
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" variant="secondary" onClick={() => { setError(null); setMode('EDIT'); }}>
        Edit details
      </Button>
      <Button size="sm" variant="ghost" onClick={() => { setError(null); setMode('WITHDRAW'); }}>
        Withdraw
      </Button>
    </div>
  );
}
