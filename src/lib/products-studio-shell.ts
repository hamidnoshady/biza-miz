/**
 * The `Products` V20 studio is the add-product page at `/accounting/products/new`
 * (the approved `docs/design/bizamiz-products-new-v20.html`). Like the V20
 * inventory workspace it renders inside its own full-bleed shell rather than the
 * global V18/V16 chrome; the decision is made from the request pathname here so
 * the server shell and the client chrome switch agree.
 */
export function isProductsStudioPathname(pathname: string | null | undefined): boolean {
  return pathname === "/accounting/products/new" || pathname === "/accounting/products/new/";
}
