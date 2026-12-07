import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import { acctErr, crmName, crmNamesById } from "@/lib/accountingServer";

/** GET /api/accounting/invoices/[id] — one Sales Invoice with its lines. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();
  const { data: invoice, error } = await sb
    .from("acct_ar_invoices")
    .select("*")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!invoice) return acctErr("NOT_FOUND", `No invoice ${id}`, 404);

  const { data: lines } = await sb
    .from("acct_ar_invoice_lines")
    .select("id, line_no, description, quantity, unit_price, discount_amount, line_subtotal, tax_amount, revenue_account_id, item_ref, service_date")
    .eq("invoice_id", id)
    .order("line_no", { ascending: true });
  const lineRows = (lines || []) as Record<string, unknown>[];
  const acctIds = [...new Set(lineRows.map((l) => String(l.revenue_account_id)).filter(Boolean))];
  const { data: accts } = acctIds.length
    ? await sb.from("acct_chart_of_accounts").select("id, code, name").eq("tenant_id", DEFAULT_TENANT_ID).in("id", acctIds)
    : { data: [] };
  const acctById = new Map(((accts || []) as Record<string, unknown>[]).map((a) => [String(a.id), a]));

  // Invoice customer_id is a crm_customers id (live trigger enforces it).
  const names = await crmNamesById(sb, [String((invoice as Record<string, unknown>).customer_id)]);

  return Response.json({
    data: {
      ...invoice,
      customerName: crmName(names.get(String((invoice as Record<string, unknown>).customer_id))),
      lines: lineRows.map((l) => ({
        ...l,
        revenueAccountCode: (acctById.get(String(l.revenue_account_id)) as Record<string, unknown> | undefined)?.code || null,
        revenueAccountName: (acctById.get(String(l.revenue_account_id)) as Record<string, unknown> | undefined)?.name || null,
      })),
    },
  });
}
