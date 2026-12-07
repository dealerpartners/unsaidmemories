import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import { acctErr, round2, openBalance, partyName } from "@/lib/accountingServer";

/**
 * GET /api/accounting/customers — Customer (Frappe DocType) picker list
 * for the invoice + statement views, with each customer's open A/R
 * balance (posted invoices minus payments/credits).
 */
export async function GET(req: NextRequest) {
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim();

  let query = sb
    .from("acct_customers")
    .select("id, customer_number, legal_name, email, phone, currency, payment_terms_days, credit_limit, ar_account_id, default_revenue_account_id, external_customer_id, is_active")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("is_active", true)
    .order("legal_name", { ascending: true })
    .limit(200);
  if (q) query = query.or(`legal_name.ilike.%${q}%,email.ilike.%${q}%,customer_number.ilike.%${q}%`);

  const { data, error } = await query;
  if (error) return acctErr("INTERNAL", error.message, 500);
  const rows = (data || []) as Record<string, unknown>[];

  // Invoices carry the CRM customer id; map each acct row to its CRM id
  // (external_customer_id) for the balance rollup.
  const crmByAcct = new Map<string, string>();
  for (const r of rows) {
    if (r.external_customer_id) crmByAcct.set(String(r.external_customer_id), String(r.id));
  }
  const ids = [...crmByAcct.keys(), ...rows.map((r) => String(r.id))];
  const balanceByCustomer = new Map<string, number>();
  if (ids.length) {
    const { data: invoices } = await sb
      .from("acct_ar_invoices")
      .select("customer_id, total, amount_paid, amount_credited, deposit_paid, status")
      .eq("tenant_id", DEFAULT_TENANT_ID)
      .in("customer_id", ids)
      .neq("status", "void")
      .neq("status", "cancelled")
      .neq("status", "draft");
    for (const inv of (invoices || []) as Record<string, unknown>[]) {
      const key = crmByAcct.get(String(inv.customer_id)) || String(inv.customer_id);
      balanceByCustomer.set(key, round2((balanceByCustomer.get(key) || 0) + Math.max(0, openBalance(inv as never))));
    }
  }

  return Response.json({
    data: rows.map((r) => ({
      ...r,
      name: partyName(r),
      openBalance: balanceByCustomer.get(String(r.id)) || 0,
    })),
    meta: { total: rows.length },
  });
}
