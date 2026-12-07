import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import { acctErr, partyName } from "@/lib/accountingServer";

/** GET /api/accounting/bills/[id] — one Purchase Invoice with its lines. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();
  const { data: bill, error } = await sb
    .from("acct_ap_bills")
    .select("*")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!bill) return acctErr("NOT_FOUND", `No bill ${id}`, 404);

  const { data: lines } = await sb
    .from("acct_ap_bill_lines")
    .select("id, line_no, description, quantity, unit_cost, line_subtotal, tax_amount, expense_account_id, purchase_order_ref, item_ref")
    .eq("bill_id", id)
    .order("line_no", { ascending: true });
  const lineRows = (lines || []) as Record<string, unknown>[];
  const acctIds = [...new Set(lineRows.map((l) => String(l.expense_account_id)).filter(Boolean))];
  const { data: accts } = acctIds.length
    ? await sb.from("acct_chart_of_accounts").select("id, code, name").eq("tenant_id", DEFAULT_TENANT_ID).in("id", acctIds)
    : { data: [] };
  const acctById = new Map(((accts || []) as Record<string, unknown>[]).map((a) => [String(a.id), a]));

  const { data: vendor } = await sb
    .from("acct_vendors")
    .select("id, legal_name, vendor_number, email")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", String((bill as Record<string, unknown>).vendor_id))
    .maybeSingle();

  const { data: apps } = await sb
    .from("acct_ap_payment_applications")
    .select("payment_id, applied_amount")
    .eq("bill_id", id);
  const { data: payments } = (apps || []).length
    ? await sb
        .from("acct_ap_payments")
        .select("id, payment_number, payment_date, amount, payment_method, status, reference")
        .in("id", (apps as Record<string, unknown>[]).map((a) => String(a.payment_id)))
    : { data: [] };

  return Response.json({
    data: {
      ...bill,
      vendorName: partyName(vendor as Record<string, unknown> | null),
      lines: lineRows.map((l) => ({
        ...l,
        expenseAccountCode: (acctById.get(String(l.expense_account_id)) as Record<string, unknown> | undefined)?.code || null,
        expenseAccountName: (acctById.get(String(l.expense_account_id)) as Record<string, unknown> | undefined)?.name || null,
      })),
      payments: (payments || []) as Record<string, unknown>[],
    },
  });
}

/** DELETE /api/accounting/bills/[id] — delete a DRAFT Purchase Invoice (and its lines). Posted bills are never deleted — void them instead. */
export async function DELETE(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();
  const { data: bill, error } = await sb
    .from("acct_ap_bills")
    .select("id, bill_number, status")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!bill) return acctErr("NOT_FOUND", `No bill ${id}`, 404);
  if ((bill as Record<string, unknown>).status !== "draft") {
    return acctErr(
      "VALIDATION",
      `Only a draft bill can be deleted (is ${(bill as Record<string, unknown>).status})`,
      409,
    );
  }
  const { error: lErr } = await sb.from("acct_ap_bill_lines").delete().eq("bill_id", id);
  if (lErr) return acctErr("INTERNAL", lErr.message, 500);
  const { error: dErr } = await sb.from("acct_ap_bills").delete().eq("id", id);
  if (dErr) return acctErr("INTERNAL", dErr.message, 500);
  return Response.json({ data: { id, deleted: true } });
}
