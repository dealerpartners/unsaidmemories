// ---------------------------------------------------------------------------
// studio/catalog — the real catalogue the studio is allowed to design on.
//
// The studio does not invent products. A product is designable only when the
// supplier feed gave us geometry for it:
//   supplier_print_specs   -> print file size + target DPI
//   supplier_mockup_templates -> mockup image + print area inside that image
//   supplier_catalog_variants -> the variant ids the mockup generator needs
//
// Everything is read through the service-role server client: `anon` has no
// SELECT grant on any of these tables, so this module is server-only.
// ---------------------------------------------------------------------------

import { createServerClient } from "@/lib/supabase";
import { cached } from "@/lib/cache";

export type StudioView = {
  placement: string;
  label: string;
  imageUrl: string;
  imageWidth: number;
  imageHeight: number;
  /** Fractions of the mockup image, ready for the canvas print rect. */
  printRect: { x: number; y: number; width: number; height: number };
  spec: { widthPx: number; heightPx: number; dpi: number };
  supplier: string;
  flatWrap: boolean;
};

export type StudioStyle = { id: number; view: string; group: string };

export type StudioProduct = {
  id: string;
  name: string;
  category: string | null;
  department: string | null;
  nodes: string[];
  brand: string | null;
  supplier: string;
  blueprint: number | null;
  sku: string | null;
  description: string;
  features: string[];
  visibility: string;
  variants: number;
  print: { w: number; h: number; dpi: number; placement: string } | null;
  views: StudioView[];
  styles: StudioStyle[];
};

export type StudioDept = {
  id: string;
  name: string;
  slug: string;
  count: number;
  kids: { id: string; name: string; slug: string; count: number }[];
};

const TTL = 5 * 60 * 1000;

