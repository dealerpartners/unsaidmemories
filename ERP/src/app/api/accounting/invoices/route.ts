import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, readBody, round2, todayISO, openBalance, nextDocNumber,
  resolveInvoiceCustomer, crmName, crmNamesById, customerRevenueAccount,
} from "@/lib/accountingServer";

/**
 * Sales Invoice (Frappe DocType) → acct_ar_invoices + acct_ar_invoice_lines.
 *
 * GET /api/accounting/invoices?customer_id=&status= — newest first, with
 * the customer name and the open balance on each row.
 */
export async function GET(req: NextRequest) {
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const customerId = searchParams.get("customer_id");
  const status = searchParams.get("status");

  let query = sb
    .from("acct_ar_invoices")
    .select("id, customer_id, invoice_number, invoice_date, due_date, subtotal, tax_total, total, amount_paid, amount_credited, deposit_paid, status, terms, notes, posted_journal_id, sent_at, paid_at, created_at")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("invoice_date", { ascending: false })
    .order("created_at", { ascending: false })
    .limit(200);
  if (customerId) query = query.eq("customer_id", customerId);
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return acctErr("INTERNAL", error.message, 500);
  const rows = (data || []) as Record<string, unknown>[];

  // Invoice customer_id is a crm_customers id (live trigger enforces it).
  const customerIds = [...new Set(rows.map((r) => String(r.customer_id)).filter(Boolean))];
  const names = await crmNamesById(sb, customerIds);

  return Response.json({
    data: rows.map((r) => ({
      id: r.id,
      customerId: r.customer_id,
      customerName: crmName(names.get(String(r.customer_id))),
      number: r.invoice_number,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      subtotal: Number(r.subtotal || 0),
      taxTotal: Number(r.tax_total || 0),
      total: Number(r.total || 0),
      amountPaid: Number(r.amount_paid || 0),
      amountCredited: Number(r.amount_credited || 0),
      balanceDue: openBalance(r as never),
      status: r.status,
      terms: r.terms,
      notes: r.notes,
      postedJournalId: r.posted_journal_id,
      sentAt: r.sent_at,
      paidAt: r.paid_at,
      createdAt: r.created_at,
    })),
    meta: {
      total: rows.length,
      // Only posted, unpaid invoices are receivables: drafts have not
      // been issued and void/cancelled ones are not owed.
      totalOpen: round2(
        rows
          .filter((r) => r.status !== "draft" && r.status !== "void" && r.status !== "cancelled")
          .reduce((s, r) => s + Math.max(0, openBalance(r as never)), 0),
      ),
    },
  });
}

/**
 * POST /api/accounting/invoices — create a Sales Invoice in DRAFT.
 * Totals are computed server-side from the lines; nothing the caller
 * sends for money is trusted. Each line posts to a revenue account:
 * per-line revenue_account_code, else the customer's default revenue
 * account, else 4000 Sales Revenue. Nothing is posted to the GL here —
 * submit (POST /[id]/submit) does the Dr A/R / Cr Revenue entry.
 *
 * Body: { customer_id, invoice_date?, due_date?, terms?, notes?,
 *         number?, items: [{ description, quantity, unit_price,
 *         revenue_account_code? }] }
 */
