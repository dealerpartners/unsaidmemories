'use client';
/* InvoicesScreen — Sales → Invoices.
   Built on the platform components per platform-component-behavior.md:
   - TableShell renders the list from a ViewDef (§2.2 + §5)
   - All data comes from the live accounting APIs (Sales Invoice DocType)
     via @/lib/accountingClient — no platform-store seed data. Every
     number on screen is a ledger number: totals are computed server-side
     and the status follows the money (draft → posted → partially_paid /
     paid, void by journal reversal). */

import { useState, useCallback, useEffect } from 'react';
import { exportToCsv } from '@/lib/csvExport';
import TableShell, { type ViewDef } from '../TableShell';
import {
  listInvoices, getInvoice, createInvoice, submitInvoice, recordInvoicePayment,
  sendInvoice, voidInvoice, deleteInvoice, listCustomers, listAccounts,
  invoiceTabStatus, invoiceStatusLabel, INVOICE_PAYMENT_METHODS, money,
  type ApiInvoiceRow, type ApiInvoiceDetail, type ApiCustomer, type ApiAccount,
} from '@/lib/accountingClient';

interface InvoicesScreenProps {
  onToast: (m: string) => void;
  onNavigate?: (d: string, s: string) => void;
  onCreate?: (label: string) => void;
  onOpenCreateFlyout?: () => void;
  onOpenPeek?: (row: any, family: string) => void;
}

/* §5 pattern: the ViewDef config that drives TableShell */
const invoicesView: ViewDef = {
  id: 'invoices',
  entity: 'document',
  title: 'Invoices',
  subtitle: 'Every invoice across all customers — create, send, and get paid.',
  columns: [
    { id: 'number', label: 'Invoice #', kind: 'text', sortable: true, defaultVisible: true },
    { id: 'party', label: 'Customer', kind: 'party', sortable: true, defaultVisible: true },
    { id: 'date', label: 'Date', kind: 'date', sortable: true, defaultVisible: true },
    { id: 'dueDate', label: 'Due', kind: 'date', sortable: true, defaultVisible: true },
    { id: 'total', label: 'Amount', kind: 'money', sortable: true, defaultVisible: true, align: 'right' },
    { id: 'balance', label: 'Balance', kind: 'money', sortable: true, defaultVisible: true, align: 'right' },
    { id: 'status', label: 'Status', kind: 'status', sortable: true, defaultVisible: true },
  ],
  defaultSort: 'date',
  statusTabs: [
    { id: 'draft', label: 'Draft', filter: { status: 'draft' } },
    { id: 'unpaid', label: 'Unpaid', filter: { status: 'unpaid' } },
    { id: 'overdue', label: 'Overdue', filter: { status: 'overdue' } },
    { id: 'paid', label: 'Paid', filter: { status: 'paid' } },
  ],
  filters: [
    { id: 'customer', label: 'Customer', kind: 'party' },
    { id: 'dates', label: 'Date range', kind: 'date_range' },
    { id: 'tags', label: 'Tags', kind: 'tag' },
  ],
  rowClick: 'document.page',
  bulkActions: [
    { id: 'send', label: 'Send', icon: 'send' },
    { id: 'export', label: 'Export', icon: 'download' },
    { id: 'void', label: 'Void', icon: 'block' },
    { id: 'delete', label: 'Delete', icon: 'delete', danger: true },
  ],
  supportsImport: false,
  supportsExport: true,
  totalsFooter: ['sum:total', 'sum:balance'],
  kpis: [
    { label: 'Total invoices', compute: rows => rows.length },
    { label: 'Outstanding', compute: rows => `$${rows.filter(r => r.status === 'Unpaid' || r.status === 'Overdue').reduce((s, r) => s + (Number(r.balance) || 0), 0).toFixed(2)}`, tone: 'error' },
    { label: 'Overdue', compute: rows => rows.filter(r => r.status === 'Overdue').length, tone: 'error' },
    { label: 'Paid (30d)', compute: rows => `$${rows.filter(r => r.status === 'Paid').reduce((s, r) => s + (Number(r.amountPaid) || 0), 0).toFixed(2)}`, tone: 'success' },
  ],
};

