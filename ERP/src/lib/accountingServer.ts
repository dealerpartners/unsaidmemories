/**
 * accountingServer.ts — double-entry engine for the ERP accounting APIs.
 *
 * Frappe DocTypes → Unsaid tables (all under the tenant's books):
 *   Chart of Accounts → acct_chart_of_accounts
 *   Sales Invoice     → acct_ar_invoices + acct_ar_invoice_lines
 *   Purchase Invoice  → acct_ap_bills + acct_ap_bill_lines
 *   Payment Entry     → acct_ar_receipts (+ applications) / acct_ap_payments (+ applications)
 *   Journal Entry     → acct_journal_entries + acct_journal_lines (+ acct_journal_batches)
 *   Customer          → acct_customers
 *   Supplier          → acct_vendors
 *   Customer Statement → acct_customer_statements
 *
 * Posting contract: sum(debits) MUST equal sum(credits) or the post is
 * rejected — checked here AND by the database (acct_validate_journal_entry).
 *
 * Why direct inserts instead of the acct_post_journal RPC: the RPC gates on
 * acct_is_tenant_member, which is false for the service-role key (no
 * auth.uid()), so the RPC raises "Tenant access denied" for every server
 * call. The insert path below writes batch + entry + lines as the service
 * role, then calls acct_validate_journal_entry, which flips the entry to
 * "posted" and sets its totals. Idempotency keys make replays safe.
 *
 * Live-book facts (verified 2026-12-06 against the tenant DB): the chart
 * holds 193 accounts; A/R is 1100, revenue is 4000 Sales Revenue, and
 * Accounts Payable is 2050 — NOT 2000 (live 2000 is Sales Tax Payable).
 * Bank accounts live in acct_bank_accounts: "Operating Checking" → GL
 * 1000 Cash, "Stripe Clearing" → 1010, "Reserve Savings" → 1020. There
 * is NO bank account on 1021 — payment routes resolve the bank account
 * for a GL code (see resolveBankAccount). Account codes are always
 * resolved from the live chart; customer/vendor rows carry their own
 * ar/ap account ids.
 */
import { supabaseAdmin, DEFAULT_TENANT_ID } from "./supabaseAdmin";

export type SB = ReturnType<typeof supabaseAdmin>;
export const TENANT_ID = DEFAULT_TENANT_ID;

export const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
export const todayISO = () => new Date().toISOString().slice(0, 10);

/** Error shape every accounting route returns. */
export function acctErr(code: string, message: string, status: number) {
  return Response.json(
    { error: { code, message, requestId: crypto.randomUUID() } },
    { status },
  );
}

