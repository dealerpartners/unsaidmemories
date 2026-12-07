import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, readBody, round2, openBalance, nextDocNumber, getCustomer, crmName, crmNamesById, resolveInvoiceCustomer, partyName,
} from "@/lib/accountingServer";

/**
 * Customer Statement (Frappe DocType) → acct_customer_statements.
 *
 * GET /api/accounting/statements?customer_id= — newest first, with the
 * customer name on each row.
 *
 * POST /api/accounting/statements — generate a statement for a customer
 * and period. Opening balance = invoiced before the period minus
 * received before the period; charges = invoices in the period;
 * payments = receipts in the period; closing = opening + charges −
 * payments − credits. Aging buckets come from the open invoices'
 * due dates against the period end. The statement is stored as a draft.
 *
 * Body: { customer_id, period_start, period_end }
 */
export async function GET(req: NextRequest) {
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const customerId = searchParams.get("customer_id");
  // Statement customer_id is a crm_customers id (FK); accept either id space.
  let crmFilter: string | null = null;
  if (customerId) {
    const resolved = await resolveInvoiceCustomer(sb, customerId);
    crmFilter = resolved?.crmId || customerId;
  }
  let query = sb
    .from("acct_customer_statements")
    .select("*")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("period_end", { ascending: false })
    .limit(100);
  if (crmFilter) query = query.eq("customer_id", crmFilter);
  const { data, error } = await query;
  if (error) return acctErr("INTERNAL", error.message, 500);
  const rows = (data || []) as Record<string, unknown>[];
  // Statement customer_id is a CRM id — names come from crm_customers.
  const names = await crmNamesById(sb, rows.map((r) => String(r.customer_id)));
  return Response.json({
    data: rows.map((r) => ({
      ...r,
      customerName: crmName(names.get(String(r.customer_id))),
    })),
    meta: { total: rows.length },
  });
}

