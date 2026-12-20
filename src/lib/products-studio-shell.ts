/**
 * The unified V20 Products workspace shell wraps `/accounting/products` and
 * every sibling route under `/accounting/products/*` (`/new`, `/attributes`,
 * `/prices`, `/barcode-templates`, `/reports`). Like the V20 inventory
 * workspace it renders inside its own full-bleed shell rather than the global
 * V18/V16 chrome; the decision is made from the request pathname here so the
 * server shell and the client chrome switch agree.
 */
export function isProductsStudioPathname(pathname: string | null | undefined): boolean {
  if (!pathname) return false;
  return pathname === "/accounting/products" || pathname.startsWith("/accounting/products/");
}