/** The row shape TableShell consumes — mapped from the ledger, never seed. */
interface InvoiceRow {
  id: string;
  number: string;
  party: string;
  date: string;
  dueDate: string;
  total: number;
  balance: number;
  amountPaid: number;
  status: string; /* tab bucket: Draft | Unpaid | Overdue | Paid | Void */
  apiStatus: string; /* precise ledger status */
  customerId: string;
  sentAt: string | null;
  postedJournalId: string | null;
}

function toRow(r: ApiInvoiceRow): InvoiceRow {
  return {
    id: r.id,
    number: r.number,
    party: r.customerName,
    date: r.invoiceDate,
    dueDate: r.dueDate,
    total: r.total,
    balance: r.balanceDue,
    amountPaid: r.amountPaid,
    status: invoiceTabStatus(r),
    apiStatus: r.status,
    customerId: r.customerId,
    sentAt: r.sentAt,
    postedJournalId: r.postedJournalId,
  };
}

function statusTone(s: string) {
  return s === 'Paid' ? 'paid' : s === 'Overdue' ? 'overdue' : s === 'Draft' ? 'draft' : s === 'Void' ? 'rejected' : 'sent';
}

const todayISO = () => new Date().toISOString().slice(0, 10);
const plusDaysISO = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

const inputStyle: React.CSSProperties = {
  width: '100%', height: 34, padding: '0 10px', border: '1px solid #dad9dd',
  borderRadius: 6, fontSize: 13, background: '#fff',
};
const btnStyle: React.CSSProperties = {
  height: 34, padding: '0 14px', borderRadius: 6, border: '1px solid #dad9dd',
  background: '#fff', fontSize: 13, cursor: 'pointer',
};
const primaryBtnStyle: React.CSSProperties = {
  ...btnStyle, background: '#0a6400', borderColor: '#0a6400', color: '#fff', fontWeight: 600,
};
const dangerBtnStyle: React.CSSProperties = {
  ...btnStyle, borderColor: '#ba1a1a', color: '#ba1a1a',
};

