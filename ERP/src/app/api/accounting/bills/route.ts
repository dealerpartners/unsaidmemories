import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import {
  acctErr, readBody, round2, todayISO, openBalance, nextDocNumber,
  getVendor, partyName,
} from "@/lib/accountingServer";

/**
 * Purchase Invoice (Frappe DocType) → acct_ap_bills + acct_ap_bill_lines.
 *
 * GET /api/accounting/bills?vendor_id=&status= — due-date order, with the
 * vendor name and the paid/open amounts on each row.
 */
export async function GET(req: NextRequest) {
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const vendorId = searchParams.get("vendor_id");
  const status = searchParams.get("status");

  let query = sb
    .from("acct_ap_bills")
    .select("id, vendor_id, bill_number, bill_date, due_date, subtotal, tax_total, total, amount_paid, amount_credited, status, external_id, posted_journal_id, created_at, memo, source")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("due_date", { ascending: true })
    .limit(200);
  if (vendorId) query = query.eq("vendor_id", vendorId);
  if (status) query = query.eq("status", status);

  const { data, error } = await query;
  if (error) return acctErr("INTERNAL", error.message, 500);
  const rows = (data || []) as Record<string, unknown>[];

  const vendorIds = [...new Set(rows.map((r) => String(r.vendor_id)).filter(Boolean))];
  const { data: vendors } = vendorIds.length
    ? await sb.from("acct_vendors").select("id, legal_name, vendor_number").eq("tenant_id", DEFAULT_TENANT_ID).in("id", vendorIds)
    : { data: [] };
  const byId = new Map(((vendors || []) as Record<string, unknown>[]).map((v) => [String(v.id), v]));

  // Paid amounts come from the payment applications (amount_paid on the
  // bill row is a denormalized copy — trust the applications, not the row).
  const billIds = rows.map((r) => String(r.id));
  const paidByBill = new Map<string, number>();
  const categoryByBill = new Map<string, string>();
  if (billIds.length) {
    const { data: apps } = await sb
      .from("acct_ap_payment_applications")
      .select("bill_id, applied_amount")
      .in("bill_id", billIds);
    for (const a of (apps || []) as Record<string, unknown>[]) {
      paidByBill.set(String(a.bill_id), round2((paidByBill.get(String(a.bill_id)) || 0) + Number(a.applied_amount || 0)));
    }
    // Category is the first line's description — the screen groups and
    // filters bills by it, and the list endpoint is its only source.
    const { data: lines } = await sb
      .from("acct_ap_bill_lines")
      .select("bill_id, line_no, description")
      .in("bill_id", billIds)
      .order("line_no", { ascending: true });
    for (const l of (lines || []) as Record<string, unknown>[]) {
      const key = String(l.bill_id);
      if (!categoryByBill.has(key)) categoryByBill.set(key, String(l.description || "Uncategorized"));
    }
  }

  return Response.json({
    data: rows.map((r) => {
      const paid = paidByBill.get(String(r.id)) ?? Number(r.amount_paid || 0);
      return {
        id: r.id,
        vendorId: r.vendor_id,
        vendorName: partyName(byId.get(String(r.vendor_id)) as Record<string, unknown> | undefined),
        vendorNumber: (byId.get(String(r.vendor_id)) as Record<string, unknown> | undefined)?.vendor_number || null,
        number: r.bill_number,
        billDate: r.bill_date,
        dueDate: r.due_date,
        memo: (r as Record<string, unknown>).memo as string | null ?? null,
        source: (r as Record<string, unknown>).source as string | null ?? "manual",
        category: categoryByBill.get(String(r.id)) || "Uncategorized",
        subtotal: Number(r.subtotal || 0),
        taxTotal: Number(r.tax_total || 0),
        total: Number(r.total || 0),
        amountPaid: paid,
        balanceDue: round2(Number(r.total || 0) - paid - Number(r.amount_credited || 0)),
        status: r.status,
        externalId: r.external_id,
        postedJournalId: r.posted_journal_id,
        createdAt: r.created_at,
      };
    }),
    meta: {
      total: rows.length,
      // Only posted, unpaid bills are payables: drafts/approvals have
      // not been issued and void bills are not owed.
      totalOpen: round2(
        rows
          .filter((r) => !["draft", "pending_approval", "approved", "void"].includes(String(r.status)))
          .reduce((s, r) => s + Math.max(0, openBalance({ ...r, deposit_paid: 0 } as never)), 0),
      ),
    },
  });
}

/**
 * POST /api/accounting/bills — create a Purchase Invoice in DRAFT.
 * Totals are computed server-side from the lines. Each line posts to an
 * expense account: per-line expense_account_code, else the vendor's
 * default expense account, else 5000 Cost of Goods Sold (supplier bills
 * for blanks/merch are cost of goods). Nothing is posted to the GL here —
 * submit (POST /[id]/submit) does the Dr Expense / Cr A/P entry.
 *
 * Body: { vendor_id, bill_date?, due_date?, number?, memo?,
 *         items: [{ description, quantity, unit_cost, expense_account_code? }] }
 */
