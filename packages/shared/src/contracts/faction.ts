/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { FeatureAvailabilitySchema } from "./identity.js";

/* -------------------------------------------------------------------------- */
/* Faction                                                                     */
/* -------------------------------------------------------------------------- */

export const FactionInfoSchema = z.object({
  factionId: z.number().nullable(),
  name: z.string().nullable(),
  tag: z.string().nullable(),
  respect: z.number().nullable(),
  members: z.number().nullable(),
  bestChain: z.number().nullable(),
  rankName: z.string().nullable(),
  rankWins: z.number().nullable(),
});

export type WarStatProvenance = "exact_from_war_api" | "derived_from_attacks" | "unavailable";

export const FactionWarMemberRowSchema = z.object({
  tornId: z.number().nullable(),
  name: z.string().nullable(),
  warId: z.number(),
  attacks: z.number(),
  wins: z.number(),
  losses: z.number(),
  respect: z.number(),
  mugs: z.number(),
  hospitalizes: z.number(),
  payout: z.number().nullable(),
  provenance: z.enum(["exact_from_war_api", "derived_from_attacks", "unavailable"]),
});
export type FactionWarMemberRow = z.infer<typeof FactionWarMemberRowSchema>;

export const RankedWarRowSchema = z.object({
  tornWarId: z.number(),
  opponentName: z.string().nullable(),
  startedAt: z.number(),
  endedAt: z.number().nullable(),
  result: z.enum(["win", "loss", "ongoing", "draw"]),
  ourScore: z.number().nullable(),
  opponentScore: z.number().nullable(),
  durationSeconds: z.number().nullable(),
  knownPayoutTotal: z.number(),
  personalPayout: z.number().nullable(),
  myAttacks: z.number(),
  myWins: z.number(),
  myRespect: z.number(),
  linkage: z.enum(["exact", "time_window_match", "unmatched"]),
});
export type RankedWarRow = z.infer<typeof RankedWarRowSchema>;

/* -------------------------------------------------------------------------- */
/* Faction snapshot history (2.6.0) — respect & members over time              */
/* -------------------------------------------------------------------------- */

export const FactionTrendPointSchema = z.object({
  t: z.number(),
  respect: z.number().nullable(),
  members: z.number().nullable(),
});
export type FactionTrendPoint = z.infer<typeof FactionTrendPointSchema>;

export const FactionTrendLineSchema = z.object({
  opening: z.number().nullable(),
  closing: z.number().nullable(),
  delta: z.number().nullable(),
  ratePerDay: z.number().nullable(),
});

export const FactionOverviewResponseSchema = z.object({
  /** Stored FactionSnapshot history (2.6.0) — every point is a real stored
   *  snapshot, never fabricated. Null when the faction has no snapshots. */
  factionTrend: z
    .object({
      series: z.array(FactionTrendPointSchema),
      delta: z.object({
        respect: FactionTrendLineSchema,
        members: FactionTrendLineSchema,
        trackingSince: z.number().nullable(),
        points: z.number(),
      }),
    })
    .nullable(),
  availability: z
    .object({
      basic: FeatureAvailabilitySchema,
      members: FeatureAvailabilitySchema,
      rankedWars: FeatureAvailabilitySchema,
      organizedCrimes: FeatureAvailabilitySchema,
      armoryHistory: FeatureAvailabilitySchema,
      balance: FeatureAvailabilitySchema,
    })
    .optional(),
  faction: FactionInfoSchema,
  membership: z.object({
    isMember: z.boolean(),
    joinedAt: z.number().nullable(),
    position: z.string().nullable(),
    daysInFaction: z.number().nullable(),
  }),
  currentWar: z
    .object({
      tornWarId: z.number(),
      opponentName: z.string().nullable(),
      startedAt: z.number(),
      ourScore: z.number().nullable(),
      opponentScore: z.number().nullable(),
      targetScore: z.number().nullable(),
      myAttacks: z.number(),
      myRespect: z.number(),
    })
    .nullable(),
  currentChain: z
    .object({
      chain: z.number(),
      max: z.number().nullable(),
      startedAt: z.number().nullable(),
    })
    .nullable(),
  balance: z
    .object({
      money: z.number().nullable(),
      points: z.number().nullable(),
      capturedAt: z.number().nullable(),
    })
    .nullable(),
  wars: z.object({ total: z.number(), wins: z.number(), losses: z.number(), ongoing: z.number() }),
  /** Newest first — lets Overview show real war history without the wars tab. */
  recentWars: z.array(
    z.object({
      tornWarId: z.number(),
      opponentName: z.string().nullable(),
      startedAt: z.number(),
      endedAt: z.number().nullable(),
      result: z.enum(["win", "loss", "ongoing", "draw"]),
      ourScore: z.number().nullable(),
      opponentScore: z.number().nullable(),
    })
  ),
  payouts: z.object({
    /** Faction income rows actually matched to a ranked war (conservative). */
    knownTotal: z.number(),
    personalTotal: z.number(),
    /** Faction income rows carrying OC scenario metadata (exact OC payouts). */
    ocTotal: z.number(),
    /** Faction income rows with no war or OC linkage. */
    unmatchedTotal: z.number(),
  }),
  coverage: z.object({
    warsEarliest: z.number().nullable(),
    warsLatest: z.number().nullable(),
    chainsStored: z.number(),
    ocsStored: z.number(),
  }),
});
export type FactionOverviewResponse = z.infer<typeof FactionOverviewResponseSchema>;

