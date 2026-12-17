/**
 * The header's sentence when the drawn SCE assay is not compensated but the object holds one that
 * is (H-D3). After GateLabR's Apply the object holds `gatelab_compensated` beside an `exprs` that is
 * still asinh(counts / cofactor), and the app opens on `exprs` by default: gates drawn there read
 * uncompensated values, which nothing on screen said.
 */
import type { GateLabHostAssayDescriptor, GateLabHostDatasetDescriptor } from "./host/datasetContract";

/** The app's translation function (useI18n's `t`). */
type Translate = (source: string, values?: Record<string, string | number>) => string;

/**
 * One plain sentence naming the drawn assay and the compensated assays the object holds (with the
 * assay each was computed from, when the host names it: sourceAssayId), or null
 * when the drawn assay is compensated (by the host's role, or by a compensated layer of this
 * session in use) or the object holds no other compensated assay.
 */
export function hostedCompensatedAssayNote(
  dataset: Pick<GateLabHostDatasetDescriptor, "assays">,
  drawnAssayId: string | null,
  compensatedLayerInUse: boolean,
  t: Translate,
): string | null {
  if (!drawnAssayId || compensatedLayerInUse) return null;
  const drawn = dataset.assays.find(({ id }) => id === drawnAssayId);
  if (!drawn || drawn.role === "compensated") return null;
  const compensated = dataset.assays.filter(({ id, role }) => role === "compensated" && id !== drawnAssayId);
  if (compensated.length === 0) return null;
  // The source the host names for a compensated assay (sourceAssayId), when it sends one.
  const sourceOf = (a: Pick<GateLabHostAssayDescriptor, "sourceAssayId">) =>
    typeof a.sourceAssayId === "string" && a.sourceAssayId.trim() ? a.sourceAssayId : null;
  if (compensated.length === 1 && sourceOf(compensated[0])) {
    return t("{drawn} is not compensated; the SCE also holds the compensated assay {compensated}, computed from {source}.",
      { drawn: drawnAssayId, compensated: compensated[0].id, source: sourceOf(compensated[0])! });
  }
  return t(
    compensated.length === 1
      ? "{drawn} is not compensated; the SCE also holds the compensated assay {compensated}."
      : "{drawn} is not compensated; the SCE also holds the compensated assays {compensated}.",
    {
      drawn: drawnAssayId,
      compensated: compensated.map((a) => (sourceOf(a) ? t("{assay} (from {source})", { assay: a.id, source: sourceOf(a)! }) : a.id)).join(", "),
    },
  );
}