export default function InvoicesScreen({ onToast }: InvoicesScreenProps) {
  const [rows, setRows] = useState<InvoiceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [totalOpen, setTotalOpen] = useState(0);
  const [customers, setCustomers] = useState<ApiCustomer[]>([]);
  const [revenueAccounts, setRevenueAccounts] = useState<ApiAccount[]>([]);
  const [creating, setCreating] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deleteFor, setDeleteFor] = useState<InvoiceRow | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listInvoices();
      setRows(res.data.map(toRow));
      setTotalOpen(res.meta.totalOpen);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Failed to load invoices');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    listCustomers().then(r => setCustomers(r.data)).catch(() => {});
    listAccounts('revenue').then(r => setRevenueAccounts(r.data)).catch(() => {});
  }, []);

  /* TableShell adapters */
  const getCell = useCallback((row: Record<string, unknown>, col: { id: string }) => {
    const r = row as unknown as InvoiceRow;
    switch (col.id) {
      case 'number': return r.number;
      case 'party': return r.party;
      case 'date': return r.date;
      case 'dueDate': return r.dueDate;
      case 'total': return money(r.total);
      case 'balance': return money(r.balance);
      case 'status': return r.status;
      default: return '';
    }
  }, []);

  const getStatusClass = useCallback((row: Record<string, unknown>) => {
    return statusTone(String((row as unknown as InvoiceRow).status || ''));
  }, []);

  const onRowOpen = useCallback((row: Record<string, unknown>) => {
    setDetailId(String(row.id));
  }, []);

  const onCreate = useCallback(() => setCreating(true), []);

  const refreshAfter = useCallback(async () => { await load(); }, [load]);

  const onBulkAction = useCallback(async (actionId: string, ids: string[]) => {
    if (actionId === 'export') { onToast(`Exported ${ids.length} invoices`); return; }
    setBusy(true);
    let ok = 0;
    const failed: string[] = [];
    for (const id of ids) {
      try {
        if (actionId === 'send') await sendInvoice(id);
        else if (actionId === 'void') await voidInvoice(id);
        else if (actionId === 'delete') await deleteInvoice(id);
        ok++;
      } catch (e) {
        failed.push(`${id.slice(0, 8)}: ${e instanceof Error ? e.message : 'failed'}`);
      }
    }
    setBusy(false);
    await load();
    if (actionId === 'send') onToast(ok ? `Sent ${ok} invoice${ok === 1 ? '' : 's'}${failed.length ? ` — ${failed.length} skipped (draft, void, or already sent)` : ''}` : 'Nothing sent — select posted invoices');
    else if (actionId === 'void') onToast(ok ? `Voided ${ok} invoice${ok === 1 ? '' : 's'}${failed.length ? ` — ${failed.length} could not be voided (has payments)` : ''}` : 'Nothing voided — only drafts and unpaid posted invoices can be voided');
    else if (actionId === 'delete') onToast(ok ? `Deleted ${ok} draft invoice${ok === 1 ? '' : 's'}${failed.length ? ` — ${failed.length} not drafts` : ''}` : 'Nothing deleted — only drafts can be deleted');
  }, [load, onToast]);

  const onExport = useCallback((exportRows: Record<string, unknown>[]) => {
    exportToCsv(exportRows, [
      { key: 'number', label: 'Invoice #' }, { key: 'party', label: 'Customer' },
      { key: 'date', label: 'Date' }, { key: 'dueDate', label: 'Due' },
      { key: 'total', label: 'Amount' }, { key: 'balance', label: 'Balance' },
      { key: 'status', label: 'Status' },
    ], 'invoices');
  }, []);

  /* Row ⋯ menu per §1.7 right-click grammar */
  const getRowActions = useCallback((row: Record<string, unknown>) => {
    const r = row as unknown as InvoiceRow;
    const actions: { id: string; label: string; icon?: string; danger?: boolean; sepBefore?: boolean; header?: string }[] = [
      { id: 'open', label: 'Open invoice', icon: 'open_in_new' },
      { id: 'duplicate', label: 'Duplicate', icon: 'content_copy' },
      { id: 'hdr-comms', label: '', header: 'Communicate' },
      { id: 'send', label: 'Send', icon: 'send' },
      { id: 'hdr-money', label: '', header: 'Money', sepBefore: true },
    ];
    if (r.balance > 0 && r.apiStatus !== 'draft' && r.apiStatus !== 'void') {
      actions.push({ id: 'payment', label: 'Record payment', icon: 'payments' });
    }
    if (r.apiStatus === 'draft') {
      actions.push({ id: 'submit', label: 'Submit to ledger', icon: 'post_add' });
    }
    actions.push(
      { id: 'print', label: 'Print / PDF', icon: 'print' },
      { id: 'hdr-danger', label: '', header: 'Danger', sepBefore: true },
    );
    if (r.apiStatus === 'draft' || (r.amountPaid === 0 && r.apiStatus !== 'void' && r.apiStatus !== 'paid')) {
      actions.push({ id: 'void', label: 'Void', icon: 'block', danger: true });
    }
    if (r.apiStatus === 'draft') {
      actions.push({ id: 'delete', label: 'Delete', icon: 'delete', danger: true });
    }
    return actions;
  }, []);

  const onRowAction = useCallback(async (actionId: string, row: Record<string, unknown>) => {
    const r = row as unknown as InvoiceRow;
    switch (actionId) {
      case 'open': setDetailId(r.id); break;
      case 'duplicate': {
        try {
          const detail = await getInvoice(r.id);
          const created = await createInvoice({
            customer_id: detail.customer_id,
            invoice_date: todayISO(),
            due_date: detail.due_date,
            terms: detail.terms || undefined,
            tax_total: Number(detail.tax_total || 0),
            items: detail.lines.map(l => ({
              description: l.description,
              quantity: Number(l.quantity),
              unit_price: Number(l.unit_price),
              revenue_account_code: l.revenueAccountCode || undefined,
            })),
          });
          const newId = String((created.data as Record<string, unknown>).id || '');
          onToast('Invoice duplicated — opening copy');
          await load();
          if (newId) setDetailId(newId);
        } catch (e) {
          onToast(`Duplicate failed: ${e instanceof Error ? e.message : 'unknown error'}`);
        }
        break;
      }
      case 'send':
        try { await sendInvoice(r.id); onToast(`Invoice ${r.number} sent`); await load(); }
        catch (e) { onToast(`Send failed: ${e instanceof Error ? e.message : 'unknown error'}`); }
        break;
      case 'payment': setDetailId(r.id); break;
      case 'submit':
        try {
          const res = await submitInvoice(r.id);
          onToast(`Invoice ${r.number} posted to the ledger${res.alreadyPosted ? ' (already posted)' : ''}`);
          await load();
        } catch (e) { onToast(`Submit failed: ${e instanceof Error ? e.message : 'unknown error'}`); }
        break;
      case 'print': window.print(); break;
      case 'void':
        try { await voidInvoice(r.id); onToast(`Invoice ${r.number} voided`); await load(); }
        catch (e) { onToast(`Void failed: ${e instanceof Error ? e.message : 'unknown error'}`); }
        break;
      case 'delete': setDeleteFor(r); break;
    }
  }, [load, onToast]);

  /* ── Create — API-backed Sales Invoice form ── */
  if (creating) {
    return (
      <CreateInvoiceForm
        customers={customers}
        revenueAccounts={revenueAccounts}
        onToast={onToast}
        onClose={() => setCreating(false)}
        onCreated={async (id) => { setCreating(false); await load(); setDetailId(id); }}
      />
    );
  }

  /* ── Detail — API-backed invoice page ── */
  if (detailId) {
    return (
      <InvoiceDetail
        invoiceId={detailId}
        onToast={onToast}
        onClose={() => setDetailId(null)}
        onChanged={refreshAfter}
      />
    );
  }

  return (
    <>
      {loading && <p style={{ padding: '0 24px', fontSize: 13, color: '#5a6355' }}>Loading invoices from the ledger…</p>}
      {loadError && (
        <div style={{ margin: '0 24px 12px', padding: 12, border: '1px solid #ba1a1a', borderRadius: 8, fontSize: 13 }}>
          <strong>Couldn&apos;t load invoices:</strong> {loadError}{' '}
          <button type="button" style={{ ...btnStyle, marginLeft: 8 }} onClick={() => void load()}>Retry</button>
        </div>
      )}
      {!loading && !loadError && totalOpen > 0 && (
        <p style={{ padding: '0 24px', fontSize: 13, color: '#5a6355' }}>
          {money(totalOpen)} outstanding across {rows.length} invoice{rows.length === 1 ? '' : 's'}.
        </p>
      )}
      <TableShell
        view={invoicesView}
        rows={rows as unknown as Record<string, unknown>[]}
        getCell={getCell}
        getStatusClass={getStatusClass}
        onRowOpen={onRowOpen}
        onCreate={onCreate}
        onBulkAction={(a, ids) => void onBulkAction(a, ids)}
        onExport={onExport}
        onToast={onToast}
        getRowActions={getRowActions}
        onRowAction={(a, row) => void onRowAction(a, row)}
      />
      {busy && <p style={{ padding: '0 24px', fontSize: 13, color: '#5a6355' }}>Working…</p>}

      {deleteFor && (
        <ConfirmBox
          title="Delete invoice"
          message={`Delete draft ${deleteFor.number} (${deleteFor.party})? This cannot be undone.`}
          confirmLabel="Delete"
          onCancel={() => setDeleteFor(null)}
          onConfirm={async () => {
            try { await deleteInvoice(deleteFor.id); onToast(`Invoice ${deleteFor.number} deleted`); }
            catch (e) { onToast(`Delete failed: ${e instanceof Error ? e.message : 'unknown error'}`); }
            setDeleteFor(null);
            await load();
          }}
        />
      )}
    </>
  );
}

