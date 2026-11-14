// The ONE naming policy for throw-away test databases (WP-01). Every place that creates, clones or removes a test database by NAME goes through it (via scripts/ci/disposable-cluster.ts):
// a wrong name must never be able to reach a real database such as the developer database (agro360) or postgres. Pure and dependency-free so it is unit-tested without a database.
// A name check alone is NOT enough to make a run safe (PostgreSQL roles are cluster-global): the cluster itself is verified by the preflight in disposable-cluster.ts.
//   agro_ci_*   CI template and smoke databases      agro_test_*  one database per test file
//   agro_upg_*  upgrade-path test databases
export const THROWAWAY_PREFIXES = ['agro_ci_', 'agro_test_', 'agro_upg_'] as const;
const THROWAWAY = /^agro_(ci|test|upg)_[a-z0-9_]{1,30}$/;

export function isThrowawayDbName(name: string): boolean {
  return THROWAWAY.test(name);
}

/** Returns the name when it is a throw-away database (agro_ci_*, agro_test_* or agro_upg_*), otherwise throws. `what` names the setting for the message. */
export function assertThrowawayDbName(name: string, what = 'database'): string {
  if (!isThrowawayDbName(name))
    throw new Error(
      `refusing to use "${name}" as a ${what}: throw-away databases must be named agro_ci_*, agro_test_* or agro_upg_* (never a real database such as agro360 or postgres)`,
    );
  return name;
}
