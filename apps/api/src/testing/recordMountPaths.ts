import express from "express";

/**
 * Records, on each router layer, the path it was mounted at (`router.use("/requests", sub)` → `mountPath`).
 *
 * Express 5 keeps a mount only as a compiled matcher, so a walk of the stack cannot tell
 * `/api/api-keys/requests/:id/approve` from `/api/api-keys/:id/approve` — the nested prefix is lost. Imported
 * by `routeWalk.ts` BEFORE the app, so every `use` the app makes, at import or in `createApp`, is recorded.
 * Test and script code only: the servers never import it.
 */
type Use = (this: { stack: Array<{ mountPath?: string }> }, ...args: unknown[]) => unknown;
let proto: { use: Use } | null = express.Router() as unknown as { use: Use };
while (proto && !Object.prototype.hasOwnProperty.call(proto, "use")) proto = Object.getPrototypeOf(proto) as { use: Use } | null;
if (proto && !(proto.use as Use & { recordsMounts?: boolean }).recordsMounts) {
  const original = proto.use;
  const recording: Use = function (this, ...args) {
    const before = this.stack.length;
    const out = original.apply(this, args);
    if (typeof args[0] === "string" && args[0] !== "/") for (const layer of this.stack.slice(before)) layer.mountPath = args[0];
    return out;
  };
  proto.use = Object.assign(recording, { recordsMounts: true });
}
