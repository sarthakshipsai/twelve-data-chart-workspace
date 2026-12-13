import { recordedNumber } from "./analyst-annotations.js";
import { breakoutLookback } from "./analyst-breakouts.js";

const ratioLabel = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 4 });

export function volumeComparison(evidence, cutoff = null) {
  if (!evidence) return "";
  const { observed, average } = evidence;
  if (
    !Number.isFinite(observed) ||
    observed < 0 ||
    !Number.isFinite(average) ||
    average <= 0
  )
    return "";
  const max = Math.max(observed, average);
  const ratio = observed / average;
  const rounded = ratioLabel.format(ratio);
  const below = cutoff != null && ratio < cutoff;
  const shown = cutoff != null && rounded === ratioLabel.format(cutoff) && ratio !== cutoff
    ? recordedNumber(ratio)
    : rounded;
  // Both bars use the same linear scale, so their lengths compare reported quantities.
  const row = (label, value) =>
    '<div class="volumeRow"><span>' + label + "</span><b>" + recordedNumber(value) +
    '</b><span class="volTrack" aria-hidden="true"><i style="width:' +
    ((value / max) * 100).toFixed(3) + '%"></i></span></div>';
  return (
    '<figure class="volCompare"><figcaption><span>Relative volume</span><strong>' +
    shown + "×</strong></figcaption>" +
    row("Event candle", observed) +
    row("Prior " + breakoutLookback + " average", average) +
    (below ? '<small class="volumeCutoff">Below the ' + cutoff + "× cutoff</small>" : "") +
    "</figure>"
  );
}
