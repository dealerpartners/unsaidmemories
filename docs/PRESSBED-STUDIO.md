# Pressbed Studio — live design canvas

A standalone PixiJS v8 canvas that replaces the Konva customizer. It ships as static
files so it runs on the existing Lightsail deploy with no new service, no build step,
and no new dependency in `package.json`.

- Live app after deploy: `https://<your-domain>/studio/`
- Canvas package source: `pressbed/` (framework-free; React wrappers included)
- Studio app source: `pressbed/studio/` (Vite + React 19)
- Built files served by Next: `public/studio/`

## What is wired to real data

10 products, 16 views, all pulled from `public.supplier_print_specs` +
`public.supplier_mockup_templates` + `public.canonical_products`:

| Product | Views | Print grid |
|---|---|---|
| Gildan 64000 Softstyle Tee | front, back | 1800 × 2400 @ 150 |
| Gildan 5000 Classic Tee | front, back | 1800 × 2400 @ 150 |
| Gildan 18000 Crew Sweatshirt | front, back | 1800 × 2400 @ 150 |
| Gildan 18500 Heavy Blend Hoodie | front, back | 2100 × 2100 @ 150 |
| Bella + Canvas 3501 Long Sleeve | front, back | 1800 × 2400 @ 150 |
| Bella + Canvas 6400 Women's Relaxed Tee | front, back | 1500 × 1800 @ 150 |
| Black Glossy Mug | wrap | 2253 × 1084 @ 300 |
| Enamel Mug | wrap | 2400 × 720 @ 300 |
| White Ceramic Mug (color inside) | wrap | 2475 × 1275 @ 300 |
| White Glossy Mug | wrap | 2475 × 1275 @ 300 |

Every export is rasterised at exactly `spec.widthPx × spec.heightPx`, verified for all
16 views through a headless browser run (PNG output checked byte size + dimensions).

Drinkware has no photo mockup in the database — the supplier publishes only a flat
wrap file — so those views render the true print panel rather than a diagram pretending
to be a photo.

## Editor behaviour

- Design space is 1000 units wide, height derived from the supplier aspect ratio, so a
  node's x/y means the same thing on every view and in the print file.
- Click a layer to select it, drag it on the garment to move it, edit text/size/colour/
  width/opacity/scale in the inspector, remove per layer.
- Upload artwork with the button or drop a file straight onto the garment; it lands
  where you dropped it.
- Generate artwork from a prompt through Pollinations (`image.pollinations.ai`, flux).
  It is fetched as a blob and placed as a normal image layer, so it exports like any
  other artwork.
- Print export and mockup export both render on the stage's own WebGL context. Spinning
  up a second context is what produced the `geometry null` crash and black uploads.

## Publishing

`POST /api/studio/publish` (new, in `src/app/api/studio/publish/route.ts`) writes a real
`designs` row: title, description, category (slug resolved against `categories`), the
`canvas_state` with the node tree, the print PNG and the mockup JPEG on `design-files`,
plus a `design_files` row for the placement. Admin session required. Defaults to
`status: "draft"`; pass `status: "published"` to list it.

`/api/customize` is unchanged and remains the shopper path — it needs an already
published source design and cannot create artwork.

## What is NOT wired, and why

1. **Sleeve placements.** `supplier_mockup_templates.print_area_*` is `0/0/1000/1000`
   on all 1922 rows. There is no stored calibration, so a sleeve print rect is a guess.
   Guessed placement is worse than no placement, so sleeve views are omitted until the
   column is backfilled.
2. **All-over print / cut-and-sew.** Needs per-panel polygons, not a rect.
3. **On-person / 3D.** `model_glb_url` is populated on 0 rows. Nothing to render.
4. **Products beyond these 10.** `supplier_print_specs` only has 82 rows. Any other
   product needs its spec ingested first (see below), otherwise the canvas would print
   at the wrong size.

## Next tasks, in order

1. **Backfill print areas.** For each `supplier_mockup_templates` row, derive
   `print_area_x/y/width/height` from the ghost image (the generator in
   `pressbed/studio/../catalog` logic does exactly this per placement) and store it.
   Then sleeves and any new product become a data change, not a code change.
2. **Ingest specs for the remaining catalog.** `GET /products/{id}/printfiles` on the
   Printful API returns `printfile_width/height` + `dpi` per placement; write those into
   `supplier_print_specs`. That is what makes the other ~394 products wireable.
3. **Persist designs through the real route.** Copy design JSON from the studio, POST to
   `/api/customize` with `source_design_id`, `supplier_catalog_variant_id`, `multiplier`,
   `offset_x`, `offset_y`, `print_file_data_url`, `mockup_data_url`. The node shape the
   studio emits is already the `DesignNode` union from `src/lib/admin/design-node.ts`.
4. **Storefront read path.** `anon` has no SELECT on `public.designs` (42501), so the
   PDP must read through a server route, not the browser client.

## The catalogue is the repo's own taxonomy

The studio no longer invents product groupings. `src/lib/studio/catalog.ts` reads the
same tables the storefront uses:

| Table | Used for |
| --- | --- |
| `taxonomy_nodes` | the department → category → subcategory tree (478 nodes, 23 departments) |
| `product_taxonomy_links` | which product sits in which taxonomy path |
| `supplier_catalog_products` | product name, brand, description, supplier |
| `canonical_products` | canonical grouping |
| `supplier_print_specs` | print grid (widthPx/heightPx/dpi) + `raw_payload.mockup_styles` for person views |
| `supplier_mockup_templates` | the flat mockup image, print area rect and per-placement spec |
| `supplier_catalog_variants` | `external_id` = the supplier (Printful) variant id |

`anon` has no SELECT on any of these tables (42501), so the catalogue is served
server-side by `GET /api/studio/catalog` (admin-gated) and the built studio reads it at
runtime. A product is only listed if it has a print spec **and** a mockup with a print
area — today that is 12 products across apparel and drinkware (`pressbed/studio/src/catalog2.json`,
generated by the same query). `tree.json` is the department list the client renders.

## Mockups on a real person

`POST /api/studio/mockup` takes the exported print file, uploads it to
`design-files/studio-mockups/<uuid>.png`, and calls the Printful mockup generator:

```
POST https://api.printful.com/mockup-generator/create-task/<product_id>
{ variant_ids, format: "jpg", width: 1000,
  files: [{ placement, image_url, position: { area_width, area_height, width, height, top, left } }],
  option_groups: ["Men's", "Women's 1"], options: ["Front"] }
```

`option_groups` come from `supplier_print_specs.raw_payload.mockup_styles[].category_name`
and `options` from `.view_name`, so the styles offered are the ones the supplier actually
generates for that product. `GET /api/studio/mockup?task=<key>` polls the task and returns
`{status, mockups[]}` including the `extra[]` images per option group. This is the same
image the product page and listing use.

Caveats: the generator is rate limited (~50s between tasks), it must be able to fetch the
`image_url` (Pollinations URLs are not fetchable — always upload the PNG first), and
`option_groups: ["Men"]` returns 400 "No variants to generate"; use the exact strings from
the spec.

## Local development

```bash
cd pressbed/studio
npm install
npm run dev
```

## Deploy

The built output is already committed under `public/studio/`. `deploy.sh` copies
`public/` into the standalone bundle, so a normal deploy publishes it:

```bash
# on the Lightsail box
sudo bash /home/ubuntu/unsaid/deploy.sh
# then
curl -I https://<your-domain>/studio/
```

The browser never holds a supplier key. Catalogue reads and mockup generation run in the
Next app (`/api/studio/*`) with the service role, so the static canvas stays key-free.
