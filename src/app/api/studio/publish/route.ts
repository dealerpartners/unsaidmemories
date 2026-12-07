import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@/lib/supabase";
import { getTenantId } from "@/lib/tenant";
import { isAdmin } from "@/lib/auth/server";
import { BUCKETS, uploadDataUrl } from "@/lib/fabric/storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/studio/publish
 *
 * Saves a design made in /studio (the PixiJS canvas) as a real `designs`
 * row with its print file and mockup on storage. This is the write path
 * the canvas needs; /api/customize is the shopper path and requires an
 * already-published source design, so it cannot create artwork.
 *
 * Body: {
 *   title, description, category,        // category is a slug or name
 *   canonical_product_id, product_name,
 *   view, print_spec,
 *   design: { app, version, design_width, design_height, nodes },
 *   print_file_data_url, mockup_data_url,
 *   status?: "draft" | "published"       // defaults to draft
 * }
 */
export async function POST(req: NextRequest) {
  if (!(await isAdmin())) {
    return NextResponse.json({ error: "admin only" }, { status: 401 });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const title = String(body.title ?? "").trim();
  if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });

  const printDataUrl = String(body.print_file_data_url ?? "");
  if (!printDataUrl.startsWith("data:image/")) {
    return NextResponse.json({ error: "print_file_data_url must be an image data URL" }, { status: 400 });
  }

  const nodes = body?.design?.nodes;
  if (!Array.isArray(nodes) || nodes.length === 0) {
    return NextResponse.json({ error: "design.nodes is empty" }, { status: 400 });
  }

  const db = createServerClient();
  const tenantId = getTenantId();

  // canonical product -> the supplier product row designs actually references
  let supplierProductId: string | null = null;
  const canonicalId = String(body.canonical_product_id ?? "");
  if (canonicalId) {
    const { data: sp } = await db
      .from("supplier_catalog_products")
      .select("id")
      .eq("canonical_product_id", canonicalId)
      .limit(1)
      .maybeSingle();
    supplierProductId = sp?.id ?? null;
  }

  // category slug/name -> categories.id (tenant first, then global)
  let categoryId: string | null = null;
  const cat = String(body.category ?? "").trim();
  if (cat) {
    const { data: tenantCat } = await db
      .from("categories")
      .select("id")
      .eq("tenant_id", tenantId)
      .or(`slug.eq.${cat},name.ilike.${cat}`)
      .limit(1)
      .maybeSingle();
    if (tenantCat?.id) categoryId = tenantCat.id;
    else {
      const { data: globalCat } = await db
        .from("categories")
        .select("id")
        .is("tenant_id", null)
        .or(`slug.eq.${cat},name.ilike.${cat}`)
        .limit(1)
        .maybeSingle();
      categoryId = globalCat?.id ?? null;
    }
  }

  const spec = body.print_spec ?? {};
  const widthPx = Number(spec.widthPx ?? 0);
  const heightPx = Number(spec.heightPx ?? 0);
  const dpi = Number(spec.dpi ?? 150);
  const view = String(body.view ?? "front");
  const status = body.status === "published" ? "published" : "draft";

  const canvasState = {
    app: "Pressbed Studio",
    version: 1,
    design_width: Number(body?.design?.design_width ?? 1000),
    design_height: Number(body?.design?.design_height ?? 1000),
    surfaces: { [view]: nodes },
    print_spec: spec,
  };

  const { data: design, error: designErr } = await db
    .from("designs")
    .insert({
      tenant_id: tenantId,
      name: title,
      product_title: title,
      description: String(body.description ?? "").trim() || null,
      status,
      source: "konva",
      canvas_state: canvasState,
      supplier_catalog_product_id: supplierProductId,
      product_type: String(body.product_name ?? "") || null,
      category_id: categoryId,
    })
    .select("id")
    .single();

  if (designErr || !design) {
    return NextResponse.json({ error: designErr?.message ?? "design insert failed" }, { status: 500 });
  }

  const designId = design.id as string;
  const results: Record<string, string> = {};

  try {
    const printUpload = await uploadDataUrl(db, BUCKETS.print, `designs/${designId}/print-${view}.png`, printDataUrl);
    results.print_file_path = printUpload.ref;
  } catch (e) {
    return NextResponse.json(
      { error: e instanceof Error ? e.message : "print upload failed", design_id: designId },
      { status: 500 },
    );
  }

  let mockupPath: string | null = null;
  const mockupDataUrl = String(body.mockup_data_url ?? "");
  if (mockupDataUrl.startsWith("data:image/")) {
    try {
      const mockUpload = await uploadDataUrl(db, BUCKETS.mockups, `designs/${designId}/mockup-${view}.jpg`, mockupDataUrl);
      mockupPath = mockUpload.ref;
      results.mockup_path = mockupPath;
    } catch {
      // a missing mockup never blocks the design
    }
  }

  const { error: patchErr } = await db
    .from("designs")
    .update({ print_file_path: results.print_file_path, mockup_path: mockupPath })
    .eq("id", designId);
  if (patchErr) {
    return NextResponse.json({ error: patchErr.message, design_id: designId }, { status: 500 });
  }

  const { error: fileErr } = await db.from("design_files").insert({
    design_id: designId,
    placement: view,
    file_url: results.print_file_path,
    width_px: widthPx || null,
    height_px: heightPx || null,
    dpi,
  });

  return NextResponse.json({
    design_id: designId,
    status,
    print_file_path: results.print_file_path,
    mockup_path: mockupPath,
    file_row_error: fileErr?.message ?? null,
  });
}
