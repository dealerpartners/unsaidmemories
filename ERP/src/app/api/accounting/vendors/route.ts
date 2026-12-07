import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import { acctErr, round2, openBalance, partyName } from "@/lib/accountingServer";

/**
 * GET /api/accounting/vendors — Supplier (Frappe DocType) picker list
 * for the bill + pay-bill views, with each vendor's open A/P balance
 * (posted bills minus payments/credits).
 */
export async function GET(req: NextRequest) {
  const sb = supabaseAdmin();
  const { searchParams } = new URL(req.url);
  const q = searchParams.get("q")?.trim();

  let query = sb
    .from("acct_vendors")
    .select("id, vendor_number, legal_name, email, phone, currency, payment_terms_days, ap_account_id, default_expense_account_id, is_active")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("is_active", true)
    .order("legal_name", { ascending: true })
    .limit(200);
  if (q) query = query.or(`legal_name.ilike.%${q}%,email.ilike.%${q}%,vendor_number.ilike.%${q}%`);

  const { data, error } = await query;
  if (error) return acctErr("INTERNAL", error.message, 500);
  const rows = (data || []) as Record<string, unknown>[];

  const ids = rows.map((r) => String(r.id));
  const balanceByVendor = new Map<string, number>();
  if (ids.length) {
    const { data: bills } = await sb
      .from("acct_ap_bills")
      .select("vendor_id, total, amount_paid, amount_credited, status")
      .eq("tenant_id", DEFAULT_TENANT_ID)
      .in("vendor_id", ids)
      .neq("status", "void")
      .neq("status", "cancelled")
      .neq("status", "draft");
    for (const b of (bills || []) as Record<string, unknown>[]) {
      const key = String(b.vendor_id);
      balanceByVendor.set(key, round2((balanceByVendor.get(key) || 0) + Math.max(0, openBalance({ ...b, deposit_paid: 0 } as never))));
    }
  }

  return Response.json({
    data: rows.map((r) => ({
      ...r,
      name: partyName(r),
      openBalance: balanceByVendor.get(String(r.id)) || 0,
    })),
    meta: { total: rows.length },
  });
}
