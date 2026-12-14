/**
 * Whether the gates a Cytobank Gating-ML export tailors under one file name belong to more than
 * one Cytobank file. Cytobank can hold two files of one exact name, each with its own fcs_file_id
 * and its own tailored gates; cytobankTailoredFiles lists them as one source with no fileId, and
 * cytobankDocumentForFile then uses neither file's coordinates (engine/gatingml.ts). The import
 * says so here, rather than that the file's own coordinates were used (headless) or nothing (app).
 *
 * Read as the engine reads a tailored gate: an element of the document's top level that is a
 * rectangle, polygon or ellipsoid gate, whose custom_info/cytobank names the file exactly in
 * fcs_file_filename and the file's id in fcs_file_id.
 */
const GEOMETRIC_GATES = new Set(["RectangleGate", "PolygonGate", "EllipsoidGate"]);

function child(el: Element | null, name: string): Element | null {
  if (!el) return null;
  for (const c of Array.from(el.children)) if (c.localName === name) return c;
  return null;
}

export function cytobankNameHoldsSeveralFiles(xmlText: string, fileName: string): boolean {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  if (doc.getElementsByTagName("parsererror").length) return false;
  const ids = new Set<string>();
  for (const el of Array.from(doc.documentElement.children)) {
    if (!GEOMETRIC_GATES.has(el.localName)) continue;
    const cb = child(child(el, "custom_info"), "cytobank");
    if (child(cb, "fcs_file_filename")?.textContent?.trim() !== fileName.trim()) continue;
    const id = child(cb, "fcs_file_id")?.textContent?.trim();
    if (id) ids.add(id);
  }
  return ids.size > 1;
}
