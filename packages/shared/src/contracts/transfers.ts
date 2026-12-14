/**
 * AUD-37 domain split of the former contracts.ts god-module — see
 * contracts.ts (barrel). Section order preserved from the original file;
 * imports only from earlier sections (DAG) plus shared externals.
 */
import { z } from "zod";

/* -------------------------------------------------------------------------- */
/* Internal transfers (2.6.0): vault + bank movements — never P/L              */
/* -------------------------------------------------------------------------- */

export const InternalTransferAccountSchema = z.object({
  category: z.string(),
  label: z.string(),
  deposited: z.number(),
  withdrawn: z.number(),
  moved: z.number(),
  rows: z.number(),
});
export type InternalTransferAccount = z.infer<typeof InternalTransferAccountSchema>;

/**
 * Economy view: clearly separated financial lenses.
 * - Cash Flow: ONLY real cash movements (purchases, sales, fees, payouts).
 * - Economic Effect: true income/expense — value gained or lost, conversions
 *   excluded, derived bank interest included.
 * - Conversions: cash ↔ asset exchanges (bank, stocks, items, points, vault).
 * - Consumption: value of items used up — never added to the cash P&L.
 * - Wallet: reconciliation of opening cash → recorded movements → actual.
 * - Networth: Torn snapshot totals and their change over the period.
 * - Explanation: deterministic contributors + what remains unexplained.
 * The lenses are related, NOT additive — cash net + economic net +
 * conversion net does not equal net worth change.
 * Plus the estimated travel profit, kept separate from all of the above.
 */
/* -------------------------------------------------------------------------- */
/* Networth balance-sheet position (2.6.0): gross assets / liabilities / net   */
/* -------------------------------------------------------------------------- */

export const NetworthPositionLineSchema = z.object({
  current: z.number().nullable(),
  baseline: z.number().nullable(),
  change: z.number().nullable(),
});
export type NetworthPositionLine = z.infer<typeof NetworthPositionLineSchema>;

