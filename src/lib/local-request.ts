export function localRequest(request: Request) {
  const host = request.headers.get("host") ?? "";
  const site = request.headers.get("sec-fetch-site");
  if (
    !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host) ||
    (site && site !== "same-origin" && site !== "none")
  ) {
    return false;
  }
  return true;
}
