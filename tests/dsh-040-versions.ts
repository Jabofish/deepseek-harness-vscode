// Exact releases sharing the 0.4.0 Session/environment surfaces, independent
// of the production Adapter registry. Do not infer support from a 0.4 prefix.
// dsh-v0.4.0-alpha.1 still uses the unary session/search Remote.
export const dsh040Protocols = {
  '0.4.0-alpha.1': 'alpha401',
  '0.4.0-alpha.2': 'alpha402',
  '0.4.0-alpha.3': 'alpha403',
  '0.4.0-rc.1': 'rc401',
  '0.4.0-rc.2': 'rc402',
  '0.4.1-alpha.1': 'alpha411',
} as const

export function isDsh040(version: string): version is keyof typeof dsh040Protocols {
  return Object.hasOwn(dsh040Protocols, version)
}
