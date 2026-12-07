'use client';

import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import styles from './BillsScreen.module.css';
import {
  listBills, getBill, createBill, submitBill, payBill, deleteBill, listVendors,
  billTabStatus, billStatusLabel, money,
  type ApiBillRow, type ApiBillDetail, type ApiVendor,
} from '@/lib/accountingClient';

export interface BillItem {
  id: string;
  vendor: string;
  vendorId: string;
  source: 'Auto-scanned' | 'Email forwarded' | 'Manual' | 'Upload';
  billNo: string;
  billDate: string;
  category: string;
  className?: string;
  location?: string;
  memo: string;
  dueDate: string;
  amount: number;
  balanceDue: number;
  attachmentsCount: number;
  status: 'For review' | 'Unpaid' | 'Paid';
  apiStatus: string;
}

/* ═══ Ledger → screen adapters ═══
   Every row comes from the live accounting APIs (Purchase Invoice
   DocType) via @/lib/accountingClient — no platform-store seed data.
   Totals are computed server-side and the status follows the money
   (draft → open → partially_paid / paid). The ledger does not track
   attachments, so bills show none; the memo column reads the bill's
   memo and the source badge reads its capture source (both live
   columns on acct_ap_bills). */

/* The ledger uses ISO dates; the approved screen shows MM/DD/YYYY */
const toDisplayDate = (iso: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso || '').trim());
  return m ? `${m[2]}/${m[3]}/${m[1]}` : iso || '—';
};

/* The create form shows MM/DD/YYYY; the ledger stores ISO */
const toIsoDate = (display: string): string => {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((display || '').trim());
  return m ? `${m[3]}-${m[1]}-${m[2]}` : display;
};

/* MM/DD/YYYY → ISO, for the date-range filter */
const displayToIso = (display: string): string => toIsoDate(display);

/* Ledger row → the screen's local row type */
const SOURCE_BADGE: Record<string, BillItem['source']> = {
  manual: 'Manual',
  upload: 'Upload',
  email: 'Email forwarded',
  scan: 'Auto-scanned',
};

function toBillItem(r: ApiBillRow): BillItem {
  return {
    id: r.id,
    vendor: r.vendorName || '—',
    vendorId: r.vendorId,
    source: SOURCE_BADGE[(r.source || 'manual').toLowerCase()] ?? 'Manual',
    billNo: r.number,
    billDate: toDisplayDate(r.billDate),
    category: r.category || 'Uncategorized',
    className: undefined,
    location: undefined,
    memo: r.memo || '',
    dueDate: toDisplayDate(r.dueDate),
    amount: r.total,
    balanceDue: r.balanceDue,
    attachmentsCount: 0,
    status: billTabStatus(r),
    apiStatus: r.status,
  };
}

type ColumnKey =
  | 'vendor'
  | 'source'
  | 'billNo'
  | 'billDate'
  | 'category'
  | 'className'
  | 'location'
  | 'memo'
  | 'dueDate'
  | 'amount'
  | 'attachments';

interface ColumnDef {
  key: ColumnKey;
  label: string;
  visible: boolean;
  align?: 'left' | 'right';
}

const DEFAULT_COLUMNS: ColumnDef[] = [
  { key: 'vendor', label: 'Vendor', visible: true, align: 'left' },
  { key: 'source', label: 'Source', visible: true, align: 'left' },
  { key: 'billNo', label: 'Bill No.', visible: true, align: 'left' },
  { key: 'billDate', label: 'Bill Date', visible: true, align: 'left' },
  { key: 'category', label: 'Category', visible: true, align: 'left' },
  { key: 'className', label: 'Class', visible: false, align: 'left' },
  { key: 'location', label: 'Location', visible: false, align: 'left' },
  { key: 'memo', label: 'Memo', visible: true, align: 'left' },
  { key: 'dueDate', label: 'Due Date', visible: true, align: 'left' },
  { key: 'amount', label: 'Bill Amount', visible: true, align: 'right' },
  { key: 'attachments', label: 'Attachments', visible: true, align: 'right' },
];

export interface BillsScreenProps {
  onPayBills?: () => void;
  onCreateBill?: () => void;
  onOpenPeek?: (title: string, details: Record<string, string | number>) => void;
  onToast?: (message: string) => void;
}

