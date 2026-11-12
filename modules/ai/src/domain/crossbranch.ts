// Cross-branch intelligence (UC-386): one product across the branches a person may see. Where one branch is short and another holds more than it needs, suggest a transfer. Advice only: a
// transfer is made on the stock screen by a person (M05); nothing moves here. Only the branches in the caller's scope are compared, so nobody sees stock they may not see (D12).
// This is NOT benchmarking against other franchises (SRC-265 stays out: it needs a privacy review).
export interface BranchRow {
  branchId: string;
  branchName: string;
  onHand: number;
  reserved: number;
  dailyDemand: number;
}
export interface BranchView extends BranchRow {
  free: number;
  /** Days the free stock lasts at the current pace; null when the branch sells none of it. */
  coverDays: number | null;
  status: 'SHORT' | 'OK' | 'SURPLUS' | 'NO_DEMAND';
}
export interface TransferSuggestion {
  fromBranchId: string;
  fromBranchName: string;
  toBranchId: string;
  toBranchName: string;
  quantity: number;
  reason: string;
}
export interface CrossBranch {
  state: 'OK' | 'INSUFFICIENT_DATA';
  reason: string | null;
  branches: BranchView[];
  transfers: TransferSuggestion[];
}
const r1 = (n: number): number => Math.round(n * 10) / 10;

/** `shortDays`: a branch with less cover than this is short. `keepDays`: a donor keeps this much cover. Defaults: 14 and 45 days. */
export function crossBranch(rows: readonly BranchRow[], opts: { shortDays?: number; keepDays?: number } = {}): CrossBranch {
  const shortDays = opts.shortDays ?? 14;
  const keepDays = opts.keepDays ?? 45;
  if (rows.length < 2)
    return { state: 'INSUFFICIENT_DATA', reason: 'fewer than two branches are visible to you, so there is nothing to compare', branches: [], transfers: [] };
  const views: BranchView[] = rows.map((b) => {
    const free = Math.max(0, b.onHand - b.reserved);
    const cover = b.dailyDemand > 0 ? r1(free / b.dailyDemand) : null;
    const status: BranchView['status'] =
      b.dailyDemand <= 0 ? (free > 0 ? 'NO_DEMAND' : 'OK') : cover! < shortDays ? 'SHORT' : free - b.dailyDemand * keepDays > 0 ? 'SURPLUS' : 'OK';
    return { ...b, free, coverDays: cover, status };
  });
  // What each donor can give: everything above `keepDays` of its own demand (all of its free stock when it sells none of it, but never more than a short branch needs).
  const give = new Map<string, number>(
    views.filter((v) => v.status === 'SURPLUS' || v.status === 'NO_DEMAND').map((v) => [v.branchId, Math.floor(v.free - v.dailyDemand * keepDays)]),
  );
  const transfers: TransferSuggestion[] = [];
  const shorts = views.filter((v) => v.status === 'SHORT').sort((a, b) => (a.coverDays as number) - (b.coverDays as number));
  for (const s of shorts) {
    let need = Math.ceil(s.dailyDemand * shortDays - s.free);
    for (const d of [...views]
      .filter((v) => (give.get(v.branchId) ?? 0) > 0)
      .sort((a, b) => (give.get(b.branchId) as number) - (give.get(a.branchId) as number))) {
      if (need <= 0) break;
      const q = Math.min(need, give.get(d.branchId) as number);
      if (q <= 0) continue;
      give.set(d.branchId, (give.get(d.branchId) as number) - q);
      need -= q;
      transfers.push({
        fromBranchId: d.branchId,
        fromBranchName: d.branchName,
        toBranchId: s.branchId,
        toBranchName: s.branchName,
        quantity: q,
        reason: `${s.branchName} has ${s.coverDays} days of cover; ${d.branchName} ${d.coverDays === null ? 'does not sell it' : `holds ${d.coverDays} days`} and keeps at least ${d.dailyDemand > 0 ? `${keepDays} days` : 'what it can spare'} after the move.`,
      });
    }
  }
  return { state: 'OK', reason: null, branches: views, transfers };
}
