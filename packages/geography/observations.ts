import type { GeographicSeries, Observation } from '../scene';

/** UTC intervals include their start date and exclude their end date. Gaps stay empty. */
export function observationAt(series: GeographicSeries, time?: number): Observation | undefined {
  if (time === undefined || !Number.isFinite(time)) return;
  const observations = series.observations;
  let low = 0;
  let high = observations.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (Date.parse(observations[middle].start) <= time) low = middle + 1;
    else high = middle;
  }
  const observation = observations[low - 1];
  return observation && time < Date.parse(observation.end) ? observation : undefined;
}

export const observationLabel = (observation: Observation) => observation.label ?? observation.start;
