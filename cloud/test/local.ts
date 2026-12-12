// Local integration fixture only. Production always uses Siteverify and Cloudflare's IP.
import { createWorker } from "../src/index.ts";
export { Compute } from "../src/index.ts";
const worker = createWorker(async (token) => token.startsWith("fixture-"));
export default {
  fetch(request, env, ctx) {
    const local = new Request(request);
    local.headers.set("CF-Connecting-IP", "192.0.2." + (request.headers.get("X-Fixture") ?? "1"));
    return worker.fetch!(local, env, ctx);
  },
} satisfies typeof worker;