export async function POST(req: NextRequest) {
  const body = await readBody(req);
  if (!body) return acctErr("VALIDATION", "Invalid JSON body", 400);
  const customerId = String(body.customer_id || "");
  if (!customerId) return acctErr("VALIDATION", "customer_id is required", 400);
  const items = body.items as { description?: string; quantity?: number; unit_price?: number; revenue_account_code?: string }[] | undefined;
  if (!Array.isArray(items) || items.length === 0) {
    return acctErr("VALIDATION", "items (at least one line) is required", 400);
  }

  const sb = supabaseAdmin();
  // Accept an acct_customers id or a crm_customers id; the invoice row
  // itself carries the CRM id (the live before-write trigger requires a
  // crm_customers row and copies its email/address onto the invoice).
  const resolved = await resolveInvoiceCustomer(sb, customerId);
  if (!resolved) return acctErr("VALIDATION", `No customer ${customerId}`, 404);
  if (!resolved.crmId) {
    return acctErr("VALIDATION", `Customer ${customerId} has no CRM record — the invoice trigger requires one`, 422);
  }
  const defaultRevenue = await customerRevenueAccount(sb, resolved.acctCustomer || {});

  const { data: entity } = await sb
    .from("acct_entities")
    .select("id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!entity) return acctErr("NO_ENTITY", "No accounting entity exists for this tenant — seed the books first", 422);

  // Resolve + validate every line before writing anything.
  const resolvedLines: { description: string; quantity: number; unitPrice: number; lineSubtotal: number; revenueAccountId: string }[] = [];
  for (const [i, item] of items.entries()) {
    const description = String(item.description || "").trim();
    if (!description) return acctErr("VALIDATION", `items[${i}].description is required`, 400);
    const quantity = round2(Number(item.quantity ?? 1));
    const unitPrice = round2(Number(item.unit_price ?? 0));
    if (quantity <= 0) return acctErr("VALIDATION", `items[${i}].quantity must be positive`, 400);
    if (unitPrice < 0) return acctErr("VALIDATION", `items[${i}].unit_price cannot be negative`, 400);
    let revenueAccountId = defaultRevenue.id;
    if (item.revenue_account_code) {
      const { data: acct } = await sb
        .from("acct_chart_of_accounts")
        .select("id, account_type")
        .eq("tenant_id", DEFAULT_TENANT_ID)
        .eq("code", String(item.revenue_account_code))
        .eq("is_active", true)
        .maybeSingle();
      if (!acct) return acctErr("VALIDATION", `No active GL account ${item.revenue_account_code}`, 400);
      if ((acct as { account_type: string }).account_type !== "revenue") {
        return acctErr("VALIDATION", `Account ${item.revenue_account_code} is not a revenue account`, 400);
      }
      revenueAccountId = (acct as { id: string }).id;
    }
    resolvedLines.push({ description, quantity, unitPrice, lineSubtotal: round2(quantity * unitPrice), revenueAccountId });
  }
  const subtotal = round2(resolvedLines.reduce((s, l) => s + l.lineSubtotal, 0));
  const taxTotal = round2(Number(body.tax_total ?? 0));
  if (taxTotal < 0) return acctErr("VALIDATION", "tax_total cannot be negative", 400);
  const total = round2(subtotal + taxTotal);
  if (total <= 0) return acctErr("VALIDATION", "Invoice total must be positive", 400);

  const invoiceDate = String(body.invoice_date || todayISO());
  const dueDate = String(body.due_date || invoiceDate);
  const number = String(body.number || "") || (await nextDocNumber(sb, "acct_ar_invoices", "invoice_number", "INV"));

  const { data: invoice, error } = await sb
    .from("acct_ar_invoices")
    .insert({
      tenant_id: DEFAULT_TENANT_ID,
      entity_id: (entity as { id: string }).id,
      customer_id: resolved.crmId,
      source_customer_id: customerId,
      invoice_number: number,
      invoice_date: invoiceDate,
      due_date: dueDate,
      currency: "USD",
      subtotal,
      tax_total: taxTotal,
      discount_total: 0,
      total,
      amount_paid: 0,
      amount_credited: 0,
      deposit_paid: 0,
      status: "draft",
      terms: (body.terms as string) || null,
      notes: (body.notes as string) || null,
      source_system: "erp",
    })
    .select("*")
    .single();
  if (error || !invoice) return acctErr("INTERNAL", error?.message || "insert failed", 500);
  const invoiceId = (invoice as { id: string }).id;

  const { error: lErr } = await sb.from("acct_ar_invoice_lines").insert(
    resolvedLines.map((l, i) => ({
      tenant_id: DEFAULT_TENANT_ID,
      invoice_id: invoiceId,
      line_no: i + 1,
      description: l.description,
      quantity: l.quantity,
      unit_price: l.unitPrice,
      discount_amount: 0,
      line_subtotal: l.lineSubtotal,
      tax_amount: 0,
      revenue_account_id: l.revenueAccountId,
      dimensions: {},
    })),
  );
  if (lErr) {
    await sb.from("acct_ar_invoices").delete().eq("id", invoiceId);
    return acctErr("INTERNAL", lErr.message, 500);
  }
  return Response.json(
    { data: { ...invoice, balance_due: total, items: resolvedLines } },
    { status: 201 },
  );
}
