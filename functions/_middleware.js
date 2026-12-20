/**
 * Cloudflare Pages Functions middleware (Phase 8 D-02).
 * Strips Cloudflare Pages' default wildcard Access-Control-Allow-Origin: *
 * from HTML documents (including / and /signin/) while preserving CORS
 * headers set by /api/* functions and static non-HTML assets.
 */
export async function onRequest(context) {
  const response = await context.next();
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) {
    return response;
  }
  const headers = new Headers(response.headers);
  if (headers.get("access-control-allow-origin") === "*") {
    headers.delete("access-control-allow-origin");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