export async function POST(req: NextRequest) {
  const body = await readBody(req);
  if (!body) return acctErr("VALIDATION", "Invalid JSON body", 400);
  const vendorId = String(body.vendor_id || "");
  if (!vendorId) return acctErr("VALIDATION", "vendor_id is required", 400);
  const items = body.items as { description?: string; quantity?: number; unit_cost?: number; expense_account_code?: string }[] | undefined;
  if (!Array.isArray(items) || items.length === 0) {
    return acctErr("VALIDATION", "items (at least one line) is required", 400);
  }

  const sb = supabaseAdmin();
  const vendor = await getVendor(sb, vendorId);
  if (!vendor) return acctErr("VALIDATION", `No vendor ${vendorId}`, 404);

  const { data: entity } = await sb
    .from("acct_entities")
    .select("id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!entity) return acctErr("NO_ENTITY", "No accounting entity exists for this tenant — seed the books first", 422);

  const resolvedLines: { description: string; quantity: number; unitCost: number; lineSubtotal: number; expenseAccountId: string }[] = [];
  for (const [i, item] of items.entries()) {
    const description = String(item.description || "").trim();
    if (!description) return acctErr("VALIDATION", `items[${i}].description is required`, 400);
    const quantity = round2(Number(item.quantity ?? 1));
    const unitCost = round2(Number(item.unit_cost ?? 0));
    if (quantity <= 0) return acctErr("VALIDATION", `items[${i}].quantity must be positive`, 400);
    if (unitCost < 0) return acctErr("VALIDATION", `items[${i}].unit_cost cannot be negative`, 400);
    let expenseAccountId: string | null = null;
    if (item.expense_account_code) {
      const { data: acct } = await sb
        .from("acct_chart_of_accounts")
        .select("id, account_type")
        .eq("tenant_id", DEFAULT_TENANT_ID)
        .eq("code", String(item.expense_account_code))
        .eq("is_active", true)
        .maybeSingle();
      if (!acct) return acctErr("VALIDATION", `No active GL account ${item.expense_account_code}`, 400);
      if ((acct as { account_type: string }).account_type !== "expense") {
        return acctErr("VALIDATION", `Account ${item.expense_account_code} is not an expense account`, 400);
      }
      expenseAccountId = (acct as { id: string }).id;
    }
    if (!expenseAccountId && vendor.default_expense_account_id) {
      expenseAccountId = String(vendor.default_expense_account_id);
    }
    if (!expenseAccountId) {
      const { data: cogs } = await sb
        .from("acct_chart_of_accounts")
        .select("id")
        .eq("tenant_id", DEFAULT_TENANT_ID)
        .eq("code", "5000")
        .eq("is_active", true)
        .maybeSingle();
      if (!cogs) return acctErr("NO_EXPENSE_ACCOUNT", "No 5000 Cost of Goods Sold account — set expense_account_code per line", 422);
      expenseAccountId = (cogs as { id: string }).id;
    }
    resolvedLines.push({ description, quantity, unitCost, lineSubtotal: round2(quantity * unitCost), expenseAccountId });
  }
  const subtotal = round2(resolvedLines.reduce((s, l) => s + l.lineSubtotal, 0));
  const taxTotal = round2(Number(body.tax_total ?? 0));
  if (taxTotal < 0) return acctErr("VALIDATION", "tax_total cannot be negative", 400);
  const total = round2(subtotal + taxTotal);
  if (total <= 0) return acctErr("VALIDATION", "Bill total must be positive", 400);

  const billDate = String(body.bill_date || todayISO());
  const dueDate = String(body.due_date || billDate);
  const number = String(body.number || "") || (await nextDocNumber(sb, "acct_ap_bills", "bill_number", "BILL"));
  // memo is a live column on acct_ap_bills (see migration
  // 20261207023000); the create form offers it and the list shows it.
  const memo = String(body.memo || "").trim() || null;

  const { data: bill, error } = await sb
    .from("acct_ap_bills")
    .insert({
      tenant_id: DEFAULT_TENANT_ID,
      entity_id: (entity as { id: string }).id,
      vendor_id: vendorId,
      bill_number: number,
      bill_date: billDate,
      due_date: dueDate,
      currency: "USD",
      subtotal,
      tax_total: taxTotal,
      discount_total: 0,
      total,
      amount_paid: 0,
      amount_credited: 0,
      status: "draft",
      source_system: "erp",
      memo,
    })
    .select("*")
    .single();
  if (error || !bill) return acctErr("INTERNAL", error?.message || "insert failed", 500);
  const billId = (bill as { id: string }).id;

  const { error: lErr } = await sb.from("acct_ap_bill_lines").insert(
    resolvedLines.map((l, i) => ({
      tenant_id: DEFAULT_TENANT_ID,
      bill_id: billId,
      line_no: i + 1,
      description: l.description,
      quantity: l.quantity,
      unit_cost: l.unitCost,
      line_subtotal: l.lineSubtotal,
      tax_amount: 0,
      expense_account_id: l.expenseAccountId,
      dimensions: {},
    })),
  );
  if (lErr) {
    await sb.from("acct_ap_bills").delete().eq("id", billId);
    return acctErr("INTERNAL", lErr.message, 500);
  }
  return Response.json(
    { data: { ...bill, balance_due: total, items: resolvedLines } },
    { status: 201 },
  );
}
