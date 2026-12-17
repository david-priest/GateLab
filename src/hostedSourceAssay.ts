/**
 * A compensated layer the R host computed from one assay, met beside another (H-D2): GateLabR
 * records the assay each Apply was computed from (the application's `sourceAssayId`), and a layer
 * computed from `counts` installed beside `compcounts`, which is compensated already, would show
 * an already-compensated Original beside a Compensated computed from other values. Such a layer
 * is not installed. A header switch, and the open of a hosted workspace, keep its binding aside (saved
 * as it was) and say so, and install it when the assay it was computed from is drawn again; any
 * other restore refuses it.
 */

/** The app's translation function (useI18n's `t`). */
type Translate = (source: string, values?: Record<string, string | number>) => string;

export interface HostedSourceAssayMismatch {
  /** The file (hosted sample) the layer was for. */
  file: string;
  /** The compensation profile's name. */
  profile: string;
  /** The SCE assay holding the compensated values. */
  outputAssayId: string;
  /** The assay they were computed from, as the host records it. */
  sourceAssayId: string;
  /** The assay drawn. */
  drawnAssayId: string;
}

/** Whether a host application computed from `sourceAssayId` may be installed beside `drawnAssayId`. */
export function hostedSourceAssayMatches(sourceAssayId: string | undefined, drawnAssayId: string): boolean {
  // An application recording no source (written before the host recorded it) is not judged here.
  return !sourceAssayId || sourceAssayId === drawnAssayId;
}

/** Why a restore refuses a layer computed from another assay than the one drawn. */
export function hostedSourceAssayRefusal(mismatch: HostedSourceAssayMismatch, t: Translate): string {
  return t(
    "The compensated assay {output} of {profile} for '{file}' was computed from {source}, not from {drawn}, the assay drawn: it is not installed beside {drawn}.",
    { output: mismatch.outputAssayId, profile: mismatch.profile, file: mismatch.file, source: mismatch.sourceAssayId, drawn: mismatch.drawnAssayId },
  );
}

/** The notice for layers kept aside: one sentence per profile and source assay. */
export function hostedSourceAssayNotice(mismatches: readonly HostedSourceAssayMismatch[], t: Translate): string {
  const groups = new Map<string, HostedSourceAssayMismatch[]>();
  for (const mismatch of mismatches) {
    const key = JSON.stringify([mismatch.profile, mismatch.outputAssayId, mismatch.sourceAssayId, mismatch.drawnAssayId]);
    groups.set(key, [...(groups.get(key) ?? []), mismatch]);
  }
  return [...groups.values()].map((group) => t(
    "The compensated assay {output} of {profile} was computed from {source}, not from {drawn}: it is not installed beside {drawn}, and {files} {verb} on Original. It is kept, and comes back when {source} is drawn again.",
    {
      output: group[0].outputAssayId,
      profile: group[0].profile,
      source: group[0].sourceAssayId,
      drawn: group[0].drawnAssayId,
      files: group.map(({ file }) => file).join(", "),
      verb: group.length === 1 ? "is" : "are",
    },
  )).join("\n");
}