export default function BillsScreen({
  onPayBills,
  onCreateBill,
  onOpenPeek,
  onToast,
}: BillsScreenProps) {
  // Bills come from the ledger (Purchase Invoice DocType). Void and
  // cancelled bills fit no tab and are excluded here.
  const [bills, setBills] = useState<BillItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [totalOpen, setTotalOpen] = useState(0);
  const [vendors, setVendors] = useState<ApiVendor[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await listBills();
      setBills(
        res.data
          .filter((r) => r.status !== 'void' && r.status !== 'cancelled')
          .map(toBillItem),
      );
      setTotalOpen(res.meta.totalOpen);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : 'Failed to load bills');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    listVendors().then((r) => setVendors(r.data)).catch(() => {});
  }, []);

  // Row-level detail: the bill detail view reads the ledger (getBill),
  // not the platform store — the Document Engine is store-bound.
  const [detailId, setDetailId] = useState<string | null>(null);

  // Tabs: 'For review' | 'Unpaid' | 'Paid'
  const [activeTab, setActiveTab] = useState<'For review' | 'Unpaid' | 'Paid'>('For review');

  // Selected bill rows
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  // Filter toolbar
  const [selectedVendor, setSelectedVendor] = useState<string>('All');
  const [filterStatus, setFilterStatus] = useState<string>('All');
  const [filterCategory, setFilterCategory] = useState<string>('All');

  // Date Popover & Date Pill
  const [isDatePopoverOpen, setIsDatePopoverOpen] = useState(false);
  const [datePreset, setDatePreset] = useState<'This Year' | 'Last Year' | 'Custom'>('This Year');
  const [dateFrom, setDateFrom] = useState('01/01/2026');
  const [dateTo, setDateTo] = useState('12/31/2026');
  const [isDateFilterActive, setIsDateFilterActive] = useState(false);
  const [activeDateLabel, setActiveDateLabel] = useState('This Year');

  // Filters Popover
  const [isFilterPopoverOpen, setIsFilterPopoverOpen] = useState(false);

  // Split Add Bill Menu
  const [isAddBillMenuOpen, setIsAddBillMenuOpen] = useState(false);

  // Customize Drawer
  const [isCustomizeOpen, setIsCustomizeOpen] = useState(false);
  const [columns, setColumns] = useState<ColumnDef[]>(DEFAULT_COLUMNS);
  const [sortBy, setSortBy] = useState<'billDate' | 'dueDate' | 'amount' | 'vendor'>('billDate');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [rowsPerPage, setRowsPerPage] = useState<number>(50);
  const [rowHeight, setRowHeight] = useState<'Cozy' | 'Compact'>('Cozy');
  const [alternateRowColor, setAlternateRowColor] = useState(false);

  // Modals
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [isEmailSettingsOpen, setIsEmailSettingsOpen] = useState(false);
  const [isHelpModalOpen, setIsHelpModalOpen] = useState(false);

  // Row Action Menu
  const [activeRowMenuId, setActiveRowMenuId] = useState<string | null>(null);

  // New Bill form state — the vendor must exist in the ledger (the API
  // requires a vendor_id; there is no vendor-create endpoint yet), and
  // the bill number is server-assigned when left blank.
  const [newVendorId, setNewVendorId] = useState('');
  const [newBillNo, setNewBillNo] = useState('');
  const [newBillDate, setNewBillDate] = useState(() => {
    const d = new Date();
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  });
  const [newDueDate, setNewDueDate] = useState(() => {
    const d = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
    return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}/${d.getFullYear()}`;
  });
  const [newCategory, setNewCategory] = useState('Printing');
  const [newAmount, setNewAmount] = useState('');
  const [newMemo, setNewMemo] = useState('');
  const [savingBill, setSavingBill] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Local Toast
  const [localToastMessage, setLocalToastMessage] = useState<string | null>(null);
  const toastTimeoutRef = useRef<NodeJS.Timeout | null>(null);

  const showToast = (msg: string) => {
    if (onToast) {
      onToast(msg);
    }
    setLocalToastMessage(msg);
    if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    toastTimeoutRef.current = setTimeout(() => {
      setLocalToastMessage(null);
    }, 2500);
  };

  useEffect(() => {
    return () => {
      if (toastTimeoutRef.current) clearTimeout(toastTimeoutRef.current);
    };
  }, []);

  // Close menus when clicking outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(`.${styles.dateTrigger}`) && !target.closest(`.${styles.datePopover}`)) {
        setIsDatePopoverOpen(false);
      }
      if (!target.closest(`.${styles.filterBtnTrigger}`) && !target.closest(`.${styles.filterPopover}`)) {
        setIsFilterPopoverOpen(false);
      }
      if (!target.closest(`.${styles.splitBtn}`)) {
        setIsAddBillMenuOpen(false);
      }
      if (!target.closest(`.${styles.rowMenu}`) && !target.closest('[data-row-menu-btn]')) {
        setActiveRowMenuId(null);
      }
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  // Filtered & Sorted bills
  const filteredBills = useMemo(() => {
    return bills
      .filter((b) => {
        // Tab filter
        if (b.status !== activeTab) return false;

        // Vendor filter
        if (selectedVendor !== 'All' && b.vendor !== selectedVendor) return false;

        // Status popover filter
        if (filterStatus !== 'All' && b.status !== filterStatus) return false;

        // Category filter
        if (filterCategory !== 'All' && b.category !== filterCategory) return false;

        // Date-range filter (bill date, ISO compare)
        if (isDateFilterActive) {
          const iso = displayToIso(b.billDate);
          if (iso < displayToIso(dateFrom) || iso > displayToIso(dateTo)) return false;
        }

        return true;
      })
      .sort((a, b) => {
        let valA: string | number = a[sortBy] ?? '';
        let valB: string | number = b[sortBy] ?? '';
        if (sortBy === 'amount') {
          return sortDirection === 'asc' ? (a.amount - b.amount) : (b.amount - a.amount);
        }
        if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
        if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
        return 0;
      });
  }, [bills, activeTab, selectedVendor, filterStatus, filterCategory, sortBy, sortDirection, isDateFilterActive, dateFrom, dateTo]);

  // Vendor/category filter options derive from the live bills
  const vendorOptions = useMemo(
    () => Array.from(new Set(bills.map((b) => b.vendor))).sort(),
    [bills]
  );
  const categoryOptions = useMemo(
    () => Array.from(new Set(bills.map((b) => b.category))).sort(),
    [bills]
  );

  // Bulk selection handlers
  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked) {
      setSelectedIds(new Set(filteredBills.map((b) => b.id)));
    } else {
      setSelectedIds(new Set());
    }
  };

  const handleToggleRow = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const isAllSelected = filteredBills.length > 0 && selectedIds.size === filteredBills.length;

  // Forwarding email copy
  const handleCopyEmail = () => {
    const email = 'unsaid+expenses@assist.intuit.com';
    if (navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(email);
    }
    showToast('Forwarding email copied to clipboard');
  };

  // Date Filter Apply & Reset
  const handleApplyDateFilter = () => {
    setIsDatePopoverOpen(false);
    setIsDateFilterActive(true);
    setActiveDateLabel(`${dateFrom} - ${dateTo}`);
    showToast('Date filter applied');
  };

  const handleResetDateFilter = (e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setIsDateFilterActive(false);
    setActiveDateLabel('This Year');
    setDatePreset('This Year');
    setDateFrom('01/01/2026');
    setDateTo('12/31/2026');
    showToast('Date filter reset');
  };

  // Upload files handler — there is no scan/OCR ingestion endpoint yet,
  // so uploading must not pretend to create a bill. The button says so
  // and points at the manual create form instead of inventing an amount.
  const handleTriggerUpload = () => {
    showToast('Bill upload isn\u2019t connected yet — add the bill manually below');
    setIsCreateModalOpen(true);
  };

  // Create Bill Modal submit — creates a DRAFT Purchase Invoice in the
  // ledger (POST /api/accounting/bills). Nothing posts to the GL until
  // the bill is approved (submitted).
  const handleSaveNewBill = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    const amount = parseFloat(newAmount) || 0;
    if (!newVendorId) { setCreateError('Choose a vendor.'); return; }
    if (!(amount > 0)) { setCreateError('Enter an amount greater than zero.'); return; }
    if (!newCategory.trim()) { setCreateError('Enter a category (the bill line description).'); return; }
    setSavingBill(true);
    try {
      const res = await createBill({
        vendor_id: newVendorId,
        number: newBillNo.trim() || undefined,
        bill_date: toIsoDate(newBillDate),
        due_date: toIsoDate(newDueDate),
        memo: newMemo.trim() || undefined,
        items: [{ description: newCategory.trim(), quantity: 1, unit_cost: amount }],
      });
      const data = res.data as Record<string, unknown>;
      setIsCreateModalOpen(false);
      setActiveTab('For review');
      showToast(`Bill ${String(data.bill_number || '')} created as a draft`);
      setNewBillNo('');
      setNewAmount('');
      setNewMemo('');
      setNewCategory('Printing');
      await load();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Create failed');
    } finally {
      setSavingBill(false);
    }
  };

  // Review & Approve — submits the draft to the GL (Dr Expense / Cr A/P).
  const handleApproveBill = async (id: string) => {
    setBusy(true);
    try {
      const res = await submitBill(id);
      showToast(`Bill approved and posted to the ledger${res.alreadyPosted ? ' (already posted)' : ''}`);
      await load();
    } catch (err) {
      showToast(`Approve failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      setBusy(false);
      setActiveRowMenuId(null);
    }
  };

  // Mark as Paid — pays the full open balance (Dr A/P / Cr Bank).
  const handleMarkAsPaid = async (id: string) => {
    const bill = bills.find((b) => b.id === id);
    if (!bill || !(bill.balanceDue > 0)) {
      showToast('Nothing to pay — this bill has no open balance');
      setActiveRowMenuId(null);
      return;
    }
    setBusy(true);
    try {
      await payBill(id, { amount: bill.balanceDue });
      showToast(`Bill ${bill.billNo} paid in full (${money(bill.balanceDue)})`);
      await load();
    } catch (err) {
      showToast(`Payment failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      setBusy(false);
      setActiveRowMenuId(null);
    }
  };

  // Delete Bill — drafts only; posted bills are never deleted.
  const handleDeleteBill = async (id: string) => {
    const bill = bills.find((b) => b.id === id);
    if (!bill) return;
    if (bill.apiStatus !== 'draft') {
      showToast('Only draft bills can be deleted');
      setActiveRowMenuId(null);
      return;
    }
    if (!window.confirm(`Delete draft ${bill.billNo} (${bill.vendor})? This cannot be undone.`)) {
      setActiveRowMenuId(null);
      return;
    }
    setBusy(true);
    try {
      await deleteBill(id);
      showToast(`Bill ${bill.billNo} deleted`);
      await load();
    } catch (err) {
      showToast(`Delete failed: ${err instanceof Error ? err.message : 'unknown error'}`);
    } finally {
      setBusy(false);
      setActiveRowMenuId(null);
    }
  };

  // Column toggle
  const handleToggleColumn = (key: ColumnKey) => {
    setColumns((prev) =>
      prev.map((col) => (col.key === key ? { ...col, visible: !col.visible } : col))
    );
  };

  const visibleColumns = columns.filter((c) => c.visible);

  // ── Row-level detail — the ledger-backed bill view ──
  if (detailId) {
    return (
      <BillDetail
        billId={detailId}
        onToast={showToast}
        onClose={() => setDetailId(null)}
        onChanged={async () => { await load(); }}
      />
    );
  }

  return (
    <div className={styles.container}>
      {loading && <p style={{ padding: '0 24px', fontSize: 13, color: '#5a6355' }}>Loading bills from the ledger…</p>}
      {loadError && (
        <div style={{ margin: '0 24px 12px', padding: 12, border: '1px solid #ba1a1a', borderRadius: 8, fontSize: 13 }}>
          <strong>Couldn&apos;t load bills:</strong> {loadError}{' '}
          <button type="button" className={styles.popoverResetBtn} style={{ marginLeft: 8 }} onClick={() => void load()}>Retry</button>
        </div>
      )}
      {!loading && !loadError && totalOpen > 0 && (
        <p style={{ padding: '0 24px', fontSize: 13, color: '#5a6355' }}>
          {money(totalOpen)} open payables across {bills.length} bill{bills.length === 1 ? '' : 's'}.
        </p>
      )}

      {/* ═══════════ TOP HEADER ═══════════ */}
      <header className={styles.header}>
        {/* Breadcrumbs & Utility */}
        <div className={styles.breadcrumbsRow}>
          <div className={styles.breadcrumbText}>Expenses &amp; Pay Bills / Bills</div>
          <div className={styles.topRightActions}>
            <button
              type="button"
              className={styles.feedbackLink}
              onClick={() => showToast('Feedback form opened')}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                chat_bubble_outline
              </span>
              Give feedback
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              title="Open in new window"
              onClick={() => showToast('Opened in standalone tab')}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                open_in_new
              </span>
            </button>
            <button
              type="button"
              className={styles.iconBtn}
              title="Fullscreen"
              onClick={() => {
                if (document.fullscreenElement) {
                  document.exitFullscreen().catch(() => {});
                } else {
                  document.documentElement.requestFullscreen?.().catch(() => {});
                }
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                fullscreen
              </span>
            </button>
          </div>
        </div>

        {/* Title & Main Actions */}
        <div className={styles.titleRow}>
          <h1 className={styles.title}>Bills</h1>
          <div className={styles.mainActionsGroup}>
            <button
              type="button"
              className={styles.emailSettingsLink}
              onClick={() => setIsEmailSettingsOpen(true)}
            >
              Manage email settings
            </button>
            <button
              type="button"
              className={styles.payBillsBtn}
              onClick={() => {
                if (onPayBills) onPayBills();
                else showToast('Opening Pay Bills workspace...');
              }}
            >
              Pay bills
            </button>

            {/* Split Add Bill */}
            <div className={styles.splitBtn}>
              <button
                type="button"
                className={styles.splitBtnMain}
                onClick={() => {
                  if (onCreateBill) onCreateBill();
                  else setIsCreateModalOpen(true);
                }}
              >
                Add bill
              </button>
              <button
                type="button"
                className={styles.splitBtnArrow}
                aria-label="More options"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsAddBillMenuOpen((prev) => !prev);
                }}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                  expand_more
                </span>
              </button>

              {isAddBillMenuOpen && (
                <div
                  className={styles.rowMenu}
                  style={{ top: 38, right: 0, minWidth: 160 }}
                >
                  <button
                    type="button"
                    className={styles.rowMenuItem}
                    onClick={() => {
                      setIsAddBillMenuOpen(false);
                      setIsCreateModalOpen(true);
                    }}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                      add_circle
                    </span>
                    Create bill
                  </button>
                  <button
                    type="button"
                    className={styles.rowMenuItem}
                    onClick={() => {
                      setIsAddBillMenuOpen(false);
                      handleTriggerUpload();
                    }}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                      upload_file
                    </span>
                    Upload bills
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Email Forwarding Banner */}
        <div className={styles.emailBanner}>
          <div className={styles.bannerContent}>
            <span className={`material-symbols-outlined ${styles.bannerIcon}`}>auto_awesome</span>
            <span className={styles.bannerBold}>Anyone can autofill multiple receipts</span>
            <span className={styles.bannerMuted}>or create bills and expenses by sending files to:</span>
            <span className={styles.bannerEmail}>unsaid+expenses@assist.intuit.com</span>
            <button
              type="button"
              className={styles.copyEmailBtn}
              title="Copy email address"
              onClick={handleCopyEmail}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                content_copy
              </span>
            </button>
          </div>
        </div>

        {/* Tabs */}
        <div className={styles.tabsRow}>
          <div className={styles.tabsList}>
            {(['For review', 'Unpaid', 'Paid'] as const).map((tab) => {
              const isActive = activeTab === tab;
              const count = bills.filter((b) => b.status === tab).length;
              return (
                <button
                  key={tab}
                  type="button"
                  className={`${styles.tabBtn} ${isActive ? styles.tabBtnActive : ''}`}
                  onClick={() => {
                    setActiveTab(tab);
                    setSelectedIds(new Set());
                    showToast(`Switched to ${tab} tab (${count} items)`);
                  }}
                >
                  {tab}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className={styles.howToLink}
            onClick={() => setIsHelpModalOpen(true)}
          >
            How to manage bills
          </button>
        </div>
      </header>

      {/* ═══════════ MAIN CONTENT ═══════════ */}
      <main className={styles.main}>
        {/* Filter Bar */}
        <div className={styles.filterBar}>
          <div className={styles.filtersLeft}>
            <div className={styles.filtersRow}>
              {/* Vendor Filter */}
              <div className={styles.filterField}>
                <label className={styles.filterLabel}>Vendor</label>
                <div style={{ position: 'relative' }}>
                  <select
                    className={styles.fieldSelect}
                    value={selectedVendor}
                    onChange={(e) => {
                      setSelectedVendor(e.target.value);
                      showToast(`Vendor filter: ${e.target.value}`);
                    }}
                  >
                    <option value="All">All</option>
                    {vendorOptions.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                  <span
                    className="material-symbols-outlined"
                    style={{
                      position: 'absolute',
                      right: 10,
                      top: 10,
                      fontSize: 16,
                      color: '#5a6355',
                      pointerEvents: 'none',
                    }}
                  >
                    expand_more
                  </span>
                </div>
              </div>

              {/* Bill Date Filter (Opens Popover) */}
              <div className={`${styles.filterField} ${styles.dateTrigger}`}>
                <label className={styles.filterLabel}>Bill Date</label>
                <div
                  className={styles.dateTriggerInner}
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsDatePopoverOpen((prev) => !prev);
                    setIsFilterPopoverOpen(false);
                  }}
                >
                  <span>{isDateFilterActive ? activeDateLabel : 'This Year'}</span>
                  <span className="material-symbols-outlined" style={{ fontSize: 16, color: '#5a6355' }}>
                    calendar_today
                  </span>
                </div>

                {/* Date Popover */}
                {isDatePopoverOpen && (
                  <div
                    className={`${styles.popover} ${styles.datePopover}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className={styles.popoverHeader}>
                      <h3 className={styles.popoverTitle}>Bill Date</h3>
                      <button
                        type="button"
                        className={styles.iconBtn}
                        onClick={() => setIsDatePopoverOpen(false)}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                          close
                        </span>
                      </button>
                    </div>

                    <div className={styles.dateInputsRow}>
                      <div style={{ flex: 1 }}>
                        <label className={styles.modalLabel}>Preset</label>
                        <select
                          className={styles.fieldSelect}
                          value={datePreset}
                          onChange={(e) => {
                            const val = e.target.value as 'This Year' | 'Last Year' | 'Custom';
                            setDatePreset(val);
                            if (val === 'This Year') {
                              setDateFrom('01/01/2026');
                              setDateTo('12/31/2026');
                            } else if (val === 'Last Year') {
                              setDateFrom('01/01/2025');
                              setDateTo('12/31/2025');
                            }
                          }}
                        >
                          <option value="This Year">This Year</option>
                          <option value="Last Year">Last Year</option>
                          <option value="Custom">Custom</option>
                        </select>
                      </div>

                      <div style={{ flex: 1 }}>
                        <label className={styles.modalLabel}>From</label>
                        <div className={styles.inputWrapper}>
                          <input
                            type="text"
                            className={styles.fieldInput}
                            value={dateFrom}
                            onChange={(e) => setDateFrom(e.target.value)}
                          />
                          <span className={`material-symbols-outlined ${styles.inputIcon}`}>
                            calendar_today
                          </span>
                        </div>
                      </div>

                      <div style={{ flex: 1 }}>
                        <label className={styles.modalLabel}>To</label>
                        <div className={styles.inputWrapper}>
                          <input
                            type="text"
                            className={styles.fieldInput}
                            value={dateTo}
                            onChange={(e) => setDateTo(e.target.value)}
                          />
                          <span className={`material-symbols-outlined ${styles.inputIcon}`}>
                            calendar_today
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className={styles.popoverFooter}>
                      <button
                        type="button"
                        className={styles.popoverResetBtn}
                        onClick={() => handleResetDateFilter()}
                      >
                        Reset
                      </button>
                      <button
                        type="button"
                        className={styles.popoverApplyBtn}
                        onClick={handleApplyDateFilter}
                      >
                        Apply
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Filter By Button (Opens Popover) */}
              <div style={{ position: 'relative' }}>
                <button
                  type="button"
                  className={styles.filterBtnTrigger}
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsFilterPopoverOpen((prev) => !prev);
                    setIsDatePopoverOpen(false);
                  }}
                >
                  <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                    filter_list
                  </span>
                  Filters
                  {(filterStatus !== 'All' || filterCategory !== 'All') && (
                    <span
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: '50%',
                        backgroundColor: '#0a6400',
                      }}
                    />
                  )}
                </button>

                {/* Filter By Popover */}
                {isFilterPopoverOpen && (
                  <div
                    className={`${styles.popover} ${styles.filterPopover}`}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <div className={styles.popoverHeader}>
                      <h3 className={styles.popoverTitle}>Filter By</h3>
                      <button
                        type="button"
                        className={styles.iconBtn}
                        onClick={() => setIsFilterPopoverOpen(false)}
                      >
                        <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                          close
                        </span>
                      </button>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 20 }}>
                      <div>
                        <label className={styles.modalLabel}>Status</label>
                        <div style={{ position: 'relative' }}>
                          <select
                            className={styles.fieldSelect}
                            value={filterStatus}
                            onChange={(e) => setFilterStatus(e.target.value)}
                          >
                            <option value="All">All</option>
                            <option value="For review">For review</option>
                            <option value="Unpaid">Unpaid</option>
                            <option value="Paid">Paid</option>
                          </select>
                          <span
                            className="material-symbols-outlined"
                            style={{
                              position: 'absolute',
                              right: 10,
                              top: 10,
                              fontSize: 16,
                              color: '#5a6355',
                              pointerEvents: 'none',
                            }}
                          >
                            expand_more
                          </span>
                        </div>
                      </div>

                      <div>
                        <label className={styles.modalLabel}>Category</label>
                        <div style={{ position: 'relative' }}>
                          <select
                            className={styles.fieldSelect}
                            value={filterCategory}
                            onChange={(e) => setFilterCategory(e.target.value)}
                          >
                            <option value="All">All</option>
                            {categoryOptions.map((c) => (
                              <option key={c} value={c}>
                                {c}
                              </option>
                            ))}
                          </select>
                          <span
                            className="material-symbols-outlined"
                            style={{
                              position: 'absolute',
                              right: 10,
                              top: 10,
                              fontSize: 16,
                              color: '#5a6355',
                              pointerEvents: 'none',
                            }}
                          >
                            expand_more
                          </span>
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <button
                        type="button"
                        className={styles.popoverApplyBtn}
                        style={{ width: '100%', height: 36 }}
                        onClick={() => {
                          setIsFilterPopoverOpen(false);
                          showToast('Filters applied');
                        }}
                      >
                        Apply
                      </button>
                      <button
                        type="button"
                        className={styles.popoverResetBtn}
                        style={{ width: '100%', height: 36 }}
                        onClick={() => {
                          setFilterStatus('All');
                          setFilterCategory('All');
                          setIsFilterPopoverOpen(false);
                          showToast('Filters reset');
                        }}
                      >
                        Reset
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Active Date Pill */}
            {isDateFilterActive && (
              <div>
                <span className={styles.activeDatePill}>
                  Bill Date: {activeDateLabel}
                  <button
                    type="button"
                    className={styles.pillCloseBtn}
                    onClick={handleResetDateFilter}
                    title="Remove date filter"
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: 14 }}>
                      close
                    </span>
                  </button>
                </span>
              </div>
            )}
          </div>

          {/* Right side icons */}
          <div className={styles.filtersRight}>
            <button
              type="button"
              className={styles.iconBtn}
              title="Print table"
              onClick={() => {
                if (typeof window !== 'undefined') window.print();
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                print
              </span>
            </button>
            <button
              type="button"
              className={styles.customizeBtn}
              onClick={() => setIsCustomizeOpen(true)}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                tune
              </span>
              Customize
            </button>
          </div>
        </div>

        {/* ═══════════ TABLE AREA ═══════════ */}
        <div className={styles.tableContainer}>
          <table className={styles.table}>
            <thead className={styles.tableHeader}>
              <tr>
                <th style={{ width: 40, paddingLeft: 12 }}>
                  <input
                    type="checkbox"
                    checked={isAllSelected}
                    onChange={handleSelectAll}
                    style={{ accentColor: '#0a6400', cursor: 'pointer' }}
                  />
                </th>
                {visibleColumns.map((col) => (
                  <th
                    key={col.key}
                    style={{
                      textAlign: col.align || 'left',
                      cursor: 'pointer',
                    }}
                    onClick={() => {
                      if (
                        col.key === 'billDate' ||
                        col.key === 'dueDate' ||
                        col.key === 'amount' ||
                        col.key === 'vendor'
                      ) {
                        if (sortBy === col.key) {
                          setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
                        } else {
                          setSortBy(col.key);
                          setSortDirection('asc');
                        }
                      }
                    }}
                  >
                    {col.label}
                    {sortBy === col.key && (
                      <span
                        className="material-symbols-outlined"
                        style={{ fontSize: 14, verticalAlign: 'middle', marginLeft: 4 }}
                      >
                        {sortDirection === 'asc' ? 'arrow_upward' : 'arrow_downward'}
                      </span>
                    )}
                  </th>
                ))}
                <th style={{ textAlign: 'right', paddingRight: 16 }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {filteredBills.length === 0 ? (
                /* Empty State Row matching attachment screenshot exactly */
                <tr>
                  <td colSpan={visibleColumns.length + 2} className={styles.emptyStateCell}>
                    <h3 className={styles.emptyStateTitle}>No bills found</h3>
                    <p className={styles.emptyStateDesc}>
                      No bills in the ledger for this view. Add a bill to get started.
                    </p>
                    <button
                      type="button"
                      className={styles.uploadFilesBtn}
                      onClick={handleTriggerUpload}
                    >
                      Add bill
                    </button>
                  </td>
                </tr>
              ) : (
                filteredBills.map((bill, idx) => {
                  const isChecked = selectedIds.has(bill.id);
                  const isAlt = alternateRowColor && idx % 2 === 1;
                  const rowClass = `${styles.tableRow} ${
                    rowHeight === 'Compact' ? styles.compactRow : ''
                  } ${isAlt ? styles.tableRowAlt : ''}`;

                  return (
                    <tr key={bill.id} className={rowClass}>
                      <td style={{ width: 40, paddingLeft: 12 }}>
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => handleToggleRow(bill.id)}
                          style={{ accentColor: '#0a6400', cursor: 'pointer' }}
                        />
                      </td>

                      {visibleColumns.map((col) => {
                        switch (col.key) {
                          case 'vendor':
                            return (
                              <td key={col.key} style={{ fontWeight: 600 }}>
                                <button
                                  type="button"
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    padding: 0,
                                    font: 'inherit',
                                    color: '#0a6400',
                                    cursor: 'pointer',
                                    textAlign: 'left',
                                    textDecoration: 'underline',
                                  }}
                                  onClick={() => {
                                    if (onOpenPeek) {
                                      onOpenPeek(`Bill ${bill.billNo} — ${bill.vendor}`, {
                                        Vendor: bill.vendor,
                                        'Bill No.': bill.billNo,
                                        'Bill Date': bill.billDate,
                                        'Due Date': bill.dueDate,
                                        Amount: `$${bill.amount.toFixed(2)}`,
                                        Category: bill.category,
                                        Source: bill.source,
                                        Status: bill.status,
                                        Memo: bill.memo,
                                      });
                                    } else {
                                      setDetailId(bill.id);
                                    }
                                  }}
                                >
                                  {bill.vendor}
                                </button>
                              </td>
                            );
                          case 'source':
                            return (
                              <td key={col.key}>
                                <span className={styles.sourceBadge}>
                                  <span
                                    className="material-symbols-outlined"
                                    style={{ fontSize: 13 }}
                                  >
                                    {bill.source === 'Auto-scanned'
                                      ? 'document_scanner'
                                      : bill.source === 'Email forwarded'
                                      ? 'mail'
                                      : 'edit_note'}
                                  </span>
                                  {bill.source}
                                </span>
                              </td>
                            );
                          case 'billNo':
                            return (
                              <td key={col.key} style={{ fontFamily: 'monospace' }}>
                                {bill.billNo}
                              </td>
                            );
                          case 'billDate':
                            return <td key={col.key}>{bill.billDate}</td>;
                          case 'category':
                            return (
                              <td key={col.key}>
                                <span className={styles.categoryTag}>{bill.category}</span>
                              </td>
                            );
                          case 'className':
                            return <td key={col.key}>{bill.className || '—'}</td>;
                          case 'location':
                            return <td key={col.key}>{bill.location || '—'}</td>;
                          case 'memo':
                            return (
                              <td
                                key={col.key}
                                style={{
                                  maxWidth: 240,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                  whiteSpace: 'nowrap',
                                }}
                              >
                                {bill.memo || '—'}
                              </td>
                            );
                          case 'dueDate':
                            return <td key={col.key}>{bill.dueDate}</td>;
                          case 'amount':
                            return (
                              <td
                                key={col.key}
                                style={{
                                  textAlign: 'right',
                                  fontWeight: 600,
                                  fontVariantNumeric: 'tabular-nums',
                                }}
                              >
                                ${bill.amount.toFixed(2)}
                              </td>
                            );
                          case 'attachments':
                            return (
                              <td key={col.key} style={{ textAlign: 'right' }}>
                                {bill.attachmentsCount > 0 ? (
                                  <span
                                    style={{
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 3,
                                      color: '#5a6355',
                                    }}
                                  >
                                    <span
                                      className="material-symbols-outlined"
                                      style={{ fontSize: 15 }}
                                    >
                                      attach_file
                                    </span>
                                    {bill.attachmentsCount}
                                  </span>
                                ) : (
                                  <span style={{ color: '#becab6' }}>—</span>
                                )}
                              </td>
                            );
                          default:
                            return <td key={col.key}>—</td>;
                        }
                      })}

                      {/* Action Cell */}
                      <td style={{ textAlign: 'right', paddingRight: 16, position: 'relative' }}>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          {bill.status === 'For review' && (
                            <button
                              type="button"
                              className={styles.popoverApplyBtn}
                              style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                              onClick={() => void handleApproveBill(bill.id)}
                            >
                              Approve
                            </button>
                          )}
                          {bill.status === 'Unpaid' && (
                            <button
                              type="button"
                              className={styles.popoverApplyBtn}
                              style={{ height: 26, fontSize: 11, padding: '0 8px' }}
                              onClick={() => void handleMarkAsPaid(bill.id)}
                            >
                              Pay
                            </button>
                          )}
                          <button
                            type="button"
                            data-row-menu-btn
                            className={styles.iconBtn}
                            style={{ width: 28, height: 28 }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setActiveRowMenuId(activeRowMenuId === bill.id ? null : bill.id);
                            }}
                          >
                            <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                              more_vert
                            </span>
                          </button>
                        </div>

                        {/* Row Action Popover */}
                        {activeRowMenuId === bill.id && (
                          <div
                            className={styles.rowMenu}
                            style={{ right: 16, top: 32, minWidth: 180 }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className={styles.rowMenuItem}
                              onClick={() => {
                                if (onOpenPeek) {
                                  onOpenPeek(`Bill ${bill.billNo} — ${bill.vendor}`, {
                                    Vendor: bill.vendor,
                                    'Bill No.': bill.billNo,
                                    'Bill Date': bill.billDate,
                                    'Due Date': bill.dueDate,
                                    Amount: `$${bill.amount.toFixed(2)}`,
                                    Category: bill.category,
                                    Source: bill.source,
                                    Status: bill.status,
                                    Memo: bill.memo,
                                  });
                                } else {
                                  setDetailId(bill.id);
                                }
                                setActiveRowMenuId(null);
                              }}
                            >
                              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                                visibility
                              </span>
                              View bill details
                            </button>
                            {bill.status === 'For review' && (
                              <button
                                type="button"
                                className={styles.rowMenuItem}
                                onClick={() => void handleApproveBill(bill.id)}
                              >
                                <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                                  check_circle
                                </span>
                                Approve to Unpaid
                              </button>
                            )}
                            {bill.status === 'Unpaid' && (
                              <button
                                type="button"
                                className={styles.rowMenuItem}
                                onClick={() => void handleMarkAsPaid(bill.id)}
                              >
                                <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                                  paid
                                </span>
                                Mark as Paid
                              </button>
                            )}
                            <button
                              type="button"
                              className={styles.rowMenuItem}
                              style={{ color: '#ba1a1a' }}
                              onClick={() => void handleDeleteBill(bill.id)}
                            >
                              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                                delete
                              </span>
                              Delete bill
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* ═══════════ PAGINATION ═══════════ */}
        <div className={styles.pagination}>
          <div>
            {filteredBills.length === 0
              ? '0 - 0 of 0 items'
              : `1 - ${filteredBills.length} of ${filteredBills.length} items`}
          </div>
          <div className={styles.paginationControls}>
            <button
              type="button"
              className={`${styles.iconBtn} ${styles.disabledIconBtn}`}
              disabled
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                chevron_left
              </span>
            </button>
            <span>Page</span>
            <input
              className={styles.pageInput}
              defaultValue="1"
              readOnly
            />
            <span>of 1</span>
            <button
              type="button"
              className={`${styles.iconBtn} ${styles.disabledIconBtn}`}
              disabled
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                chevron_right
              </span>
            </button>
            <button
              type="button"
              className={`${styles.iconBtn} ${styles.disabledIconBtn}`}
              disabled
            >
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                last_page
              </span>
            </button>
          </div>
        </div>
      </main>

      {/* ═══════════ CUSTOMIZE DRAWER ═══════════ */}
      <div
        className={`${styles.drawerScrim} ${isCustomizeOpen ? styles.drawerScrimOpen : ''}`}
        onClick={() => setIsCustomizeOpen(false)}
      />
      <aside
        className={`${styles.drawer} ${isCustomizeOpen ? styles.drawerOpen : ''}`}
        aria-label="Customize Table"
      >
        <div className={styles.drawerHeader}>
          <h2 className={styles.drawerTitle}>Customize</h2>
          <button
            type="button"
            className={styles.iconBtn}
            onClick={() => setIsCustomizeOpen(false)}
          >
            <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
              close
            </span>
          </button>
        </div>

        <div className={styles.drawerBody}>
          {/* Sort Section */}
          <div>
            <div className={styles.drawerSectionTitle}>
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                expand_less
              </span>
              Sort
            </div>
            <div className={styles.sortBox}>
              <div>
                <label className={styles.filterLabel}>Sort by</label>
                <div style={{ position: 'relative' }}>
                  <select
                    className={styles.fieldSelect}
                    value={sortBy}
                    onChange={(e) =>
                      setSortBy(
                        e.target.value as 'billDate' | 'dueDate' | 'amount' | 'vendor'
                      )
                    }
                  >
                    <option value="billDate">Bill Date</option>
                    <option value="dueDate">Due Date</option>
                    <option value="amount">Bill Amount</option>
                    <option value="vendor">Vendor</option>
                  </select>
                  <span
                    className="material-symbols-outlined"
                    style={{
                      position: 'absolute',
                      right: 10,
                      top: 10,
                      fontSize: 16,
                      color: '#5a6355',
                      pointerEvents: 'none',
                    }}
                  >
                    expand_more
                  </span>
                </div>
              </div>

              <div>
                <label className={styles.filterLabel}>Direction</label>
                <div style={{ position: 'relative' }}>
                  <select
                    className={styles.fieldSelect}
                    value={sortDirection}
                    onChange={(e) => setSortDirection(e.target.value as 'asc' | 'desc')}
                  >
                    <option value="desc">Descending</option>
                    <option value="asc">Ascending</option>
                  </select>
                  <span
                    className="material-symbols-outlined"
                    style={{
                      position: 'absolute',
                      right: 10,
                      top: 10,
                      fontSize: 16,
                      color: '#5a6355',
                      pointerEvents: 'none',
                    }}
                  >
                    expand_more
                  </span>
                </div>
              </div>
            </div>
            <button
              type="button"
              className={styles.addSortBtn}
              onClick={() => showToast('Secondary sort criteria added')}
            >
              <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
                add
              </span>
              Add sort
            </button>
          </div>

          {/* Rows Section */}
          <div>
            <div className={styles.drawerSectionTitle}>
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                expand_less
              </span>
              Rows
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label className={styles.filterLabel}>Rows per page</label>
                <div style={{ position: 'relative' }}>
                  <select
                    className={styles.fieldSelect}
                    value={rowsPerPage}
                    onChange={(e) => setRowsPerPage(Number(e.target.value))}
                  >
                    <option value={50}>50</option>
                    <option value={75}>75</option>
                    <option value={100}>100</option>
                  </select>
                  <span
                    className="material-symbols-outlined"
                    style={{
                      position: 'absolute',
                      right: 10,
                      top: 10,
                      fontSize: 16,
                      color: '#5a6355',
                      pointerEvents: 'none',
                    }}
                  >
                    expand_more
                  </span>
                </div>
              </div>

              <div>
                <label className={styles.filterLabel}>Row height</label>
                <div style={{ position: 'relative' }}>
                  <select
                    className={styles.fieldSelect}
                    value={rowHeight}
                    onChange={(e) => setRowHeight(e.target.value as 'Cozy' | 'Compact')}
                  >
                    <option value="Cozy">Cozy</option>
                    <option value="Compact">Compact</option>
                  </select>
                  <span
                    className="material-symbols-outlined"
                    style={{
                      position: 'absolute',
                      right: 10,
                      top: 10,
                      fontSize: 16,
                      color: '#5a6355',
                      pointerEvents: 'none',
                    }}
                  >
                    expand_more
                  </span>
                </div>
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  fontSize: 13,
                  cursor: 'pointer',
                  userSelect: 'none',
                }}
              >
                <input
                  type="checkbox"
                  checked={alternateRowColor}
                  onChange={(e) => setAlternateRowColor(e.target.checked)}
                  style={{ accentColor: '#0a6400' }}
                />
                Alternate row color
              </label>
            </div>
          </div>

          {/* Columns Section */}
          <div>
            <div className={styles.drawerSectionTitle}>
              <span className="material-symbols-outlined" style={{ fontSize: 18 }}>
                expand_less
              </span>
              Columns
            </div>
            <p style={{ fontSize: 11, color: '#5a6355', marginBottom: 12 }}>
              Drag to change the order of columns
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {columns.map((col) => (
                <div key={col.key} className={styles.columnOrderItem}>
                  <div className={styles.columnItemLeft}>
                    <span className={`material-symbols-outlined ${styles.dragHandle}`}>
                      drag_indicator
                    </span>
                    <input
                      type="checkbox"
                      checked={col.visible}
                      onChange={() => handleToggleColumn(col.key)}
                      style={{ accentColor: '#0a6400', cursor: 'pointer' }}
                    />
                    <span>{col.label}</span>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </aside>

      {/* ═══════════ MODALS ═══════════ */}

      {/* Create Bill Modal */}
      {isCreateModalOpen && (
        <div className={styles.modalBackdrop} onClick={() => setIsCreateModalOpen(false)}>
          <div
            className={styles.modalContent}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <h2 className={styles.modalTitle}>Add Bill</h2>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setIsCreateModalOpen(false)}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
                  close
                </span>
              </button>
            </div>

            <form onSubmit={(e) => void handleSaveNewBill(e)}>
              <div className={styles.modalBody}>
                {createError && (
                  <p style={{ fontSize: 13, color: '#ba1a1a', margin: '0 0 12px' }}>{createError}</p>
                )}
                <p style={{ fontSize: 12, color: '#5a6355', margin: '0 0 12px' }}>
                  Saved as a draft. Nothing posts to the ledger until you approve it.
                </p>
                <div className={styles.modalGrid}>
                  <div>
                    <label className={styles.modalLabel}>Vendor *</label>
                    <select
                      className={styles.fieldSelect}
                      value={newVendorId}
                      onChange={(e) => setNewVendorId(e.target.value)}
                      required
                    >
                      <option value="">— Choose a vendor —</option>
                      {vendors.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name}{v.openBalance > 0 ? ` — owes ${money(v.openBalance)}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={styles.modalLabel}>Bill Number</label>
                    <input
                      className={styles.fieldInput}
                      value={newBillNo}
                      onChange={(e) => setNewBillNo(e.target.value)}
                      placeholder="Auto (BILL-…)"
                    />
                  </div>
                  <div>
                    <label className={styles.modalLabel}>Bill Date</label>
                    <input
                      className={styles.fieldInput}
                      value={newBillDate}
                      onChange={(e) => setNewBillDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={styles.modalLabel}>Due Date</label>
                    <input
                      className={styles.fieldInput}
                      value={newDueDate}
                      onChange={(e) => setNewDueDate(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className={styles.modalLabel}>Category</label>
                    <select
                      className={styles.fieldSelect}
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                    >
                      <option value="Printing">Printing</option>
                      <option value="Shipping">Shipping</option>
                      <option value="Software">Software</option>
                      <option value="Office Supplies">Office Supplies</option>
                      <option value="Legal & Professional">Legal &amp; Professional</option>
                    </select>
                  </div>
                  <div>
                    <label className={styles.modalLabel}>Amount ($) *</label>
                    <input
                      className={styles.fieldInput}
                      type="number"
                      step="0.01"
                      min="0"
                      value={newAmount}
                      onChange={(e) => setNewAmount(e.target.value)}
                      required
                    />
                  </div>
                  <div className={styles.modalFullWidth}>
                    <label className={styles.modalLabel}>Memo / Notes</label>
                    <input
                      className={styles.fieldInput}
                      value={newMemo}
                      onChange={(e) => setNewMemo(e.target.value)}
                      placeholder="e.g. Q4 Packaging supplies"
                    />
                  </div>
                </div>
              </div>

              <div className={styles.modalFooter}>
                <button
                  type="button"
                  className={styles.popoverResetBtn}
                  onClick={() => setIsCreateModalOpen(false)}
                >
                  Cancel
                </button>
                <button type="submit" className={styles.popoverApplyBtn} disabled={savingBill}>
                  {savingBill ? 'Saving…' : 'Save bill'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Manage Email Settings Modal */}
      {isEmailSettingsOpen && (
        <div className={styles.modalBackdrop} onClick={() => setIsEmailSettingsOpen(false)}>
          <div
            className={styles.modalContent}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <h2 className={styles.modalTitle}>Manage Email Settings</h2>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setIsEmailSettingsOpen(false)}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
                  close
                </span>
              </button>
            </div>

            <div className={styles.modalBody}>
              <p style={{ fontSize: 13, color: '#5a6355', margin: 0 }}>
                Forward receipts and digital bills from your vendors or team to this private
                inbox address. Bills are scanned using automated extraction and placed into your
                &apos;For review&apos; queue.
              </p>

              <div>
                <label className={styles.modalLabel}>Your Ingestion Email Address</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    className={styles.fieldInput}
                    value="unsaid+expenses@assist.intuit.com"
                    readOnly
                  />
                  <button
                    type="button"
                    className={styles.popoverApplyBtn}
                    onClick={handleCopyEmail}
                  >
                    Copy
                  </button>
                </div>
              </div>

              <div>
                <label className={styles.modalLabel}>Sender Whitelist / Authorization</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input type="radio" name="email_auth" defaultChecked style={{ accentColor: '#0a6400' }} />
                    Anyone can forward bills to this address
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <input type="radio" name="email_auth" style={{ accentColor: '#0a6400' }} />
                    Only team members and invited users
                  </label>
                </div>
              </div>
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.popoverApplyBtn}
                onClick={() => {
                  setIsEmailSettingsOpen(false);
                  showToast('Email settings updated');
                }}
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* How to Manage Bills Modal */}
      {isHelpModalOpen && (
        <div className={styles.modalBackdrop} onClick={() => setIsHelpModalOpen(false)}>
          <div
            className={styles.modalContent}
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.modalHeader}>
              <h2 className={styles.modalTitle}>How to Manage Bills</h2>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setIsHelpModalOpen(false)}
              >
                <span className="material-symbols-outlined" style={{ fontSize: 20 }}>
                  close
                </span>
              </button>
            </div>

            <div className={styles.modalBody}>
              <div style={{ display: 'flex', gap: 12 }}>
                <span className="material-symbols-outlined" style={{ color: '#0a6400', fontSize: 28 }}>
                  document_scanner
                </span>
                <div>
                  <h4 style={{ margin: '0 0 4px 0', fontSize: 14, fontWeight: 600 }}>
                    1. Forward or upload invoices
                  </h4>
                  <p style={{ margin: 0, fontSize: 12, color: '#5a6355' }}>
                    Email invoices to your custom inbox or upload PDFs and images directly. OCR
                    extracts vendor, total amount, line items, and due dates.
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 12 }}>
                <span className="material-symbols-outlined" style={{ color: '#0a6400', fontSize: 28 }}>
                  fact_check
                </span>
                <div>
                  <h4 style={{ margin: '0 0 4px 0', fontSize: 14, fontWeight: 600 }}>
                    2. Review &amp; match
                  </h4>
                  <p style={{ margin: 0, fontSize: 12, color: '#5a6355' }}>
                    Bills appear in &apos;For review&apos;. Match them against open Purchase Orders
                    and assign expense categories.
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', gap: 12 }}>
                <span className="material-symbols-outlined" style={{ color: '#0a6400', fontSize: 28 }}>
                  payments
                </span>
                <div>
                  <h4 style={{ margin: '0 0 4px 0', fontSize: 14, fontWeight: 600 }}>
                    3. Approve and pay
                  </h4>
                  <p style={{ margin: 0, fontSize: 12, color: '#5a6355' }}>
                    Approved bills move to &apos;Unpaid&apos;. Schedule payments via ACH, card, or paper
                    check through &apos;Pay bills&apos;.
                  </p>
                </div>
              </div>
            </div>

            <div className={styles.modalFooter}>
              <button
                type="button"
                className={styles.popoverApplyBtn}
                onClick={() => setIsHelpModalOpen(false)}
              >
                Got it
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Local In-Screen Toast */}
      {localToastMessage && (
        <div className={styles.toast}>
          <span className="material-symbols-outlined" style={{ fontSize: 16 }}>
            check_circle
          </span>
          {localToastMessage}
        </div>
      )}
    </div>
  );
}

/* ── Bill detail ────────────────────────────────────────────────────────────
   Ledger-backed bill view (GET /api/accounting/bills/[id]): lines with
   their expense accounts, payments applied, and the posted journal.
   Submit posts Dr Expense / Cr 2050 A/P; Pay posts Dr A/P / Cr Bank. */

const detailLabel: React.CSSProperties = { fontSize: 12, color: '#5a6355' };
const detailInput: React.CSSProperties = {
  width: '100%', height: 34, padding: '0 10px', border: '1px solid #dad9dd',
  borderRadius: 6, fontSize: 13, background: '#fff',
};
const detailBtn: React.CSSProperties = {
  height: 34, padding: '0 14px', borderRadius: 6, border: '1px solid #dad9dd',
  background: '#fff', fontSize: 13, cursor: 'pointer',
};
const detailPrimaryBtn: React.CSSProperties = {
  ...detailBtn, background: '#0a6400', borderColor: '#0a6400', color: '#fff', fontWeight: 600,
};

function BillDetail({
  billId, onToast, onClose, onChanged,
}: {
  billId: string;
  onToast: (m: string) => void;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<ApiBillDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setDetail(await getBill(billId));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load bill');
    } finally {
      setLoading(false);
    }
  }, [billId]);

  useEffect(() => { void load(); }, [load]);

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); await load(); onChanged(); }
    catch (e) { onToast(`${label} failed: ${e instanceof Error ? e.message : 'unknown error'}`); }
    finally { setBusy(false); }
  };

  if (loading) return <main style={{ padding: '0 24px 48px' }}><p style={{ fontSize: 13 }}>Loading bill…</p></main>;
  if (error || !detail) {
    return (
      <main style={{ padding: '0 24px 48px' }}>
        <p style={{ fontSize: 13, color: '#ba1a1a' }}>{error || 'Bill not found.'}</p>
        <button type="button" style={detailBtn} onClick={onClose}>Back to bills</button>
      </main>
    );
  }

  const balance = Math.round((Number(detail.total) - Number(detail.amount_paid) - Number(detail.amount_credited)) * 100) / 100;
  const canSubmit = detail.status === 'draft';
  const canPay = balance > 0 && ['open', 'approved', 'partially_paid'].includes(detail.status);
  const canDelete = detail.status === 'draft';

  return (
    <main style={{ padding: '0 24px 48px' }}>
      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 16, padding: '12px 0 16px', flexWrap: 'wrap' }}>
        <div>
          <h1 style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>
            {detail.bill_number} — {detail.vendorName}
          </h1>
          <p style={{ fontSize: 13, color: '#5a6355', margin: '4px 0 0' }}>
            {billStatusLabel(detail.status)}
            {detail.posted_journal_id ? ` · Posted to the ledger (journal ${String(detail.posted_journal_id).slice(0, 8)})` : ' · Draft — nothing posted yet'}
          </p>
        </div>
        <button type="button" style={detailBtn} onClick={onClose}>Back to bills</button>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 16, maxWidth: 860, marginBottom: 24 }}>
        <div>
          <div style={detailLabel}>Bill date</div>
          <div style={{ fontSize: 13 }}>{detail.bill_date}</div>
        </div>
        <div>
          <div style={detailLabel}>Due date</div>
          <div style={{ fontSize: 13 }}>{detail.due_date}</div>
        </div>
        <div>
          <div style={detailLabel}>Total</div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{money(Number(detail.total))}</div>
        </div>
        <div>
          <div style={detailLabel}>Balance due</div>
          <div style={{ fontSize: 13, fontWeight: 600 }}>{money(balance)}</div>
        </div>
      </div>

      <h2 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 8px' }}>Lines</h2>
      <table style={{ width: '100%', maxWidth: 860, borderCollapse: 'collapse', fontSize: 13, marginBottom: 24 }}>
        <thead>
          <tr style={{ textAlign: 'left', color: '#5a6355' }}>
            <th style={{ padding: '6px 8px 6px 0' }}>Description</th>
            <th style={{ width: 60 }}>Qty</th>
            <th style={{ width: 110, textAlign: 'right' }}>Unit cost</th>
            <th style={{ width: 220 }}>Expense account</th>
            <th style={{ width: 110, textAlign: 'right' }}>Amount</th>
          </tr>
        </thead>
        <tbody>
          {detail.lines.map((l) => (
            <tr key={l.id}>
              <td style={{ padding: '6px 8px 6px 0' }}>{l.description}</td>
              <td>{Number(l.quantity)}</td>
              <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(Number(l.unit_cost))}</td>
              <td>{l.expenseAccountCode ? `${l.expenseAccountCode} — ${l.expenseAccountName}` : '—'}</td>
              <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(Number(l.line_subtotal))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div style={{ maxWidth: 860, display: 'flex', justifyContent: 'flex-end', gap: 24, fontSize: 13, marginBottom: 24 }}>
        <span>Subtotal <strong>{money(Number(detail.subtotal))}</strong></span>
        <span>Tax <strong>{money(Number(detail.tax_total))}</strong></span>
        <span>Paid <strong>{money(Number(detail.amount_paid))}</strong></span>
        <span>Balance <strong>{money(balance)}</strong></span>
      </div>

      {detail.payments.length > 0 && (
        <>
          <h2 style={{ fontSize: 14, fontWeight: 600, margin: '0 0 8px' }}>Payments</h2>
          <table style={{ width: '100%', maxWidth: 860, borderCollapse: 'collapse', fontSize: 13, marginBottom: 24 }}>
            <thead>
              <tr style={{ textAlign: 'left', color: '#5a6355' }}>
                <th style={{ padding: '6px 8px 6px 0' }}>Payment</th>
                <th style={{ width: 120 }}>Date</th>
                <th style={{ width: 120 }}>Method</th>
                <th style={{ width: 110, textAlign: 'right' }}>Amount</th>
              </tr>
            </thead>
            <tbody>
              {detail.payments.map((p) => (
                <tr key={p.id}>
                  <td style={{ padding: '6px 8px 6px 0' }}>{p.payment_number}</td>
                  <td>{p.payment_date}</td>
                  <td>{p.payment_method}</td>
                  <td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(Number(p.amount))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {canSubmit && (
          <button
            type="button" style={detailPrimaryBtn} disabled={busy}
            onClick={() => void run('Approve', async () => {
              const res = await submitBill(billId);
              onToast(`Bill ${detail.bill_number} posted to the ledger${res.alreadyPosted ? ' (already posted)' : ''}`);
            })}
          >
            {busy ? 'Working…' : 'Approve — post to ledger'}
          </button>
        )}
        {canPay && (
          <button
            type="button" style={detailPrimaryBtn} disabled={busy}
            onClick={() => void run('Pay', async () => {
              await payBill(billId, { amount: balance });
              onToast(`Bill ${detail.bill_number} paid in full (${money(balance)})`);
            })}
          >
            {busy ? 'Working…' : `Pay in full (${money(balance)})`}
          </button>
        )}
        {canDelete && (
          <button
            type="button" style={{ ...detailBtn, borderColor: '#ba1a1a', color: '#ba1a1a' }} disabled={busy}
            onClick={() => {
              if (!window.confirm(`Delete draft ${detail.bill_number}? This cannot be undone.`)) return;
              void run('Delete', async () => {
                await deleteBill(billId);
                onToast(`Bill ${detail.bill_number} deleted`);
                onClose();
              });
            }}
          >
            Delete draft
          </button>
        )}
      </div>
    </main>
  );
}
