import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/auth/server";
import { getStudioProducts, getStudioTree } from "@/lib/studio/catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/studio/catalog
 *
 * The taxonomy tree plus every product the studio can actually design on.
 * "Designable" means the supplier gave us print geometry and a mockup with a
 * print area — not that the product exists in the catalogue.
 */
export async function GET() {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "admin only" }, { status: 401 });
  }

  try {
    const [tree, products] = await Promise.all([getStudioTree(), getStudioProducts()]);
    return NextResponse.json({
      tree,
      products,
      generated_at: new Date().toISOString(),
      counts: {
        departments: tree.length,
        designable: products.length,
        views: products.reduce((a, p) => a + p.views.length, 0),
      },
    });
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "catalogue read failed" },
      { status: 500 },
    );
  }
}
