// identity.ts — the one place files and channels are matched.
//
// A file is identified by GateLab's file id within a session and, across sessions, by the
// acquisition the cytometer recorded in it ($TOT, $DATE, $BTIM, $ETIM, GUID: engine/fileIdentity.ts),
// which a workspace saves with each declaration. A file name only nominates candidates. A channel
// is identified by its key (ResolvedChannel.key: its $PnN, or its marker where the file is keyed by
// marker, made unique within the file: engine/channels.ts). A Panel-tab label and a marker are
// display only.
//
// Code that paired two things by a name or a label gave nine findings of the 2026-12-12 code review
// (PERS-3, IMG-4, FJE-2, FJE-3, FCS-5, FCS-6, FCS-7, FJI-4, CHOR-2). Every matcher is here, and
// tools/identity-check refuses a new comparison of file names or channel labels anywhere else in
// src/. The matchers that already live in the frozen engine are re-exported, not copied: they stay
// where they are, under the engine freeze. What is defined here is what the fixes of those findings
// wrote at their call sites, with the behaviour they have there.

import {
  compareIdentity,
  identityKeywords,
  sameFileName,
  type IdentityComparison,
  type IdentityDifference,
  type RecordedIdentity,
} from "../engine/fileIdentity";
import type { ResolvedChannel } from "../engine/channels";

export {
  compareIdentity,
  describeAgreement,
  describeContradiction,
  identityKeywords,
  pairFile,
  sameFileName,
  verdictRank,
  IDENTITY_KEYS,
  type FilePairing,
  type IdentityComparison,
  type IdentityDifference,
  type IdentityKey,
  type IdentityVerdict,
  type PairCandidate,
  type RecordedIdentity,
} from "../engine/fileIdentity";
export {
  describeRequirement,
  indistinguishableDuplicateNames,
  planWorkspaceFcsRelink,
  type AmbiguousWorkspaceFcsMatch,
  type WorkspaceFcsCandidate,
  type WorkspaceFcsRelinkPlan,
  type WorkspaceFcsRequirement,
} from "../engine/workspaceRelink";

type Keywords = Readonly<Record<string, string>> | null | undefined;

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

/** The loaded file of this GateLab file id: within a session, a file is its id. */
export function fileById<T extends { readonly id: string }>(files: readonly T[], id: string | null | undefined): T | undefined {
  return id == null ? undefined : files.find((file) => file.id === id);
}

/**
 * A file name as relinking compares it: one Unicode form (a macOS picker hands over NFD where a
 * workspace holds NFC) and no case. It is workspaceRelink.ts's own comparison, which Revert's
 * pairing (PERS-3) and the reopened TIFF folder (IMG-4) also make.
 */
export function fileNameKey(name: string): string {
  return name.normalize("NFC").toLocaleLowerCase();
}

/** Two names the same by fileNameKey. A name nominates; it never decides between two files. */
export function sameNameIgnoringCase(a: string, b: string): boolean {
  return fileNameKey(a) === fileNameKey(b);
}

/**
 * The files a name nominates, by sameFileName (stem, no case, one Unicode form). Where more than one
 * is returned, the name cannot say which: the file id or the recorded acquisition decides, or the
 * user is asked.
 */
export function filesNamed<T>(files: readonly T[], name: string, nameOf: (file: T) => string = (file) => (file as { name: string }).name): T[] {
  return files.filter((file) => sameFileName(nameOf(file), name));
}

/**
 * A file name without its last extension, in one Unicode form and without case: how a waveform
 * file (.cvw) names the FCS whose cell images it holds. Any last extension goes, so "D1.cvw" and
 * "D1.fcs" share the stem "d1"; nothing is trimmed.
 */
export function fileStemKey(name: string): string {
  return name.replace(/\.[^.]*$/, "").normalize("NFC").toLocaleLowerCase();
}

/**
 * The files whose stem, by fileStemKey, is that of `name`, in the order given. Where a .cvw chosen
 * in the open dialog is attached to a loaded file, the first of these takes it: the stem is all
 * that is compared, and no recorded acquisition is (App attachCvwFromOpen).
 */
export function filesWithStem<T>(files: readonly T[], name: string, nameOf: (file: T) => string = (file) => (file as { name: string }).name): T[] {
  const key = fileStemKey(name);
  return files.filter((file) => fileStemKey(nameOf(file)) === key);
}

