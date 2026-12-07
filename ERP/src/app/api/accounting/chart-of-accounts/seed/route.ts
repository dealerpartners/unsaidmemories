import { supabaseAdmin, DEFAULT_TENANT_ID } from "@/lib/supabaseAdmin";
import { acctErr } from "@/lib/accountingServer";
import { CHART_OF_ACCOUNTS } from "@/lib/chartOfAccountsData";

/**
 * POST /api/accounting/chart-of-accounts/seed — seed the owner-supplied
 * 150-account standard chart. Runs ONLY when the tenant's chart is empty;
 * on a seeded tenant (live: 193 accounts) it is a no-op that reports the
 * existing count. Never overwrites live accounts.
 */
export async function POST() {
  const sb = supabaseAdmin();
  const { count, error: countErr } = await sb
    .from("acct_chart_of_accounts")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", DEFAULT_TENANT_ID);
  if (countErr) return acctErr("INTERNAL", countErr.message, 500);
  if ((count || 0) > 0) {
    return Response.json({ data: { seeded: false, existing: count, inserted: 0 } });
  }

  const { data: entity } = await sb
    .from("acct_entities")
    .select("id")
    .eq("tenant_id", DEFAULT_TENANT_ID)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!entity) return acctErr("NO_ENTITY", "No accounting entity exists for this tenant — seed the books first", 422);

  const rows = CHART_OF_ACCOUNTS.map((a) => ({
    tenant_id: DEFAULT_TENANT_ID,
    entity_id: (entity as { id: string }).id,
    code: a.code,
    name: a.name,
    account_type: a.account_type,
    normal_balance: a.normal_balance,
    subtype: a.subtype,
    currency: "USD",
    is_system: a.is_system,
    is_posting_allowed: true,
    is_active: true,
    metadata: {},
  }));
  const { error } = await sb.from("acct_chart_of_accounts").insert(rows);
  if (error) return acctErr("INTERNAL", error.message, 500);
  return Response.json({ data: { seeded: true, existing: 0, inserted: rows.length } }, { status: 201 });
}
