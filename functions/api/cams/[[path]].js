import { proxyToCams } from "../../_shared/cams-proxy.js";

export function onRequest(context) {
  return proxyToCams(context);
}