/** A sample as a saved hosted workspace records it: its id, if any, and the name it was saved under. */
export interface SavedHostedSample {
  readonly sampleId?: string;
  readonly fileName?: string;
}

/**
 * The saved sample whose state a reopened SCE sample takes: the one saved with the sample's id
 * (`<dataset id>:<sample id>`); else the first saved under the sample's label as its file name,
 * compared exactly; else the one saved at the sample's place in the list, only when that one has no
 * id, so that no sample takes another's state by its place. An object reopened under another R name
 * has another dataset id, and then the label decides. The hosted restore pairs saved samples so
 * (hostedRestore.ts savedSampleIdMap; host/hostedWorkspace.ts hostedSamples and
 * remapCanonicalWorkspaceV3 write the same rule under the engine freeze).
 */
export function savedHostedSampleFor<T extends SavedHostedSample>(
  saved: readonly T[],
  sample: { readonly id: string; readonly label: string },
  datasetId: string,
  index: number,
): T | undefined {
  const id = `${datasetId}:${sample.id}`;
  const positional = saved[index];
  return (
    saved.find((candidate) => candidate.sampleId === id) ??
    saved.find((candidate) => candidate.fileName === sample.label) ??
    (positional && !positional.sampleId ? positional : undefined)
  );
}

/**
 * What a file's keywords say of an acquisition a record holds: the comparison, or null when the
 * record holds none. A record without an identity was saved before identities were, and neither
 * confirms nor contradicts a file.
 */
export function acquisitionComparison(recorded: RecordedIdentity | null | undefined, keywords: Keywords): IdentityComparison | null {
  return recorded ? compareIdentity(recorded, identityKeywords(keywords)) : null;
}

/**
 * File to declaration: may a file whose keywords are these be the workspace declaration that
 * recorded this acquisition? Where the workspace declares the file's name once, any file its
 * recorded acquisition does not contradict, and any where either side records nothing. Where it
 * declares the name twice, only a file the recorded acquisition confirms: one of the two would
 * otherwise take the other's file. As reopening pairs an open or remembered file with a declaration
 * (App resolveKnownReferenceFcs) and Revert pairs a loaded file with one (PERS-3).
 */
export function fileFitsDeclaration(recorded: RecordedIdentity | null | undefined, keywords: Keywords, opts: { duplicate?: boolean } = {}): boolean {
  if (opts.duplicate) {
    return !!recorded && !!keywords && compareIdentity(recorded, identityKeywords(keywords)).verdict === "confirmed";
  }
  return !recorded || !keywords || compareIdentity(recorded, identityKeywords(keywords)).verdict !== "contradicted";
}

/**
 * File to data set: where a data set's file was found by its name alone (its saved identity is the
 * data set's own, which the whole file's first data set cannot confirm), what the data set taken
 * out of it contradicts of the recorded acquisition, or null when nothing does. Non-null means a
 * same-named file of another acquisition (FCS-5).
 */
export function dataSetContradiction(recorded: RecordedIdentity | null | undefined, dataSetKeywords: Keywords): IdentityDifference[] | null {
  const comparison = acquisitionComparison(recorded, dataSetKeywords);
  return comparison?.verdict === "contradicted" ? comparison.differ : null;
}

// ---------------------------------------------------------------------------------------------
// Channels
// ---------------------------------------------------------------------------------------------

/** What channelKeyForLabel needs of a Sample. */
export interface LabelledChannels {
  readonly channels: readonly Pick<ResolvedChannel, "key">[];
  channelLabel(idx: number): string;
  keyForLabel(label: string): string;
}

/**
 * Label to channel key: the channel a display label stands for, where only a label was given (the
 * renderer reports a drawn gate's and a clicked axis's channels by label). A label is display only
 * and two channels may carry one (the Panel tab allows it), so the channels plotted, in the order
 * given, are tried first (FCS-6); otherwise the first channel of the label, and the label itself
 * when no channel carries it (it is a key already, or unknown), as Sample.keyForLabel.
 */
export function channelKeyForLabel(sample: LabelledChannels, label: string, plotted: readonly number[] = []): string {
  for (const idx of plotted) {
    if (sample.channels[idx] && sample.channelLabel(idx) === label) return sample.channels[idx].key;
  }
  return sample.keyForLabel(label);
}
