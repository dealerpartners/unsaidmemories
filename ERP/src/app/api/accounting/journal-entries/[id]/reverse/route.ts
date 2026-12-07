import { NextRequest } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { acctErr, readBody, todayISO, reverseJournalEntry } from "@/lib/accountingServer";

/**
 * POST /api/accounting/journal-entries/[id]/reverse — reverse a POSTED
 * entry with a new balanced entry (every line swapped), link the two,
 * and flip the original to "reversed". Body: { reversal_date?, memo? }.
 */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const body = await readBody(req);
  const sb = supabaseAdmin();
  try {
    const reversalId = await reverseJournalEntry(
      sb,
      id,
      String((body?.reversal_date as string) || todayISO()),
      (body?.memo as string) || undefined,
    );
    return Response.json({ data: { id, reversalId, status: "reversed" } }, { status: 201 });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    const status = msg.startsWith("JOURNAL_NOT_FOUND") ? 404 : msg.startsWith("JOURNAL_NOT_POSTED") ? 409 : 422;
    return acctErr("REVERSAL_FAILED", msg, status);
  }
}