export async function POST(req: NextRequest) {
  const body = await readBody(req);
  if (!body) return acctErr("VALIDATION", "Invalid JSON body", 400);
  const customerId = String(body.customer_id || "");
  const periodStart = String(body.period_start || "");
  const periodEnd = String(body.period_end || "");
  if (!customerId) return acctErr("VALIDATION", "customer_id is required", 400);
  if (!periodStart || !periodEnd) return acctErr("VALIDATION", "period_start and period_end are required", 400);
  if (periodStart > periodEnd) return acctErr("VALIDATION", "period_start must be on or before period_end", 400);

  const sb = supabaseAdmin();
  const customer = await getCustomer(sb, customerId);
  if (!customer) return acctErr("VALIDATION", `No customer ${customerId}`, 404);
  // The statement row carries the CRM customer id (FK to crm_customers) —
  // resolve the caller's id the same way the invoice routes do.
  const resolved = await resolveInvoiceCustomer(sb, customerId);
  if (!resolved?.crmId) {
    return acctErr("VALIDATION", `Customer ${customerId} has no CRM record — the statement FK requires one`, 422);
  }
  const crmId = resolved.crmId;
  // Invoices + receipts carry the CRM customer id (live trigger); match
  // both id spaces so legacy rows keyed either way are still counted.
  const customerKeys = [customerId, crmId];

  const { data: invoices } = await sb
    .from("acct_ar_invoices")
    .select("id, invoice_number, invoice_date, due_date, total, amount_paid, amount_credited, deposit_paid, status")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .in("customer_id", customerKeys)
    .neq("status", "void")
    .neq("status", "cancelled")
    .neq("status", "draft")
    .order("invoice_date", { ascending: true });
  const invRows = (invoices || []) as Record<string, unknown>[];

  const { data: receipts } = await sb
    .from("acct_ar_receipts")
    .select("id, receipt_number, receipt_date, amount, status")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .in("customer_id", customerKeys)
    .eq("status", "succeeded")
    .order("receipt_date", { ascending: true });
  const rcpRows = (receipts || []) as Record<string, unknown>[];

  const invoicedBefore = round2(
    invRows.filter((i) => String(i.invoice_date) < periodStart).reduce((s, i) => s + Number(i.total || 0), 0),
  );
  const creditedBefore = round2(
    invRows.filter((i) => String(i.invoice_date) < periodStart).reduce((s, i) => s + Number(i.amount_credited || 0), 0),
  );
  const receivedBefore = round2(
    rcpRows.filter((r) => String(r.receipt_date) < periodStart).reduce((s, r) => s + Number(r.amount || 0), 0),
  );
  const openingBalance = round2(invoicedBefore - creditedBefore - receivedBefore);

  const chargesTotal = round2(
    invRows.filter((i) => String(i.invoice_date) >= periodStart && String(i.invoice_date) <= periodEnd)
      .reduce((s, i) => s + Number(i.total || 0), 0),
  );
  const paymentsTotal = round2(
    rcpRows.filter((r) => String(r.receipt_date) >= periodStart && String(r.receipt_date) <= periodEnd)
      .reduce((s, r) => s + Number(r.amount || 0), 0),
  );
  const creditsTotal = round2(
    invRows.filter((i) => String(i.invoice_date) >= periodStart && String(i.invoice_date) <= periodEnd)
      .reduce((s, i) => s + Number(i.amount_credited || 0), 0),
  );
  const closingBalance = round2(openingBalance + chargesTotal - paymentsTotal - creditsTotal);

  // Aging against the period end, from invoices still open at period end.
  const end = new Date(periodEnd + "T12:00:00Z").getTime();
  const day = 86400000;
  const aging = { current: 0, d1_30: 0, d31_60: 0, d61_90: 0, over90: 0 };
  const openLines: Record<string, unknown>[] = [];
  for (const i of invRows) {
    const bal = openBalance(i as never);
    if (bal <= 0) continue;
    // Open at period end: the balance still owed. (Receipts are
    // customer-level, so aging uses the invoice's current open balance.)
    const due = new Date(String(i.due_date) + "T12:00:00Z").getTime();
    const daysPastDue = Math.floor((end - due) / day);
    if (daysPastDue <= 0) aging.current = round2(aging.current + bal);
    else if (daysPastDue <= 30) aging.d1_30 = round2(aging.d1_30 + bal);
    else if (daysPastDue <= 60) aging.d31_60 = round2(aging.d31_60 + bal);
    else if (daysPastDue <= 90) aging.d61_90 = round2(aging.d61_90 + bal);
    else aging.over90 = round2(aging.over90 + bal);
    openLines.push({
      invoiceId: i.id,
      number: i.invoice_number,
      invoiceDate: i.invoice_date,
      dueDate: i.due_date,
      total: Number(i.total || 0),
      balanceDue: bal,
      status: i.status,
    });
  }

  const statementNumber = await nextDocNumber(sb, "acct_customer_statements", "statement_number", "STMT");
  const { data: statement, error } = await sb
    .from("acct_customer_statements")
    .insert({
      tenant_id: DEFAULT_TENANT_ID,
      customer_id: crmId,
      statement_number: statementNumber,
      period_start: periodStart,
      period_end: periodEnd,
      opening_balance: openingBalance,
      charges_total: chargesTotal,
      payments_total: paymentsTotal,
      credits_total: creditsTotal,
      closing_balance: closingBalance,
      aging_current: aging.current,
      aging_1_30: aging.d1_30,
      aging_31_60: aging.d31_60,
      aging_61_90: aging.d61_90,
      aging_over_90: aging.over90,
      status: "draft",
    })
    .select("*")
    .single();
  if (error || !statement) return acctErr("INTERNAL", error?.message || "insert failed", 500);
  return Response.json(
    { data: { ...statement, customerName: partyName(customer), openInvoices: openLines } },
    { status: 201 },
  );
}
