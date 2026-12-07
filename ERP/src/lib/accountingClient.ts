/**
 * accountingClient — typed fetch client for the live accounting APIs
 * (ERP/src/app/api/accounting/*). Screens call these instead of the
 * platform store: every number and status here comes from the ledger,
 * not from seed data. The server computes all money; the client never
 * trusts a total it was handed.
 */

export interface ApiInvoiceRow {
  id: string;
  customerId: string;
  customerName: string;
  number: string;
  invoiceDate: string;
  dueDate: string;
  subtotal: number;
  taxTotal: number;
  total: number;
  amountPaid: number;
  amountCredited: number;
  balanceDue: number;
  status: string;
  terms: string | null;
  notes: string | null;
  postedJournalId: string | null;
  sentAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

export interface ApiInvoiceLine {
  id: string;
  line_no: number;
  description: string;
  quantity: number;
  unit_price: number;
  discount_amount: number;
  line_subtotal: number;
  tax_amount: number;
  revenue_account_id: string | null;
  revenueAccountCode: string | null;
  revenueAccountName: string | null;
  item_ref: string | null;
  service_date: string | null;
}

/** GET /api/accounting/invoices/[id] returns the raw row (snake_case). */
export interface ApiInvoiceDetail {
  id: string;
  customer_id: string;
  customerName: string;
  invoice_number: string;
  invoice_date: string;
  due_date: string;
  subtotal: number;
  tax_total: number;
  total: number;
  amount_paid: number;
  amount_credited: number;
  deposit_paid: number;
  status: string;
  terms: string | null;
  notes: string | null;
  posted_journal_id: string | null;
  sent_at: string | null;
  paid_at: string | null;
  created_at: string;
  lines: ApiInvoiceLine[];
}

export interface ApiCustomer {
  id: string;
  customer_number: string;
  legal_name: string;
  name: string;
  email: string | null;
  phone: string | null;
  payment_terms_days: number | null;
  external_customer_id: string | null;
  openBalance: number;
}

export interface ApiAccount {
  id: string;
  code: string;
  name: string;
  account_type: string;
  normal_balance: string;
  subtype: string | null;
  description: string | null;
  is_active: boolean;
  is_posting_allowed: boolean;
}

export interface ApiError {
  code: string;
  message: string;
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const body = (await res.json().catch(() => null)) as { data?: T; error?: ApiError } | null;
  if (!res.ok) {
    throw new Error(body?.error?.message || `Request failed (${res.status})`);
  }
  return (body?.data ?? body) as T;
}

const get = <T,>(path: string) => apiFetch<T>(path);
const post = <T,>(path: string, payload?: unknown) =>
  apiFetch<T>(path, { method: "POST", body: payload === undefined ? "{}" : JSON.stringify(payload) });

/** Sales Invoices (Frappe DocType) — list, newest first. */
export function listInvoices(params?: { customer_id?: string; status?: string }) {
  const q = new URLSearchParams();
  if (params?.customer_id) q.set("customer_id", params.customer_id);
  if (params?.status) q.set("status", params.status);
  const suffix = q.toString() ? `?${q}` : "";
  return apiFetch<{ data: ApiInvoiceRow[]; meta: { total: number; totalOpen: number } }>(
    `/api/accounting/invoices${suffix}`,
  );
}

export function getInvoice(id: string) {
  return get<ApiInvoiceDetail>(`/api/accounting/invoices/${encodeURIComponent(id)}`);
}

export interface CreateInvoiceLineInput {
  description: string;
  quantity: number;
  unit_price: number;
  revenue_account_code?: string;
}

export function createInvoice(body: {
  customer_id: string;
  invoice_date?: string;
  due_date?: string;
  terms?: string;
  notes?: string;
  tax_total?: number;
  items: CreateInvoiceLineInput[];
}) {
  return apiFetch<{ data: Record<string, unknown> }>("/api/accounting/invoices", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Post a draft invoice to the GL (Dr A/R / Cr Revenue). Idempotent. */
export function submitInvoice(id: string) {
  return post<{ id: string; status: string; postedJournalId: string; alreadyPosted?: boolean }>(
    `/api/accounting/invoices/${encodeURIComponent(id)}/submit`,
  );
}

export function recordInvoicePayment(
  id: string,
  body: { amount: number; payment_method?: string; payment_date?: string; reference?: string },
) {
  return post<{
    receiptId: string;
    receiptNumber: string;
    journalId: string;
    amount: number;
    amountPaid: number;
    balanceDue: number;
    status: string;
  }>(`/api/accounting/invoices/${encodeURIComponent(id)}/record-payment`, body);
}

/** Mark a posted invoice sent (records sent_at; no GL movement). */
export function sendInvoice(id: string) {
  return post<{ id: string; sentAt: string }>(
    `/api/accounting/invoices/${encodeURIComponent(id)}/send`,
  );
}

/**
 * Void an invoice. Drafts void directly; posted invoices with no
 * payments void by reversing their journal entry. Invoices with
 * payments cannot be voided — credit them instead.
 */
export function voidInvoice(id: string) {
  return post<{ id: string; status: string; reversalJournalId?: string | null }>(
    `/api/accounting/invoices/${encodeURIComponent(id)}/void`,
  );
}

/** Delete a draft invoice (and its lines). Posted invoices are never deleted. */
export async function deleteInvoice(id: string) {
  const res = await fetch(`/api/accounting/invoices/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const body = (await res.json().catch(() => null)) as { data?: unknown; error?: ApiError } | null;
  if (!res.ok) throw new Error(body?.error?.message || `Delete failed (${res.status})`);
  return body?.data;
}

/** Customer picker list (acct_customers) with each open A/R balance. */
export function listCustomers(q?: string) {
  const suffix = q ? `?q=${encodeURIComponent(q)}` : "";
  return apiFetch<{ data: ApiCustomer[]; meta: { total: number } }>(
    `/api/accounting/customers${suffix}`,
  );
}

/** Chart of Accounts rows, optionally filtered by type. */
export function listAccounts(type?: string) {
  const suffix = type ? `?type=${encodeURIComponent(type)}` : "";
  return apiFetch<{ data: ApiAccount[]; meta: { total: number } }>(
    `/api/accounting/chart-of-accounts${suffix}`,
  );
}

// ── Purchase Invoices (bills) ───────────────────────────────────────────────

export interface ApiBillRow {
  id: string;
  vendorId: string;
  vendorName: string;
  vendorNumber: string | null;
  number: string;
  billDate: string;
  dueDate: string;
  memo: string | null;
  source: string;
  category: string;
  subtotal: number;
  taxTotal: number;
  total: number;
  amountPaid: number;
  balanceDue: number;
  status: string;
  externalId: string | null;
  postedJournalId: string | null;
  createdAt: string;
}

export interface ApiBillLine {
  id: string;
  line_no: number;
  description: string;
  quantity: number;
  unit_cost: number;
  line_subtotal: number;
  tax_amount: number;
  expense_account_id: string | null;
  expenseAccountCode: string | null;
  expenseAccountName: string | null;
  purchase_order_ref: string | null;
  item_ref: string | null;
}

export interface ApiBillPayment {
  id: string;
  payment_number: string;
  payment_date: string;
  amount: number;
  payment_method: string;
  status: string;
  reference: string | null;
}

/** GET /api/accounting/bills/[id] returns the raw row (snake_case) plus lines. */
export interface ApiBillDetail {
  id: string;
  vendor_id: string;
  vendorName: string;
  bill_number: string;
  bill_date: string;
  due_date: string;
  subtotal: number;
  tax_total: number;
  total: number;
  amount_paid: number;
  amount_credited: number;
  status: string;
  posted_journal_id: string | null;
  created_at: string;
  lines: ApiBillLine[];
  payments: ApiBillPayment[];
}

export interface ApiVendor {
  id: string;
  vendor_number: string;
  legal_name: string;
  name: string;
  email: string | null;
  phone: string | null;
  payment_terms_days: number | null;
  openBalance: number;
}

/** Purchase Invoices (Frappe DocType) — list, due-date order. */
export function listBills(params?: { vendor_id?: string; status?: string }) {
  const q = new URLSearchParams();
  if (params?.vendor_id) q.set("vendor_id", params.vendor_id);
  if (params?.status) q.set("status", params.status);
  const suffix = q.toString() ? `?${q}` : "";
  return apiFetch<{ data: ApiBillRow[]; meta: { total: number; totalOpen: number } }>(
    `/api/accounting/bills${suffix}`,
  );
}

export function getBill(id: string) {
  return get<ApiBillDetail>(`/api/accounting/bills/${encodeURIComponent(id)}`);
}

export interface CreateBillLineInput {
  description: string;
  quantity: number;
  unit_cost: number;
  expense_account_code?: string;
}

export function createBill(body: {
  vendor_id: string;
  number?: string;
  bill_date?: string;
  due_date?: string;
  memo?: string;
  tax_total?: number;
  items: CreateBillLineInput[];
}) {
  return apiFetch<{ data: Record<string, unknown> }>("/api/accounting/bills", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

/** Post a draft bill to the GL (Dr Expense / Cr 2050 A/P). Idempotent. */
export function submitBill(id: string) {
  return post<{ id: string; status: string; postedJournalId: string; alreadyPosted?: boolean }>(
    `/api/accounting/bills/${encodeURIComponent(id)}/submit`,
  );
}

/** Pay a posted bill (Payment Entry: Dr 2050 A/P / Cr Bank). Amount is capped at the open balance server-side. */
export function payBill(
  id: string,
  body: { amount: number; payment_method?: string; payment_date?: string; cash_account_code?: string; reference?: string },
) {
  return post<{
    paymentId: string;
    paymentNumber: string;
    journalId: string;
    amount: number;
    amountPaid: number;
    balanceDue: number;
    status: string;
  }>(`/api/accounting/bills/${encodeURIComponent(id)}/pay`, body);
}

/** Delete a draft bill (and its lines). Posted bills are never deleted. */
export async function deleteBill(id: string) {
  const res = await fetch(`/api/accounting/bills/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
  const body = (await res.json().catch(() => null)) as { data?: unknown; error?: ApiError } | null;
  if (!res.ok) throw new Error(body?.error?.message || `Delete failed (${res.status})`);
  return body?.data;
}

/** Supplier picker list (acct_vendors) with each open A/P balance. */
export function listVendors(q?: string) {
  const suffix = q ? `?q=${encodeURIComponent(q)}` : "";
  return apiFetch<{ data: ApiVendor[]; meta: { total: number } }>(
    `/api/accounting/vendors${suffix}`,
  );
}

/**
 * Bills screen tabs: drafts land in 'For review' (review → approve →
 * pay funnel); posted, unpaid bills are payable, so they land in
 * 'Unpaid'. Void/cancelled bills fit no tab and are excluded by the
 * screen. Overdue is derived from the due date where shown.
 */
export function billTabStatus(row: ApiBillRow): "For review" | "Unpaid" | "Paid" {
  const s = row.status;
  if (s === "draft" || s === "pending_approval") return "For review";
  if (s === "paid") return "Paid";
  return "Unpaid";
}

/** Precise ledger status for the detail view. */
export function billStatusLabel(status: string): string {
  switch (status) {
    case "draft": return "Draft";
    case "pending_approval": return "Pending approval";
    case "approved": return "Approved";
    case "open": return "Open";
    case "partially_paid": return "Partially paid";
    case "paid": return "Paid";
    case "overdue": return "Overdue";
    case "void": return "Void";
    case "cancelled": return "Cancelled";
    default: return status;
  }
}

// ── Status buckets ───────────────────────────────────────────────────────────
/**
 * TableShell tabs match on the row's status field, so the screen buckets
 * the ledger status: posted/open/partially_paid are all still unpaid.
 * Overdue is derived here from the due date (the ledger stores the
 * posted status; the detail view shows the precise ledger status).
 */
export function invoiceTabStatus(row: ApiInvoiceRow): string {
  const s = row.status;
  if (s === "draft") return "Draft";
  if (s === "paid") return "Paid";
  if (s === "void" || s === "cancelled") return "Void";
  if (row.balanceDue > 0 && row.dueDate && row.dueDate < new Date().toISOString().slice(0, 10)) {
    return "Overdue";
  }
  return "Unpaid";
}

/** Precise ledger status for the detail view. */
export function invoiceStatusLabel(status: string): string {
  switch (status) {
    case "draft": return "Draft";
    case "posted": return "Posted";
    case "open": return "Open";
    case "partially_paid": return "Partially paid";
    case "paid": return "Paid";
    case "overdue": return "Overdue";
    case "void": return "Void";
    case "cancelled": return "Cancelled";
    default: return status;
  }
}

export const INVOICE_PAYMENT_METHODS = [
  "cash",
  "check",
  "ach",
  "wire",
  "card",
  "bank_transfer",
  "direct_debit",
  "virtual_card",
  "payment_link",
  "other",
] as const;

export const money = (n: number) => `$${Number(n || 0).toFixed(2)}`;