const clean = (html: string | null) =>
  (html ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

const titleCase = (s: string) =>
  s.replace(/[_-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

async function pageAll<T>(build: (from: number, to: number) => any): Promise<T[]> {
  const out: T[] = [];
  const size = 1000;
  for (let from = 0; from < 60000; from += size) {
    const { data, error } = await build(from, from + size - 1);
    if (error) throw new Error(error.message);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < size) break;
  }
  return out;
}

export const getStudioTree = () =>
  cached("studio:tree", TTL, async (): Promise<StudioDept[]> => {
    const db = createServerClient();
    const nodes = await pageAll<any>((from, to) =>
      db.from("taxonomy_nodes").select("id,name,slug,depth,parent_id").order("depth").range(from, to),
    );
    const links = await pageAll<any>((from, to) =>
      db.from("product_taxonomy_links").select("node_id").order("id").range(from, to),
    );

    const byId = new Map(nodes.map((n) => [n.id, n]));
    const kids = new Map<string, any[]>();
    for (const n of nodes) {
      const k = n.parent_id ?? "root";
      kids.set(k, [...(kids.get(k) ?? []), n]);
    }
    const own = new Map<string, number>();
    for (const l of links) own.set(l.node_id, (own.get(l.node_id) ?? 0) + 1);

    const memo = new Map<string, number>();
    const total = (id: string): number => {
      const hit = memo.get(id);
      if (hit != null) return hit;
      let t = own.get(id) ?? 0;
      for (const k of kids.get(id) ?? []) t += total(k.id);
      memo.set(id, t);
      return t;
    };

    const pathOf = (id: string) => {
      const parts: string[] = [];
      let n = byId.get(id);
      while (n) {
        parts.unshift(n.name);
        n = n.parent_id ? byId.get(n.parent_id) : null;
      }
      return parts.join(" / ");
    };

    return (kids.get("root") ?? [])
      .map((d) => ({
        id: d.id,
        name: d.name,
        slug: d.slug,
        count: total(d.id),
        kids: (kids.get(d.id) ?? []).map((k) => ({
          id: k.id,
          name: k.name,
          slug: k.slug,
          count: total(k.id),
        })),
      }))
      .sort((a, b) => b.count - a.count);

    // pathOf is used by getStudioProduct; keep the signature stable.
    void pathOf;
  });

export const getStudioProducts = () =>
  cached("studio:products", TTL, async (): Promise<StudioProduct[]> => {
    const db = createServerClient();
    const specs = await pageAll<any>((from, to) =>
      db
        .from("supplier_print_specs")
        .select("canonical_product_id,print_width_px,print_height_px,target_dpi,placement_tag,supplier_name,supplier_blueprint_id,raw_payload")
        .order("id")
        .range(from, to),
    );
    const canonIds = [...new Set(specs.map((s) => s.canonical_product_id))].filter(Boolean);
    if (!canonIds.length) return [];

    const { data: canon } = await db
      .from("canonical_products")
      .select("id,name,category,visibility")
      .in("id", canonIds);
    const canonById = new Map((canon ?? []).map((c: any) => [c.id, c]));

    const { data: scp } = await db
      .from("supplier_catalog_products")
      .select("id,canonical_product_id,name,brand_name,description,features,external_id")
      .in("canonical_product_id", canonIds);
    const scpByCanon = new Map<string, any>();
    const scpIdToCanon = new Map<string, string>();
    for (const s of scp ?? []) {
      scpIdToCanon.set(s.id, s.canonical_product_id);
      if (s.canonical_product_id && !scpByCanon.has(s.canonical_product_id)) {
        scpByCanon.set(s.canonical_product_id, s);
      }
    }

    const { data: mocks } = await db
      .from("supplier_mockup_templates")
      .select("canonical_product_id,placement_tag,image_url,print_area_width,print_area_height,print_area_top,print_area_left,template_width,template_height")
      .in("canonical_product_id", canonIds);

    const { data: variants } = await db
      .from("supplier_catalog_variants")
      .select("canonical_product_id")
      .in("canonical_product_id", canonIds);
    const variantCount = new Map<string, number>();
    for (const v of variants ?? []) {
      variantCount.set(v.canonical_product_id, (variantCount.get(v.canonical_product_id) ?? 0) + 1);
    }

    // Where each designable product actually sits in the taxonomy.
    const scpIds = [...scpIdToCanon.keys()];
    const links: any[] = [];
    for (let i = 0; i < scpIds.length; i += 200) {
      const { data } = await db
        .from("product_taxonomy_links")
        .select("product_id,node_id")
        .in("product_id", scpIds.slice(i, i + 200));
      links.push(...(data ?? []));
    }
    const { data: nodes } = await db.from("taxonomy_nodes").select("id,name,parent_id");
    const nodeById = new Map((nodes ?? []).map((n: any) => [n.id, n]));
    const pathOf = (id: string) => {
      const parts: string[] = [];
      let n = nodeById.get(id);
      while (n) {
        parts.unshift(n.name);
        n = n.parent_id ? nodeById.get(n.parent_id) : null;
      }
      return parts;
    };
    const canonNodes = new Map<string, string[][]>();
    for (const l of links) {
      const canonical = scpIdToCanon.get(l.product_id);
      if (!canonical) continue;
      const list = canonNodes.get(canonical) ?? [];
      if (!list.some((p) => p[p.length - 1] === nodeById.get(l.node_id)?.name)) {
        list.push(pathOf(l.node_id));
      }
      canonNodes.set(canonical, list);
    }

    return canonIds.map((id) => {
      const c: any = canonById.get(id) ?? {};
      const s: any = scpByCanon.get(id) ?? {};
      const spec = specs.find((x) => x.canonical_product_id === id);
      const rows = (mocks ?? []).filter((m: any) => m.canonical_product_id === id);
      const paths = canonNodes.get(id) ?? [];
      const dept = paths.length ? paths[0][0] : null;

      const views: StudioView[] = [];
      const seen = new Set<string>();
      for (const m of rows) {
        const tw = Number(m.template_width) || 1000;
        const th = Number(m.template_height) || 1000;
        const aw = Number(m.print_area_width) || 0;
        const ah = Number(m.print_area_height) || 0;
        if (!aw || !ah || !m.image_url) continue;
        const key = `${m.placement_tag}|${m.image_url}`;
        if (seen.has(key)) continue;
        seen.add(key);
        views.push({
          placement: m.placement_tag,
          label: titleCase(m.placement_tag),
          imageUrl: m.image_url,
          imageWidth: tw,
          imageHeight: th,
          printRect: {
            x: (Number(m.print_area_left) || 0) / tw,
            y: (Number(m.print_area_top) || 0) / th,
            width: aw / tw,
            height: ah / th,
          },
          spec: {
            widthPx: spec?.print_width_px ?? 1800,
            heightPx: spec?.print_height_px ?? 2400,
            dpi: spec?.target_dpi ?? 150,
          },
          supplier: spec?.supplier_name ?? "printful",
          flatWrap: c.category === "drinkware",
        });
      }

      const styles: StudioStyle[] = ((spec?.raw_payload?.mockup_styles ?? []) as any[]).map((x) => ({
        id: x.id,
        view: x.view_name,
        group: x.category_name,
      }));

      return {
        id,
        name: c.name ?? s.name ?? "(unnamed)",
        category: c.category ?? null,
        department: dept,
        nodes: paths.map((p) => p.join(" / ")).slice(0, 4),
        brand: s.brand_name ?? null,
        supplier: spec?.supplier_name ?? "printful",
        blueprint: spec?.supplier_blueprint_id ? Number(spec.supplier_blueprint_id) : null,
        sku: s.external_id ?? null,
        description: clean(s.description).slice(0, 700),
        features: (s.features ?? []).slice(0, 8),
        visibility: c.visibility ?? "hidden",
        variants: variantCount.get(id) ?? 0,
        print: spec
          ? {
              w: spec.print_width_px,
              h: spec.print_height_px,
              dpi: spec.target_dpi,
              placement: spec.placement_tag,
            }
          : null,
        views,
        styles,
      };
    });
  });

export async function getStudioProduct(id: string) {
  const all = await getStudioProducts();
  return all.find((p) => p.id === id) ?? null;
}
