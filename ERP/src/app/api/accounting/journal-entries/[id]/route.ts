import { NextRequest } from "next/server";
import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import { acctErr } from "@/lib/accountingServer";

/** GET /api/accounting/journal-entries/[id] — one entry with its lines. */
export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const sb = supabaseAdmin();
  const { data: entry, error } = await sb
    .from("acct_journal_entries")
    .select("*")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .eq("id", id)
    .maybeSingle();
  if (error) return acctErr("INTERNAL", error.message, 500);
  if (!entry) return acctErr("NOT_FOUND", `No journal entry ${id}`, 404);

  const { data: lines } = await sb
    .from("acct_journal_lines")
    .select("id, line_no, account_id, description, debit, credit, customer_id, vendor_id")
    .eq("journal_entry_id", id)
    .order("line_no", { ascending: true });
  const lineRows = (lines || []) as Record<string, unknown>[];
  const acctIds = [...new Set(lineRows.map((l) => String(l.account_id)))];
  const { data: accts } = acctIds.length
    ? await sb.from("acct_chart_of_accounts").select("id, code, name").eq("tenant_id", DEFAULT_TENANT_ID).in("id", acctIds)
    : { data: [] };
  const acctById = new Map(((accts || []) as Record<string, unknown>[]).map((a) => [String(a.id), a]));
  return Response.json({
    data: {
      ...entry,
      lines: lineRows.map((l) => ({
        ...l,
        accountCode: (acctById.get(String(l.account_id)) as Record<string, unknown> | undefined)?.code || null,
        accountName: (acctById.get(String(l.account_id)) as Record<string, unknown> | undefined)?.name || null,
      })),
    },
  });
}