/** Parse a JSON body; returns null (and the route must 400) on bad JSON. */
export async function readBody(req: Request): Promise<Record<string, unknown> | null> {
  try {
    const body = await req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

// ── Chart of Accounts ──────────────────────────────────────────────────────

export interface GlAccount {
  id: string;
  code: string;
  name: string;
  account_type: string;
  normal_balance: string;
  subtype: string | null;
  is_active: boolean;
  is_system: boolean;
}

export async function accountByCode(sb: SB, code: string): Promise<GlAccount | null> {
  const { data } = await sb
    .from("acct_chart_of_accounts")
    .select("id, code, name, account_type, normal_balance, subtype, is_active, is_system")
    .eq("tenant_id", TENANT_ID)
    .eq("code", String(code))
    .eq("is_active", true)
    .maybeSingle();
  return (data as GlAccount | null) ?? null;
}

export async function accountById(sb: SB, id: string): Promise<GlAccount | null> {
  const { data } = await sb
    .from("acct_chart_of_accounts")
    .select("id, code, name, account_type, normal_balance, subtype, is_active, is_system")
    .eq("tenant_id", TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  return (data as GlAccount | null) ?? null;
}

export async function accountMap(sb: SB): Promise<Map<string, GlAccount>> {
  const { data } = await sb
    .from("acct_chart_of_accounts")
    .select("id, code, name, account_type, normal_balance, subtype, is_active, is_system")
    .eq("tenant_id", TENANT_ID)
    .eq("is_active", true)
    .order("code");
  const map = new Map<string, GlAccount>();
  for (const a of (data || []) as GlAccount[]) map.set(a.code, a);
  return map;
}

// ── Book / period ──────────────────────────────────────────────────────────

/** Primary book + the open period covering the entry date. */
export async function resolveBookPeriod(
  sb: SB,
  entryDate: string,
): Promise<{ bookId: string; periodId: string; entityId: string }> {
  const { data: books } = await sb
    .from("acct_books")
    .select("id, entity_id, is_primary")
    .eq("tenant_id", TENANT_ID)
    .eq("active", true)
    .order("is_primary", { ascending: false })
    .limit(1);
  const book = (books || [])[0] as { id: string; entity_id: string } | undefined;
  if (!book) throw new Error("NO_BOOK: no active book for this tenant — seed the books first");

  const { data: periods } = await sb
    .from("acct_periods")
    .select("id, status")
    .eq("tenant_id", TENANT_ID)
    .eq("book_id", book.id)
    .lte("start_date", entryDate)
    .gte("end_date", entryDate)
    .in("status", ["open", "soft_closed"])
    .order("status", { ascending: true })
    .order("period_no", { ascending: true })
    .limit(1);
  const period = (periods || [])[0] as { id: string } | undefined;
  if (!period) throw new Error(`NO_PERIOD: no open period covers ${entryDate}`);
  return { bookId: book.id, periodId: period.id, entityId: book.entity_id };
}

// ── Journal posting ────────────────────────────────────────────────────────

export type JournalSource =
  | "manual" | "invoice" | "credit_memo" | "customer_receipt" | "vendor_bill"
  | "vendor_credit" | "vendor_payment" | "bank" | "expense" | "payroll"
  | "inventory" | "fixed_asset" | "lease" | "revenue_recognition" | "tax"
  | "allocation" | "intercompany" | "consolidation" | "opening_balance"
  | "recurring" | "import" | "integration" | "system";

export interface JournalLineInput {
  /** GL account code (e.g. "1100") or id — code preferred, id accepted. */
  accountCode?: string;
  accountId?: string;
  debit: number;
  credit: number;
  description?: string;
  customerId?: string | null;
  vendorId?: string | null;
}

export interface JournalEntryInput {
  source: JournalSource;
  sourceId?: string | null;
  reference?: string | null;
  memo: string;
  entryDate?: string;
  lines: JournalLineInput[];
  /** Replay-safe key, e.g. "invoice-submit:<uuid>". */
  idempotencyKey?: string | null;
}

/**
 * Post a balanced journal entry. Returns the entry id. Throws on
 * unbalanced lines, unknown accounts, missing book/period, or DB failure.
 * A failed line insert deletes the entry + batch it just created, so a
 * throw never leaves a half-posted entry behind.
 */
export async function postBalancedJournal(
  sb: SB,
  input: JournalEntryInput,
): Promise<string> {
  const lines = (input.lines || []).filter(
    (l) => round2(l.debit) !== 0 || round2(l.credit) !== 0,
  );
  if (lines.length < 2) throw new Error("JOURNAL_LINES: an entry needs at least 2 non-zero lines");
  const totalDebit = round2(lines.reduce((s, l) => s + Number(l.debit || 0), 0));
  const totalCredit = round2(lines.reduce((s, l) => s + Number(l.credit || 0), 0));
  if (totalDebit <= 0 || totalDebit !== totalCredit) {
    throw new Error(`JOURNAL_UNBALANCED: debits (${totalDebit}) != credits (${totalCredit})`);
  }
  for (const l of lines) {
    if ((Number(l.debit) || 0) < 0 || (Number(l.credit) || 0) < 0) {
      throw new Error("JOURNAL_NEGATIVE: line amounts cannot be negative");
    }
    if (Number(l.debit) > 0 && Number(l.credit) > 0) {
      throw new Error("JOURNAL_BOTH_SIDES: a line cannot have both a debit and a credit");
    }
  }

  // Idempotent replay: a batch with this key already posted returns its entry.
  if (input.idempotencyKey) {
    const { data: existing } = await sb
      .from("acct_journal_batches")
      .select("id")
      .eq("tenant_id", TENANT_ID)
      .eq("idempotency_key", input.idempotencyKey)
      .maybeSingle();
    if (existing) {
      const { data: entry } = await sb
        .from("acct_journal_entries")
        .select("id")
        .eq("batch_id", (existing as { id: string }).id)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle();
      if (entry) return (entry as { id: string }).id;
    }
  }

  // Resolve every account id up front so a bad code fails before any write.
  const byCode = await accountMap(sb);
  const resolved = lines.map((l) => {
    const acct = l.accountId
      ? null
      : byCode.get(String(l.accountCode || ""));
    if (l.accountId) return { ...l, accountId: l.accountId };
    if (!acct) throw new Error(`JOURNAL_BAD_ACCOUNT: no active GL account ${l.accountCode}`);
    return { ...l, accountId: acct.id };
  });

  const entryDate = input.entryDate || todayISO();
  const { bookId, periodId, entityId } = await resolveBookPeriod(sb, entryDate);

  const stamp = Date.now().toString(36).toUpperCase();
  const { data: batch, error: bErr } = await sb
    .from("acct_journal_batches")
    .insert({
      tenant_id: TENANT_ID,
      entity_id: entityId,
      book_id: bookId,
      batch_no: `B-${stamp}`,
      source: input.source,
      status: "approved",
      description: input.memo,
      idempotency_key: input.idempotencyKey || null,
    })
    .select("id")
    .single();
  if (bErr || !batch) throw new Error("BATCH_FAIL: " + (bErr?.message || "no batch id"));

  const { data: maxRow } = await sb
    .from("acct_journal_entries")
    .select("entry_no")
    .eq("tenant_id", TENANT_ID)
    .order("entry_no", { ascending: false })
    .limit(1)
    .maybeSingle();
  const entryNo = Number((maxRow as { entry_no?: number } | null)?.entry_no || 0) + 1;

  const { data: entry, error: eErr } = await sb
    .from("acct_journal_entries")
    .insert({
      tenant_id: TENANT_ID,
      entity_id: entityId,
      book_id: bookId,
      batch_id: (batch as { id: string }).id,
      period_id: periodId,
      entry_no: entryNo,
      entry_date: entryDate,
      posting_date: entryDate,
      source: input.source,
      source_id: input.sourceId || null,
      reference: input.reference || null,
      memo: input.memo,
      currency: "USD",
      total_debit: totalDebit,
      total_credit: totalCredit,
      status: "approved",
    })
    .select("id")
    .single();
  if (eErr || !entry) {
    await sb.from("acct_journal_batches").delete().eq("id", (batch as { id: string }).id);
    throw new Error("ENTRY_FAIL: " + (eErr?.message || "no entry id"));
  }
  const entryId = (entry as { id: string }).id;

  const { error: lErr } = await sb.from("acct_journal_lines").insert(
    resolved.map((l, i) => ({
      tenant_id: TENANT_ID,
      entity_id: entityId,
      journal_entry_id: entryId,
      line_no: i + 1,
      account_id: l.accountId,
      description: l.description || input.memo,
      debit: round2(l.debit),
      credit: round2(l.credit),
      customer_id: l.customerId || null,
      vendor_id: l.vendorId || null,
      dimensions: {},
    })),
  );
  if (lErr) {
    await sb.from("acct_journal_entries").delete().eq("id", entryId);
    await sb.from("acct_journal_batches").delete().eq("id", (batch as { id: string }).id);
    throw new Error("LINES_FAIL: " + lErr.message);
  }

  // Database-side validation: re-sums the lines, requires ≥ 2, flips the
  // entry to "posted" and stamps totals + posted_at.
  const { error: vErr } = await sb.rpc("acct_validate_journal_entry", { p_journal_id: entryId });
  if (vErr) {
    await sb.from("acct_journal_lines").delete().eq("journal_entry_id", entryId);
    await sb.from("acct_journal_entries").delete().eq("id", entryId);
    await sb.from("acct_journal_batches").delete().eq("id", (batch as { id: string }).id);
    throw new Error("VALIDATE_FAIL: " + vErr.message);
  }
  return entryId;
}

/**
 * Reverse a posted journal entry: a new balanced entry with every line
 * swapped, linked by reversal_of_id, and the original flipped to
 * "reversed". (The DB's acct_reverse_journal RPC is unusable from the
 * service role — it calls acct_post_journal, which is membership-gated.)
 */
export async function reverseJournalEntry(
  sb: SB,
  journalId: string,
  reversalDate?: string,
  memo?: string,
): Promise<string> {
  const { data: old } = await sb
    .from("acct_journal_entries")
    .select("id, entry_no, entry_date, currency, source, reference, memo, status, tenant_id")
    .eq("tenant_id", TENANT_ID)
    .eq("id", journalId)
    .maybeSingle();
  if (!old) throw new Error("JOURNAL_NOT_FOUND: no journal entry " + journalId);
  const oldRow = old as Record<string, unknown>;
  if (oldRow.status !== "posted") {
    throw new Error(`JOURNAL_NOT_POSTED: only a posted entry can be reversed (is ${oldRow.status})`);
  }
  const { data: oldLines } = await sb
    .from("acct_journal_lines")
    .select("account_id, description, debit, credit, customer_id, vendor_id")
    .eq("journal_entry_id", journalId)
    .order("line_no", { ascending: true });
  const lines = ((oldLines || []) as Record<string, unknown>[]).map((l) => ({
    accountId: String(l.account_id),
    debit: Number(l.credit || 0),
    credit: Number(l.debit || 0),
    description: `${memo || "Reversal"}: ${String(l.description || "")}`.slice(0, 500),
    customerId: (l.customer_id as string | null) || null,
    vendorId: (l.vendor_id as string | null) || null,
  }));
  const date = reversalDate || todayISO();
  const newId = await postBalancedJournal(sb, {
    source: "manual",
    sourceId: journalId,
    reference: `REV-${oldRow.entry_no}`,
    memo: memo || `Reversal of entry ${oldRow.entry_no}`,
    entryDate: date,
    lines,
    idempotencyKey: `journal-reverse:${journalId}:${date}`,
  });
  await sb.from("acct_journal_entries").update({ reversal_of_id: journalId }).eq("id", newId);
  await sb.from("acct_journal_entries").update({ status: "reversed" }).eq("id", journalId);
  return newId;
}

// ── Parties ────────────────────────────────────────────────────────────────

/**
 * TWO CUSTOMER ID SPACES — the live DB enforces this, so the code must
 * respect it:
 *   - Invoices (acct_ar_invoices.customer_id) MUST be a crm_customers id:
 *     the live trigger acct_invoice_before_write() raises "Customer not
 *     found for this company" otherwise, and it copies the email /
 *     bill-to address from that CRM row.
 *   - The accounting customer of record (acct_customers) carries the GL
 *     wiring: ar_account_id, default_revenue_account_id. Its
 *     external_customer_id IS the crm_customers id.
 * Callers may pass either id; resolveInvoiceCustomer returns both.
 */
export interface ResolvedCustomer {
  /** crm_customers id — what goes on the invoice. */
  crmId: string;
  /** acct_customers row — where the GL accounts live (may be null). */
  acctCustomer: Record<string, unknown> | null;
}

export async function resolveInvoiceCustomer(sb: SB, inputId: string): Promise<ResolvedCustomer | null> {
  // Input is an acct_customers id.
  const { data: byAcct } = await sb
    .from("acct_customers")
    .select("*")
    .eq("tenant_id", TENANT_ID)
    .eq("id", inputId)
    .maybeSingle();
  if (byAcct) {
    const row = byAcct as Record<string, unknown>;
    const crmId = row.external_customer_id ? String(row.external_customer_id) : null;
    if (crmId) {
      const { data: crm } = await sb
        .from("crm_customers")
        .select("id")
        .eq("tenant_id", TENANT_ID)
        .eq("id", crmId)
        .maybeSingle();
      if (crm) return { crmId, acctCustomer: row };
    }
    // acct row exists but has no live CRM twin — the trigger would reject it.
    return { crmId: "", acctCustomer: row };
  }
  // Input is a crm_customers id.
  const { data: crm } = await sb
    .from("crm_customers")
    .select("id")
    .eq("tenant_id", TENANT_ID)
    .eq("id", inputId)
    .maybeSingle();
  if (!crm) return null;
  const { data: acct } = await sb
    .from("acct_customers")
    .select("*")
    .eq("tenant_id", TENANT_ID)
    .eq("external_customer_id", inputId)
    .maybeSingle();
  return { crmId: inputId, acctCustomer: (acct as Record<string, unknown> | null) ?? null };
}

/** CRM display name for a crm_customers row. */
export function crmName(c: Record<string, unknown> | null | undefined): string {
  if (!c) return "—";
  if (c.company_name) return String(c.company_name);
  const person = [c.first_name, c.last_name].filter(Boolean).join(" ");
  return person || String(c.email || "—");
}

/** Names for a set of crm_customers ids. */
export async function crmNamesById(sb: SB, ids: string[]): Promise<Map<string, Record<string, unknown>>> {
  const map = new Map<string, Record<string, unknown>>();
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return map;
  const { data } = await sb
    .from("crm_customers")
    .select("id, first_name, last_name, company_name, email")
    .eq("tenant_id", TENANT_ID)
    .in("id", uniq);
  for (const c of (data || []) as Record<string, unknown>[]) map.set(String(c.id), c);
  return map;
}

export async function getCustomer(sb: SB, id: string) {
  const { data } = await sb.from("acct_customers").select("*").eq("tenant_id", TENANT_ID).eq("id", id).maybeSingle();
  return data as Record<string, unknown> | null;
}

/** acct_customers row for an invoice's CRM customer id. */
export async function getAcctCustomerForCrm(sb: SB, crmId: string) {
  const { data } = await sb
    .from("acct_customers")
    .select("*")
    .eq("tenant_id", TENANT_ID)
    .eq("external_customer_id", crmId)
    .maybeSingle();
  return data as Record<string, unknown> | null;
}

export async function getVendor(sb: SB, id: string) {
  const { data } = await sb.from("acct_vendors").select("*").eq("tenant_id", TENANT_ID).eq("id", id).maybeSingle();
  return data as Record<string, unknown> | null;
}

/** The A/R account for a customer: its own ar_account_id, else live 1100. */
export async function customerArAccount(sb: SB, customer: Record<string, unknown>): Promise<GlAccount> {
  if (customer.ar_account_id) {
    const acct = await accountById(sb, String(customer.ar_account_id));
    if (acct) return acct;
  }
  const acct = await accountByCode(sb, "1100");
  if (!acct) throw new Error("NO_AR_ACCOUNT: no 1100 Accounts Receivable account");
  return acct;
}

/** The A/P account for a vendor: its own ap_account_id, else live 2050. */
export async function vendorApAccount(sb: SB, vendor: Record<string, unknown>): Promise<GlAccount> {
  if (vendor.ap_account_id) {
    const acct = await accountById(sb, String(vendor.ap_account_id));
    if (acct) return acct;
  }
  const acct = await accountByCode(sb, "2050");
  if (!acct) throw new Error("NO_AP_ACCOUNT: no 2050 Accounts Payable account");
  return acct;
}

/** Default revenue account for a customer: its own, else live 4000 Sales Revenue. */
export async function customerRevenueAccount(sb: SB, customer: Record<string, unknown>): Promise<GlAccount> {
  if (customer.default_revenue_account_id) {
    const acct = await accountById(sb, String(customer.default_revenue_account_id));
    if (acct) return acct;
  }
  const acct = await accountByCode(sb, "4000");
  if (!acct) throw new Error("NO_REVENUE_ACCOUNT: no 4000 Sales Revenue account");
  return acct;
}

// ── Bank accounts ────────────────────────────────────────────────────────

/**
 * A Payment Entry moves money through a BANK account, not a bare GL code:
 * acct_ar_receipts.deposit_account_id and acct_ap_payments.cash_account_id
 * are FKs to acct_bank_accounts(id), and each bank account links to its GL
 * account via gl_account_id. Live: "Operating Checking" → GL 1000 Cash,
 * "Stripe Clearing" → 1010, "Reserve Savings" → 1020. There is NO bank
 * account on 1021, so a bare 1021 lookup fails the FK — resolve the bank
 * account first and journal against its GL account.
 */
export interface ResolvedBankAccount {
  bankAccount: Record<string, unknown>;
  glAccount: GlAccount;
}

export async function resolveBankAccount(sb: SB, glCode?: string | null): Promise<ResolvedBankAccount> {
  if (glCode) {
    const gl = await accountByCode(sb, glCode);
    if (!gl) throw new Error(`NO_BANK_ACCOUNT: no active GL account ${glCode}`);
    const { data: bank } = await sb
      .from("acct_bank_accounts")
      .select("*")
      .eq("tenant_id", TENANT_ID)
      .eq("gl_account_id", gl.id)
      .eq("is_active", true)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    if (!bank) throw new Error(`NO_BANK_ACCOUNT: no bank account is linked to GL account ${glCode} (${gl.name})`);
    return { bankAccount: bank as Record<string, unknown>, glAccount: gl };
  }
  // Default: the operating checking account, else the first active bank account.
  const { data: banks } = await sb
    .from("acct_bank_accounts")
    .select("*")
    .eq("tenant_id", TENANT_ID)
    .eq("is_active", true)
    .order("created_at", { ascending: true });
  const list = (banks || []) as Record<string, unknown>[];
  const bank = list.find((b) => b.account_type === "checking") || list[0];
  if (!bank) throw new Error("NO_BANK_ACCOUNT: no active bank account exists for this tenant");
  const gl = await accountById(sb, String(bank.gl_account_id));
  if (!gl) throw new Error("NO_BANK_ACCOUNT: the bank account's GL account is missing");
  return { bankAccount: bank, glAccount: gl };
}

// ── Balances / statuses ────────────────────────────────────────────────────

/** Amount still owed on an AR invoice or AP bill row. */
export function openBalance(row: { total: unknown; amount_paid: unknown; amount_credited: unknown; deposit_paid?: unknown }): number {
  return round2(
    Number(row.total || 0) - Number(row.amount_paid || 0) - Number(row.amount_credited || 0) - Number(row.deposit_paid || 0),
  );
}

/** Status after a payment: paid when nothing is owed, else partially_paid. */
export function statusAfterPayment(total: number, paid: number, credited: number, deposit: number): "paid" | "partially_paid" {
  return round2(paid + credited + deposit) >= round2(total) ? "paid" : "partially_paid";
}

/** Next document number: PREFIX-<max numeric suffix + 1>, starting at 1001. */
export async function nextDocNumber(sb: SB, table: string, column: string, prefix: string): Promise<string> {
  const { data } = await sb
    .from(table)
    .select(column)
    .eq("tenant_id", TENANT_ID)
    .order("created_at", { ascending: false })
    .limit(20);
  let max = 1000;
  for (const r of ((data || []) as unknown as Record<string, unknown>[])) {
    const n = parseInt(String(r[column] || "").replace(/\D/g, ""), 10);
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return `${prefix}-${max + 1}`;
}

/** Display name for an acct_customers / acct_vendors row. */
export function partyName(p: Record<string, unknown> | null | undefined): string {
  if (!p) return "—";
  return String(p.legal_name || p.display_name || p.company_name || "—");
}