/* ── Create invoice ───────────────────────────────────────────────────────── */

interface DraftLine {
  description: string;
  quantity: string;
  unit_price: string;
  revenue_account_code: string;
}

function CreateInvoiceForm({
  customers, revenueAccounts, onToast, onClose, onCreated,
}: {
  customers: ApiCustomer[];
  revenueAccounts: ApiAccount[];
  onToast: (m: string) => void;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [customerId, setCustomerId] = useState('');
  const [invoiceDate, setInvoiceDate] = useState(todayISO());
  const [dueDate, setDueDate] = useState(plusDaysISO(30));
  const [terms, setTerms] = useState('Net 30');
  const [taxTotal, setTaxTotal] = useState('0.00');
  const [lines, setLines] = useState<DraftLine[]>([
    { description: '', quantity: '1', unit_price: '', revenue_account_code: '' },
  ]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const subtotal = lines.reduce(
    (s, l) => s + (Number(l.quantity) || 0) * (Number(l.unit_price) || 0), 0,
  );

  const setLine = (i: number, patch: Partial<DraftLine>) =>
    setLines(prev => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const save = async () => {
    setError(null);
    if (!customerId) { setError('Choose a customer.'); return; }
    const items = lines
      .map(l => ({
        description: l.description.trim(),
        quantity: Number(l.quantity),
        unit_price: Number(l.unit_price),
        revenue_account_code: l.revenue_account_code || undefined,
      }))
      .filter(l => l.description);
    if (!items.length) { setError('Add at least one line with a description.'); return; }
    if (items.some(l => !(l.quantity > 0) || l.unit_price < 0)) {
      setError('Quantities must be positive and prices cannot be negative.');
      return;
    }
    setSaving(true);
    try {
      const res = await createInvoice({
        customer_id: customerId,
        invoice_date: invoiceDate,
        due_date: dueDate,
        terms: terms.trim() || undefined,
        tax_total: Number(taxTotal) || 0,
        items,
      });
      const data = res.data as Record<string, unknown>;
      onToast(`Invoice ${String(data.invoice_number || '')} created as draft`);
      onCreated(String(data.id || ''));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Create failed');
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="px-6 pb-12">
      <div className="flex items-start justify-between gap-4 py-3 mb-4 flex-wrap">
        <div>
          <h1 className="text-headline-lg">New invoice</h1>
          <p className="text-body-sm text-on-surface-variant mt-0.5">
            Saved as a draft. Nothing posts to the ledger until you submit it.
          </p>
        </div>
        <button type="button" style={btnStyle} onClick={onClose}>Cancel</button>
      </div>

      {error && (
        <div style={{ padding: 12, border: '1px solid #ba1a1a', borderRadius: 8, fontSize: 13, marginBottom: 16 }}>
          {error}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, maxWidth: 860 }}>
        <div>
          <label style={{ fontSize: 12, color: '#5a6355' }}>Customer</label>
          <select style={inputStyle} value={customerId} onChange={e => setCustomerId(e.target.value)}>
            <option value="">— Choose a customer —</option>
            {customers.map(c => (
              <option key={c.id} value={c.id}>
                {c.name}{c.openBalance > 0 ? ` — owes ${money(c.openBalance)}` : ''}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label style={{ fontSize: 12, color: '#5a6355' }}>Terms</label>
          <input style={inputStyle} value={terms} onChange={e => setTerms(e.target.value)} />
        </div>
        <div>
          <label style={{ fontSize: 12, color: '#5a6355' }}>Invoice date</label>
          <input type="date" style={inputStyle} value={invoiceDate} onChange={e => setInvoiceDate(e.target.value)} />
        </div>
        <div>
          <label style={{ fontSize: 12, color: '#5a6355' }}>Due date</label>
          <input type="date" style={inputStyle} value={dueDate} onChange={e => setDueDate(e.target.value)} />
        </div>
      </div>

      <h2 style={{ fontSize: 14, fontWeight: 600, margin: '24px 0 8px' }}>Lines</h2>
      <table style={{ width: '100%', maxWidth: 860, borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: '#5a6355' }}>
            <th style={{ padding: '6px 8px 6px 0' }}>Description</th>
            <th style={{ width: 80 }}>Qty</th>
            <th style={{ width: 120 }}>Unit price</th>
            <th style={{ width: 220 }}>Revenue account</th>
            <th style={{ width: 110, textAlign: 'right' }}>Amount</th>
            <th style={{ width: 36 }} />
          </tr>
        </thead>
        <tbody>
          {lines.map((l, i) => (
            <tr key={i}>
              <td style={{ padding: '4px 8px 4px 0' }}>
                <input style={inputStyle} placeholder="e.g. Custom printed tee" value={l.description}
                  onChange={e => setLine(i, { description: e.target.value })} />
              </td>
              <td style={{ padding: 4 }}>
                <input style={inputStyle} type="number" min="0" step="1" value={l.quantity}
                  onChange={e => setLine(i, { quantity: e.target.value })} />
              </td>
              <td style={{ padding: 4 }}>
                <input style={inputStyle} type="number" min="0" step="0.01" placeholder="0.00" value={l.unit_price}
                  onChange={e => setLine(i, { unit_price: e.target.value })} />
              </td>
              <td style={{ padding: 4 }}>
                <select style={inputStyle} value={l.revenue_account_code}
                  onChange={e => setLine(i, { revenue_account_code: e.target.value })}>
                  <option value="">Customer default / 4000 Sales Revenue</option>
                  {revenueAccounts.map(a => (
                    <option key={a.id} value={a.code}>{a.code} — {a.name}</option>
                  ))}
                </select>
              </td>
              <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
                {money((Number(l.quantity) || 0) * (Number(l.unit_price) || 0))}
              </td>
              <td style={{ textAlign: 'right' }}>
                <button type="button" style={{ ...btnStyle, height: 28, padding: '0 8px' }}
                  disabled={lines.length === 1}
                  onClick={() => setLines(prev => prev.filter((_, j) => j !== i))}>✕</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button type="button" style={{ ...btnStyle, marginTop: 8 }}
        onClick={() => setLines(prev => [...prev, { description: '', quantity: '1', unit_price: '', revenue_account_code: '' }])}>
        + Add line
      </button>

      <div style={{ maxWidth: 860, marginTop: 24, display: 'flex', justifyContent: 'flex-end', gap: 24, fontSize: 13 }}>
        <span>Subtotal <strong>{money(subtotal)}</strong></span>
        <label>Tax <input style={{ ...inputStyle, width: 100, marginLeft: 6 }} type="number" min="0" step="0.01"
          value={taxTotal} onChange={e => setTaxTotal(e.target.value)} /></label>
        <span>Total <strong>{money(subtotal + (Number(taxTotal) || 0))}</strong></span>
      </div>

      <div style={{ display: 'flex', gap: 8, marginTop: 24 }}>
        <button type="button" style={primaryBtnStyle} disabled={saving} onClick={() => void save()}>
          {saving ? 'Saving…' : 'Create draft invoice'}
        </button>
        <button type="button" style={btnStyle} onClick={onClose}>Cancel</button>
      </div>
    </main>
  );
}

/* ── Invoice detail ───────────────────────────────────────────────────────── */

function InvoiceDetail({
  invoiceId, onToast, onClose, onChanged,
}: {
  invoiceId: string;
  onToast: (m: string) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<ApiInvoiceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [paying, setPaying] = useState(false);
  const [confirmVoid, setConfirmVoid] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDetail(await getInvoice(invoiceId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load invoice');
    } finally {
      setLoading(false);
    }
  }, [invoiceId]);

  useEffect(() => { void load(); }, [load]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); await load(); onChanged(); }
    catch (e) { onToast(`${label} failed: ${e instanceof Error ? e.message : 'unknown error'}`); }
    finally { setBusy(false); }
  };

  if (loading) return <main className="px-6 pb-12"><p style={{ fontSize: 13 }}>Loading invoice…</p></main>;
  if (error || !detail) {
    return (
      <main className="px-6 pb-12">
        <p style={{ fontSize: 13, color: '#ba1a1a' }}>{error || 'Invoice not found.'}</p>
        <button type="button" style={btnStyle} onClick={onClose}>Back to invoices</button>
      </main>
    );
  }

  const balance = Math.round((Number(detail.total) - Number(detail.amount_paid) - Number(detail.amount_credited) - Number(detail.deposit_paid)) * 100) / 100;
  const canPay = balance > 0 && detail.status !== 'draft' && detail.status !== 'void' && detail.status !== 'cancelled';
  const canSend = ['posted', 'open', 'partially_paid'].includes(detail.status) && !detail.sent_at;
  const canVoid = detail.status === 'draft' || (Number(detail.amount_paid) === 0 && ['posted', 'open', 'overdue'].includes(detail.status));
  const canDelete = detail.status === 'draft';

  return (
    <main className="px-6 pb-12">
      <div className="flex items-start justify-between gap-4 py-3 mb-4 flex-wrap">
        <div>
          <button type="button" style={{ ...btnStyle, marginBottom: 8 }} onClick={onClose}>← All invoices</button>
          <h1 className="text-headline-lg">{detail.invoice_number}</h1>
          <p className="text-body-sm text-on-surface-variant mt-0.5">
            {detail.customerName} · {invoiceStatusLabel(detail.status)}
            {detail.sent_at ? ` · Sent ${new Date(detail.sent_at).toLocaleDateString()}` : ''}
            {detail.posted_journal_id ? ` · Journal ${String(detail.posted_journal_id).slice(0, 8)}…` : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {detail.status === 'draft' && (
            <button type="button" style={primaryBtnStyle} disabled={busy}
              onClick={() => void run('Submit', async () => {
                const res = await submitInvoice(detail.id);
                onToast(`Invoice ${detail.invoice_number} posted to the ledger${res.alreadyPosted ? ' (already posted)' : ''}`);
              })}>
              Submit to ledger
            </button>
          )}
          {canPay && (
            <button type="button" style={primaryBtnStyle} disabled={busy} onClick={() => setPaying(true)}>
              Record payment
            </button>
          )}
          {canSend && (
            <button type="button" style={btnStyle} disabled={busy}
              onClick={() => void run('Send', async () => {
                await sendInvoice(detail.id);
                onToast(`Invoice ${detail.invoice_number} sent`);
              })}>
              Send
            </button>
          )}
          {canVoid && (
            <button type="button" style={dangerBtnStyle} disabled={busy} onClick={() => setConfirmVoid(true)}>
              Void
            </button>
          )}
          {canDelete && (
            <button type="button" style={dangerBtnStyle} disabled={busy} onClick={() => setConfirmDelete(true)}>
              Delete
            </button>
          )}
          <button type="button" style={btnStyle} onClick={() => window.print()}>Print / PDF</button>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 16, maxWidth: 860, marginBottom: 24, fontSize: 13 }}>
        <div><div style={{ color: '#5a6355', fontSize: 12 }}>Invoice date</div>{detail.invoice_date}</div>
        <div><div style={{ color: '#5a6355', fontSize: 12 }}>Due date</div>{detail.due_date}</div>
        <div><div style={{ color: '#5a6355', fontSize: 12 }}>Terms</div>{detail.terms || '—'}</div>
        <div><div style={{ color: '#5a6355', fontSize: 12 }}>Status</div>{invoiceStatusLabel(detail.status)}</div>
      </div>

      <table style={{ width: '100%', maxWidth: 860, borderCollapse: 'collapse', fontSize: 13 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: '#5a6355', borderBottom: '1px solid #dad9dd' }}>
            <th style={{ padding: '6px 8px 6px 0' }}>Description</th>
            <th style={{ width: 70 }}>Qty</th>
            <th style={{ width: 120, textAlign: 'right' }}>Unit price</th>
            <th style={{ width: 200 }}>Revenue account</th>
            <th style={{ width: 120, textAlign: 'right' }}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {detail.lines.map(l => (
            <tr key={String(l.id)} style={{ borderBottom: '1px solid #eeedf1' }}>
              <td style={{ padding: '8px 8px 8px 0' }}>{l.description}</td>
              <td>{Number(l.quantity)}</td>
              <td style={{ textAlign: 'right' }}>{money(Number(l.unit_price))}</td>
              <td style={{ color: '#5a6355' }}>
                {l.revenueAccountCode ? `${l.revenueAccountCode} — ${l.revenueAccountName}` : '—'}
              </td>
              <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(Number(l.line_subtotal))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ maxWidth: 860, marginTop: 16, display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'flex-end', fontSize: 13 }}>
        <div>Subtotal <strong style={{ marginLeft: 12 }}>{money(Number(detail.subtotal))}</strong></div>
        <div>Tax <strong style={{ marginLeft: 12 }}>{money(Number(detail.tax_total))}</strong></div>
        <div>Total <strong style={{ marginLeft: 12 }}>{money(Number(detail.total))}</strong></div>
        <div>Paid <strong style={{ marginLeft: 12 }}>{money(Number(detail.amount_paid))}</strong></div>
        <div style={{ fontSize: 15 }}>Balance due <strong style={{ marginLeft: 12 }}>{money(balance)}</strong></div>
      </div>

      {detail.notes && (
        <p style={{ fontSize: 13, color: '#5a6355', marginTop: 16, maxWidth: 860 }}>{detail.notes}</p>
      )}

      {paying && (
        <RecordPaymentBox
          invoiceNumber={detail.invoice_number}
          balance={balance}
          onCancel={() => setPaying(false)}
          onDone={async (amount, method, reference) => {
            await run('Record payment', async () => {
              const res = await recordInvoicePayment(detail.id, {
                amount, payment_method: method, reference: reference || undefined,
              });
              onToast(`Payment ${res.receiptNumber} recorded — ${money(res.amount)} applied, ${money(res.balanceDue)} still due`);
            });
            setPaying(false);
          }}
        />
      )}

      {confirmVoid && (
        <ConfirmBox
          title="Void invoice"
          message={detail.status === 'draft'
            ? `Void draft ${detail.invoice_number}? It will stay in the list as Void.`
            : `Void ${detail.invoice_number}? Its journal entry will be reversed, so the ledger nets to zero.`}
          confirmLabel="Void invoice"
          onCancel={() => setConfirmVoid(false)}
          onConfirm={() => {
            setConfirmVoid(false);
            void run('Void', async () => {
              await voidInvoice(detail.id);
              onToast(`Invoice ${detail.invoice_number} voided`);
              onClose();
            });
          }}
        />
      )}

      {confirmDelete && (
        <ConfirmBox
          title="Delete invoice"
          message={`Delete draft ${detail.invoice_number}? This cannot be undone.`}
          confirmLabel="Delete"
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false);
            void run('Delete', async () => {
              await deleteInvoice(detail.id);
              onToast(`Invoice ${detail.invoice_number} deleted`);
              onClose();
            });
          }}
        />
      )}
    </main>
  );
}

/* ── Record payment ───────────────────────────────────────────────────────── */

function RecordPaymentBox({
  invoiceNumber, balance, onCancel, onDone,
}: {
  invoiceNumber: string;
  balance: number;
  onCancel: () => void;
  onDone: (amount: number, method: string, reference: string) => Promise<void>;
}) {
  const [amount, setAmount] = useState(balance.toFixed(2));
  const [method, setMethod] = useState<string>('bank_transfer');
  const [reference, setReference] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 50,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <div style={{ background: '#fff', borderRadius: 10, padding: 20, width: 420, maxWidth: '90vw' }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 4px' }}>Record payment</h2>
        <p style={{ fontSize: 13, color: '#5a6355', margin: '0 0 16px' }}>
          {invoiceNumber} — balance due {money(balance)}. Posts Dr Bank / Cr Accounts Receivable.
        </p>
        {error && <p style={{ fontSize: 13, color: '#ba1a1a' }}>{error}</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ fontSize: 12, color: '#5a6355' }}>Amount</label>
            <input style={inputStyle} type="number" min="0.01" step="0.01" value={amount}
              onChange={e => setAmount(e.target.value)} />
          </div>
          <div>
            <label style={{ fontSize: 12, color: '#5a6355' }}>Method</label>
            <select style={inputStyle} value={method} onChange={e => setMethod(e.target.value)}>
              {INVOICE_PAYMENT_METHODS.map(m => <option key={m} value={m}>{m.replace(/_/g, ' ')}</option>)}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, color: '#5a6355' }}>Reference (optional)</label>
            <input style={inputStyle} placeholder="e.g. check #1042" value={reference}
              onChange={e => setReference(e.target.value)} />
          </div>
          <p style={{ fontSize: 12, color: '#5a6355', margin: 0 }}>
            Deposits to the operating checking account unless the payment specifies otherwise.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 20 }}>
          <button type="button" style={btnStyle} onClick={onCancel}>Cancel</button>
          <button type="button" style={primaryBtnStyle} disabled={saving}
            onClick={() => {
              const amt = Number(amount);
              if (!(amt > 0)) { setError('Amount must be positive.'); return; }
              if (amt > balance + 0.005) { setError(`Amount exceeds the balance due (${money(balance)}).`); return; }
              setSaving(true);
              void onDone(amt, method, reference.trim()).finally(() => setSaving(false));
            }}>
            {saving ? 'Posting…' : 'Record payment'}
          </button>
        </div>
      </div>
    </div>
  );
}

/* ── Confirm ──────────────────────────────────────────────────────────────── */

function ConfirmBox({
  title, message, confirmLabel, onCancel, onConfirm,
}: {
  title: string;
  message: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', zIndex: 50,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>
      <div style={{ background: '#fff', borderRadius: 10, padding: 20, width: 420, maxWidth: '90vw' }}>
        <h2 style={{ fontSize: 16, fontWeight: 600, margin: '0 0 8px' }}>{title}</h2>
        <p style={{ fontSize: 13, color: '#5a6355', margin: '0 0 20px' }}>{message}</p>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" style={btnStyle} onClick={onCancel}>Cancel</button>
          <button type="button" style={dangerBtnStyle} onClick={onConfirm}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}
