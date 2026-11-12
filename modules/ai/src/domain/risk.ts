// M15 risk scheme (ADR 0018): ONE scheme, D3301 tiers T0..T3 plus PROHIBITED. The autonomy levels L0..L3 of the proposed package are only a mapping onto it.
// L4 "bounded automation" does not exist: AI is advisory by default and a human approves every consequential action.
export type RiskTier = 'T0' | 'T1' | 'T2' | 'T3' | 'PROHIBITED';
export type AutonomyLevel = 'L0' | 'L1' | 'L2' | 'L3';

export interface TierRule {
  tier: RiskTier;
  meaning: string;
  /** A person must approve before anything is written to a domain module. */
  needsApproval: boolean;
  /** The approver must be a qualified person (T3: credit, compliance, agronomy, payment). */
  needsQualifiedApprover: boolean;
  /** Whether the system may take the action at all. */
  executable: boolean;
}

export const TIERS: Readonly<Record<RiskTier, TierRule>> = {
  T0: { tier: 'T0', meaning: 'Informational: summaries, search, report drafts', needsApproval: false, needsQualifiedApprover: false, executable: false },
  T1: {
    tier: 'T1',
    meaning: 'Reversible low-impact suggestion: forecast display, reorder hints',
    needsApproval: false,
    needsQualifiedApprover: false,
    executable: false,
  },
  T2: {
    tier: 'T2',
    meaning: 'Business-impacting draft: PO draft, price suggestion, message draft',
    needsApproval: true,
    needsQualifiedApprover: false,
    executable: true,
  },
  T3: {
    tier: 'T3',
    meaning: 'Regulated, financial or security-sensitive: credit, compliance, pesticide advice',
    needsApproval: true,
    needsQualifiedApprover: true,
    executable: true,
  },
  PROHIBITED: {
    tier: 'PROHIBITED',
    meaning: 'Never executed: direct SQL or ledger edits, autonomous payment, unreviewed agronomy',
    needsApproval: true,
    needsQualifiedApprover: true,
    executable: false,
  },
};

const LEVEL_TO_TIER: Readonly<Record<AutonomyLevel, RiskTier>> = { L0: 'T0', L1: 'T1', L2: 'T2', L3: 'T3' };
export const tierOfLevel = (l: AutonomyLevel): RiskTier => LEVEL_TO_TIER[l];
export const tierRule = (t: RiskTier): TierRule => TIERS[t];
