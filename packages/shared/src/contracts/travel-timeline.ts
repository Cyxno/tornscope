/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";
import { ProvenanceSchema } from "./core.js";
import { KpiValueSchema } from "./dashboard.js";
import { FeatureAvailabilitySchema } from "./identity.js";

export const TravelSummaryResponseSchema = z.object({
  range: z.object({ from: z.number(), to: z.number() }),
  /**
   * Permission-aware availability per section (Phase: partial modules).
   * Absent on older clients; populated from the central feature matrix.
   */
  availability: z
    .object({
      current: FeatureAvailabilitySchema,
      history: FeatureAvailabilitySchema,
      purchases: FeatureAvailabilitySchema,
      profit: FeatureAvailabilitySchema,
    })
    .optional(),
  trips: z.number(),
  /**
   * Historical source coverage vs TornScope tracked history:
   * - trackingSince: earliest permanently stored travel evidence — trips
   *   never disappear when Torn prunes its logs
   * - sourceAvailableFrom: oldest travel log Torn still exposes (per the
   *   last backward walk) — reconstructions BEFORE this point are impossible
   */
  coverage: z.object({
    /** Earliest permanently stored travel evidence (tracking start). */
    trackingSince: z.number().nullable(),
    /** Earliest COMPLETE stored trip (depart + return both present). */
    completeTripsFrom: z.number().nullable(),
    /** Oldest travel log observed by the deepest backward walk so far. */
    sourceAvailableFrom: z.number().nullable(),
  }),
  estimatedProfit: KpiValueSchema,
  averageTripProfit: KpiValueSchema,
  profitPerHour: KpiValueSchema,
  topDestination: z.object({ destination: z.string().nullable(), profit: z.number().nullable() }),
  topItem: z.object({ item: z.string().nullable(), profit: z.number().nullable() }),
  /**
   * Economically important items surfaced BY NAME with their share of travel
   * spend — meaningful items (e.g. Xanax) never hide inside "other".
   */
  topItems: z.array(
    z.object({
      item: z.string(),
      category: z.string(),
      quantity: z.number(),
      spend: z.number(),
      estimatedProfit: z.number().nullable(),
      /** Fraction of total in-range travel spend (0..1). */
      spendShare: z.number(),
    })
  ),
  profitSeries: z.array(z.object({ t: z.number(), profit: z.number() })),
  profitByDestination: z.array(
    z.object({ destination: z.string(), trips: z.number(), profit: z.number(), provenance: ProvenanceSchema })
  ),
  itemsByCategory: z.array(
    z.object({
      category: z.string(),
      quantity: z.number(),
      spend: z.number(),
      estimatedValue: z.number().nullable(),
    })
  ),
  /**
   * Abroad purchases whose trip could not be reconstructed (Torn keeps
   * travel-transition logs for a limited window, so the departure evidence
   * may predate collection). Their spend is real but not attributable to a
   * trip; provenance is incomplete by nature.
   */
  unattachedPurchases: z.object({
    count: z.number(),
    spend: z.number(),
    itemsBought: z.number(),
  }),
  /**
   * 2.0.5 travel/OC conflict input: median FLIGHT duration per destination
   * (seconds) over the player's own completed trips — exact recorded data,
   * stable per-destination game mechanic. Destinations without history are
   * absent: callers treat that as "duration unknown" and never invent one.
   */
  travelDurations: z.record(z.string(), z.number()),
  /**
   * 2.1.0 historical travel overview (absent on older payloads): trip
   * volume, flight time and per-destination economics. Flight time counts
   * only recorded durations / complete depart-return pairs.
   */
  overview: z
    .object({
      trips: z.number(),
      flightTimeSeconds: z.number(),
      averageFlightSeconds: z.number().nullable(),
      destinationsVisited: z.number(),
      tripsPerDay: z.number().nullable(),
      byDestination: z.array(
        z.object({
          destination: z.string(),
          trips: z.number(),
          flightTimeSeconds: z.number(),
          averageFlightSeconds: z.number().nullable(),
          itemsBought: z.number(),
          spend: z.number(),
          estimatedRevenue: z.number().nullable(),
          estimatedProfit: z.number().nullable(),
          averageProfitPerTrip: z.number().nullable(),
          averageProfitPerHour: z.number().nullable(),
          lastVisitAt: z.number(),
        })
      ),
      daily: z.array(
        z.object({
          t: z.number(),
          trips: z.number(),
          flightTimeSeconds: z.number(),
          profit: z.number().nullable(),
        })
      ),
    })
    .optional(),
});
export type TravelSummaryResponse = z.infer<typeof TravelSummaryResponseSchema>;

export const TravelTripDtoSchema = z.object({
  id: z.string(),
  departedAt: z.number(),
  returnedAt: z.number().nullable(),
  destination: z.string(),
  durationSeconds: z.number().nullable(),
  itemsBought: z.number(),
  spend: z.number(),
  estimatedRevenue: z.number().nullable(),
  estimatedProfit: z.number().nullable(),
  profitPerHour: z.number().nullable(),
  provenance: ProvenanceSchema,
  items: z.array(
    z.object({
      id: z.string(),
      itemName: z.string(),
      category: z.string(),
      quantity: z.number(),
      unitCost: z.number(),
      totalCost: z.number(),
      estimatedUnitValue: z.number().nullable(),
      estimatedProfit: z.number().nullable(),
    })
  ),
});
export type TravelTripDto = z.infer<typeof TravelTripDtoSchema>;

export const TimelineEventDtoSchema = z.object({
  id: z.string(),
  occurredAt: z.number(),
  type: z.string(),
  category: z.string().nullable(),
  title: z.string(),
  description: z.string().nullable(),
  amount: z.number().nullable(),
  source: z.string(),
  provenance: ProvenanceSchema,
});
export type TimelineEventDto = z.infer<typeof TimelineEventDtoSchema>;

