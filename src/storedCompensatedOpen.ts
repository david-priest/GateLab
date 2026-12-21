// The warning on opening a version 2 workspace saved with compensation on over values that are
// already compensated (David, 2026-12-16, decision 7): the file opens on its values as stored, is
// not compensated again, and turning compensation on stays refused (Sample.setCompensation). The
// app's open (src/workflows/openWorkspace.ts) and the headless reader (src/headless/workspace.ts)
// give this same line.
import type { StoredCompensationEvidence } from "./engine/sample";

export function storedCompensatedOpenWarning(fileName: string, evidence: StoredCompensationEvidence): string {
  const why = evidence.kind === "hosted-assay"
    ? `the drawn assay ${evidence.assayId} has the role "${evidence.role}"`
    : `its FCS keyword ${evidence.keyword} is "${evidence.value}"`;
  return `${fileName} was saved with compensation on, but its values are already compensated (${why}): ` +
    "it opens on its values as stored, not compensated again, and compensating them is refused.";
}
