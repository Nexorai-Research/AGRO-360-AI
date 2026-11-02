// Guard for every place that creates or drops a database by NAME. CI helpers run DROP DATABASE ... WITH (FORCE); a wrong name must never be able to reach a real
// database such as the developer database (agro360) or postgres. Pure and dependency-free so it is unit-tested without a database.
const THROWAWAY = /^agro_(ci|test)_[a-z0-9_]{1,30}$/;

export function isThrowawayDbName(name: string): boolean {
  return THROWAWAY.test(name);
}

/** Returns the name when it is a throw-away database (agro_ci_* or agro_test_*), otherwise throws. `what` names the setting for the message. */
export function assertThrowawayDbName(name: string, what = 'database'): string {
  if (!isThrowawayDbName(name))
    throw new Error(
      `refusing to use "${name}" as a ${what}: throw-away databases must be named agro_ci_* or agro_test_* (never a real database such as agro360 or postgres)`,
    );
  return name;
}
