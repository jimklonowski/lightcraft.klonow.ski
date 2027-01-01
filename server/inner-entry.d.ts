// `#lightcraft/inner-entry` is the Worker entry that server/worker.ts wraps: an alias written at
// build time by the module in nuxt.config.ts.
declare module '#lightcraft/inner-entry' {
  const worker: Record<string, unknown> & {
    fetch: (request: Request, env: unknown, context: unknown) => Response | Promise<Response>
  }
  export default worker
}
