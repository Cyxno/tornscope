/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { MONEY_CATEGORIES, MONEY_DIRECTIONS, SYNC_RESOURCES } from "../torn.js";

/* -------------------------------------------------------------------------- */
/* API response contracts                                                     */
/* -------------------------------------------------------------------------- */

export const MoneyCategorySchema = z.enum(MONEY_CATEGORIES);
export const MoneyDirectionSchema = z.enum(MONEY_DIRECTIONS);
export const SyncResourceSchema = z.enum(SYNC_RESOURCES);

export const KeyCapabilitiesSchema = z.object({
  canReadUserBasic: z.boolean(),
  canReadUserMerits: z.boolean(),
  canReadUserStocks: z.boolean(),
  canReadUserBars: z.boolean(),
  canReadUserCooldowns: z.boolean(),
  canReadUserEducation: z.boolean(),
  canReadUserTravel: z.boolean(),
  canReadUserMoney: z.boolean(),
  canReadUserLogs: z.boolean(),
  canReadUserAttacks: z.boolean(),
  canReadUserNetworth: z.boolean(),
  canReadUserEvents: z.boolean(),
  canReadUserPersonalStats: z.boolean(),
  canReadFactionBasic: z.boolean(),
  canReadFactionMembers: z.boolean(),
  canReadFactionRankedWars: z.boolean(),
  canReadFactionChains: z.boolean(),
  canReadFactionCrimes: z.boolean(),
  canReadFactionArmoryNews: z.boolean(),
  canReadFactionBalance: z.boolean(),
  canReadFactionLogs: z.boolean(),
});
export type KeyCapabilitiesDto = z.infer<typeof KeyCapabilitiesSchema>;

/** Honest per-feature data state (permission vs source; live vs stale). */
export const FeatureAvailabilitySchema = z.object({
  state: z.enum(["available_live", "available_historical", "partial", "stale_permission", "unavailable_permission", "unavailable_source"]),
  /** Friendly name of the missing permission (null when not permission-caused). */
  requiresLabel: z.string().nullable(),
  /** Technical Torn selections to grant (details view). */
  requiresSelections: z.array(z.string()),
  /** Previously collected history still exists for this feature. */
  hasHistoricalData: z.boolean(),
  lastRefreshedAt: z.number().nullable(),
});
export type FeatureAvailabilityDto = z.infer<typeof FeatureAvailabilitySchema>;

/** Result of validating a key WITHOUT storing it (replace-key preview flow). */
export const ApiKeyValidationResponseSchema = z.object({
  valid: z.boolean(),
  tornId: z.number().nullable(),
  tornName: z.string().nullable(),
  accessLevel: z.number().nullable(),
  accessType: z.string().nullable(),
  capabilities: KeyCapabilitiesSchema.nullable(),
  /** Old -> new comparison against the currently stored key (null without one). */
  capabilityChange: z
    .object({ newlyAvailable: z.array(z.string()), newlyUnavailable: z.array(z.string()) })
    .nullable(),
  /** True when the new key grants strictly fewer detected capabilities. */
  downgrade: z.boolean(),
  /** True when the new key grants capabilities the stored one lacks. */
  upgrade: z.boolean(),
});
export type ApiKeyValidationResponse = z.infer<typeof ApiKeyValidationResponseSchema>;

/**
 * An existing TornScope profile for the same Torn identity (profile-reuse
 * flow). Returned when a NEW browser validates a key whose Torn ID already
 * has a non-demo profile — the browser then chooses to link or replace.
 */
export const ExistingProfileInfoSchema = z.object({
  tornId: z.number(),
  name: z.string().nullable(),
  level: z.number().nullable(),
  factionName: z.string().nullable(),
  /** The access level stored on that profile (Full/Limited/...). */
  storedAccess: z.object({ level: z.number().nullable(), type: z.string().nullable() }).nullable(),
  history: z.object({
    earliestAt: z.number().nullable(),
    timelineEvents: z.number(),
    moneyEvents: z.number(),
    drugEvents: z.number(),
    crimeEvents: z.number(),
    combatEvents: z.number(),
    travelTrips: z.number(),
  }),
});
export type ExistingProfileInfo = z.infer<typeof ExistingProfileInfoSchema>;

/** Result of linking the current browser session to an existing profile. */
export const ProfileLinkResultSchema = z.object({
  linked: z.boolean(),
  /** True when the session was already bound to this profile (idempotent). */
  alreadyLinked: z.boolean(),
  profile: ExistingProfileInfoSchema.nullable(),
  /** Explicit note: linking never changes the stored API key. */
  storedKeyUntouched: z.boolean(),
});
export type ProfileLinkResult = z.infer<typeof ProfileLinkResultSchema>;

export const MeResponseSchema = z.object({
  userId: z.string(),
  displayName: z.string(),
  /** IANA timezone used for rendering human-readable times (default UTC). */
  timezone: z.string(),
  isDemo: z.boolean(),
  /** 2.0.5 heads-up pre-alert thresholds (minutes; profile-level, from
   *  NotificationPreference.typeConfig with defaults filled in). */
  headsUp: z.object({
    travelPreMin: z.number(),
    drugPreMin: z.number(),
    boosterPreMin: z.number(),
    medicalPreMin: z.number(),
    ocPreMin: z.number(),
    bankPreMin: z.number(),
  }),
  /** Detected key capabilities (null while no key is connected). */
  capabilities: KeyCapabilitiesSchema.nullable(),
  /** Torn's own access description for the stored key (e.g. "Full Access"). */
  accessType: z.string().nullable(),
  /** Numeric Torn access level (1=Public … 4=Full) when known. */
  accessLevel: z.number().nullable(),
  torn: z
    .object({
      tornId: z.number(),
      name: z.string(),
      level: z.number(),
      rank: z.string().nullable(),
      factionId: z.number().nullable(),
      factionName: z.string().nullable(),
    })
    .nullable(),
  hasApiKey: z.boolean(),
  needsOnboarding: z.boolean(),
  /** A demo dataset exists and can be explored (no API key required). */
  demoAvailable: z.boolean(),
  /** Number of active (non-revoked) browser sessions on THIS profile. */
  activeSessions: z.number(),
  syncHealth: z.object({
    lastSuccessAt: z.number().nullable(),
    running: z.boolean(),
    errorCount: z.number(),
  }),
  /**
   * First-run phase (no_key / queued / syncing / partial / caught_up / failed)
   * derived from the per-resource sync states — the UI uses this to let the
   * player in as soon as basic account data is live instead of blocking on
   * the historical backfill.
   */
  setupPhase: z.enum(["no_key", "queued", "syncing", "partial", "caught_up", "failed"]),
});
export type MeResponse = z.infer<typeof MeResponseSchema>;
