/**
 * The refusal, defined once.
 *
 * A refused run reached no judgement about the endpoint — today that means a 401 or
 * 403 came back during the run. Every channel has to say the same thing about it: no
 * rung, no ceilings, no recommendation, and one sentence that explains why. The
 * terminal, the JSON, the Markdown and the HTML report all render from this module
 * instead of each re-deciding what a refusal means, so a fix to the wording or a new
 * kind of refusal cannot land in one document and miss the other three.
 */

import type { Verdict } from '../types.js';

/** What the human-readable channels print in place of a rung. */
export const NO_VERDICT_LABEL = 'No verdict';
/** The terminal prints it upper-case, to sit where `VERDICT <rung>` would. */
export const NO_VERDICT_TERMINAL = 'NO VERDICT';
/** The half-sentence that follows the label. */
export const NO_VERDICT_SENTENCE = 'the run was refused before it could judge the endpoint';

export interface RefusalView {
  /** The one sentence every channel prints, whatever the kind of refusal was. */
  note: string;
  /** The HTTP status the refusal was decided from, when the evidence carried one. */
  status: number | null;
}

/** Whether this run reached a judgement at all. */
export function isRefused(verdict: Verdict): boolean {
  return verdict.finalState === 'refused';
}

/** The refusal, or `null` when the run adjudicated normally. */
export function refusalOf(verdict: Verdict): RefusalView | null {
  if (!isRefused(verdict)) return null;
  return {
    note: verdict.refusal?.note ?? NO_VERDICT_SENTENCE,
    status: verdict.refusal?.status ?? null,
  };
}