export const FactionRankedWarsResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  wars: z.array(RankedWarRowSchema),
});
export type FactionRankedWarsResponse = z.infer<typeof FactionRankedWarsResponseSchema>;

export const FactionMemberRowSchema = z.object({
  memberId: z.number(),
  name: z.string().nullable(),
  position: z.string().nullable(),
  level: z.number().nullable(),
  daysInFaction: z.number().nullable(),
  /** Live-ish status from the roster (e.g. "Okay" / "Hospital") when known. */
  status: z.string().nullable(),
  lastActionAt: z.number().nullable(),
  isCurrentUser: z.boolean(),
  warAttacks: z.number(),
  warWins: z.number(),
  warRespect: z.number(),
  warMugs: z.number(),
  warHospitalizes: z.number(),
});
export type FactionMemberRow = z.infer<typeof FactionMemberRowSchema>;

export const FactionMembersResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  factionId: z.number().nullable(),
  members: z.array(FactionMemberRowSchema),
});
export type FactionMembersResponse = z.infer<typeof FactionMembersResponseSchema>;

export type FactionChainRow = z.infer<typeof FactionChainRowSchema>;

export const FactionChainRowSchema = z.object({
  chainId: z.number(),
  chain: z.number(),
  respect: z.number().nullable(),
  startedAt: z.number(),
  endedAt: z.number(),
  durationSeconds: z.number(),
  myAttacks: z.number(),
  myRespect: z.number(),
});

export const FactionChainsResponseSchema = z.object({
  chains: z.array(FactionChainRowSchema),
});
export type FactionChainsResponse = z.infer<typeof FactionChainsResponseSchema>;

export const FactionOcParticipantSchema = z.object({
  memberId: z.number().nullable(),
  memberName: z.string().nullable(),
  position: z.string().nullable(),
  outcome: z.string().nullable(),
  progress: z.number().nullable(),
  checkpointPassRate: z.number().nullable(),
  isOwner: z.boolean(),
});
export type FactionOcParticipant = z.infer<typeof FactionOcParticipantSchema>;

export const FactionOcRowSchema = z.object({
  ocId: z.number(),
  name: z.string(),
  status: z.string(),
  /** Grouped lifecycle state derived from the Torn status string. */
  state: z.enum(["active", "completed", "expired"]),
  difficulty: z.number().nullable(),
  /**
   * OC tier — Torn's difficulty rating is the tier number players refer to.
   * Null when Torn provides no tier/difficulty for this OC (never guessed).
   */
  tier: z.number().nullable(),
  executedAt: z.number().nullable(),
  /** Planning/start times where Torn provides them (unix seconds). */
  planningAt: z.number().nullable(),
  readyAt: z.number().nullable(),
  /** Slots positively filled (participant present) out of total slots. */
  slotsFilled: z.number(),
  slotsTotal: z.number(),
  myParticipation: z.boolean(),
  /** The user's slot position in this OC, when positively participating. */
  myPosition: z.string().nullable(),
  /** False when the stored payload carries no participant ids ("Mine" = Unavailable). */
  participantsIdentifiable: z.boolean(),
  rewardMoney: z.number().nullable(),
  rewardRespect: z.number().nullable(),
  rewardItems: z.array(z.object({ id: z.number(), quantity: z.number() })).nullable(),
  /** Reward items resolved to names/kinds with per-item estimated values. */
  rewardItemsDetailed: z.array(
    z.object({
      itemId: z.number(),
      name: z.string(),
      quantity: z.number(),
      kind: z.enum(["drug", "weapon", "vehicle", "armor", "other"]),
      estimatedUnitValue: z.number().nullable(),
      estimatedValue: z.number().nullable(),
    })
  ),
  /**
   * Cash (Torn-reported) + estimated catalog value of priced reward items.
   * Null when the OC carries no item rewards; unpriced items are excluded
   * from the total and flagged by rewardValueComplete.
   */
  rewardEstimatedTotal: z.number().nullable(),
  /** False when some reward item has no catalog price (total is partial). */
  rewardValueComplete: z.boolean(),
  payoutPercentage: z.number().nullable(),
  paidBy: z.number().nullable(),
  paidAt: z.number().nullable(),
  payoutType: z.string().nullable(),
  participants: z.array(FactionOcParticipantSchema),
});

export type FactionOcRow = z.infer<typeof FactionOcRowSchema>;

export const FactionOcsResponseSchema = z.object({
  ocs: z.array(FactionOcRowSchema),
  note: z.string().nullable(),
});
export type FactionOcsResponse = z.infer<typeof FactionOcsResponseSchema>;

export const FactionLedgerResponseSchema = z.object({
  snapshots: z.array(
    z.object({
      capturedAt: z.number(),
      money: z.number().nullable(),
      points: z.number().nullable(),
    })
  ),
    payouts: z.array(
      z.object({
        occurredAt: z.number(),
        amount: z.number(),
        description: z.string().nullable(),
        sourceRef: z.string(),
        /** "oc" = exact OC scenario linkage; "unmatched" = unknown origin. */
        kind: z.enum(["oc", "unmatched"]),
        scenario: z.string().nullable(),
      })
    ),
});
export type FactionLedgerResponse = z.infer<typeof FactionLedgerResponseSchema>;


