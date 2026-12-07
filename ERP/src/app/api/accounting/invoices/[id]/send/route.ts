import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import { acctErr } from "@/lib/accountingServer";

/**
 * POST /api/accounting/invoices/[id]/send — mark a posted Sales Invoice
 * sent (records sent_at). No GL movement: sending is a communication
 * event, not a posting. Only a posted, unpaid invoice can be sent;
 * drafts must be submitted first.
 */
export async function POST(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();
  const { data: invoice, error } = await sb
    .from("acct_ar_invoices")
    .select("id, invoice_number, status, sent_at")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!invoice) return acctErr("NOT_FOUND", `No invoice ${id}`, 404);
  const inv = invoice as Record<string, unknown>;
  if (inv.status === "draft") {
    return acctErr("VALIDATION", "A draft invoice cannot be sent — submit it first", 409);
  }
  if (inv.status === "void" || inv.status === "cancelled") {
    return acctErr("VALIDATION", `A ${inv.status} invoice cannot be sent`, 409);
  }
  if (inv.sent_at) {
    return Response.json({ data: { id, sentAt: inv.sent_at, alreadySent: true } });
  }
  const sentAt = new Date().toISOString();
  const { error: uErr } = await sb
    .from("acct_ar_invoices")
    .update({ sent_at: sentAt })
    .eq("id", id);
  if (uErr) return acctErr("INTERNAL", uErr.message, 500);
  return Response.json({ data: { id, sentAt } });
}
