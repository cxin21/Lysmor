/** FISH_API_TOKEN resolution per design: ctx.credentials ref preferred; env fallback for probes.
 *  The token never enters prompts, URLs, or logs (T-001..T-004 scope contract).
 */
export async function resolveToken(ctx) {
  try {
    const credentials = (typeof ctx.get === 'function' ? ctx.get('credentials') : null) || ctx.credentials
    if (credentials?.readRecord) {
      const rec = await credentials.readRecord('plugin/lysmor-companion/FISH_API_TOKEN')
      if (rec?.key) return rec.key
      if (rec?.env && process.env[rec.env]) return process.env[rec.env]
    }
  } catch {}
  // probe / headless fallback: explicit env only
  return process.env.FISH_API_TOKEN || ''
}
