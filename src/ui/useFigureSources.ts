import { useCallback, useEffect, useRef, useState } from "react";
import type { CoreState } from "../store";
import {
  figureHierarchies,
  prepareFigureSource,
  type FigureSample,
  type FigureSource,
} from "../engine/figure";

/**
 * Prepared sources by file, shared by every mount of the hook. The Illustration and Layout tabs
 * are mounted only while shown, so a cache inside the hook was rebuilt on every switch to either,
 * regating every file each time; here it outlives the tab, and an entry is dropped when its file
 * leaves the workspace or its data or tree changes.
 */
const preparedSources = new Map<string, { signature: string; source: FigureSource }>();

/**
 * Let go of memory the figures can rebuild, before a retry of what could not be computed: the
 * prepared files other than `keepFiles` (their population masks, a byte per event per population),
 * which the tab that next shows them prepares again from the same gates, and each file's cached
 * display-space columns of the channels outside `keepChannels` (12 MB per channel per 3.2M events;
 * every channel of the file once the Illustration or Layout tab has asked for its axis ranges),
 * which are made again from the same raw values when next read. Returns the bytes of columns let go.
 */
export function releaseFigureMemory(
  keepFiles: readonly string[],
  samples: readonly Pick<FigureSample, "sample">[],
  keepChannels: ReadonlySet<string>,
): number {
  const kept = new Set(keepFiles);
  for (const id of [...preparedSources.keys()]) if (!kept.has(id)) preparedSources.delete(id);
  let bytes = 0;
  for (const sample of new Set(samples.map((entry) => entry.sample))) bytes += sample.dropDisplayColumns(keepChannels);
  return bytes;
}

/**
 * Drops every prepared source whose sample is not one of `open`. A file whose data were replaced
 * under the same id (an R host's drawn assay switched) otherwise kept its old sample, with every
 * column and display column of the old assay, in the cache until a figure tab prepared that file
 * again: 458 MiB of columns and their display copies at 3 million events by 40 channels.
 */
export function releasePreparedFigureSources(open: ReadonlySet<FigureSample["sample"]>): void {
  for (const [id, entry] of preparedSources) {
    if (!open.has(entry.source.sample)) preparedSources.delete(id);
  }
}

/** The samples the prepared sources hold, by file id: what the cache keeps alive (for tests). */
export function preparedFigureSourceSamples(): Map<string, FigureSample["sample"]> {
  return new Map([...preparedSources].map(([id, entry]) => [id, entry.source.sample]));
}

/**
 * One file per task, with cancellation on tab exit or data changes. A file that cannot be prepared
 * (the browser refusing the memory its gating needs, "Array buffer allocation failed") is named in
 * `failed` with its error, and the other files are prepared as usual; `retry` prepares the failed
 * files again, and the files already prepared come from the cache without being gated again.
 */
export function useFigureSources(
  samples: readonly FigureSample[],
  sampleIds: readonly string[],
  state: CoreState,
  dataRevision: string | number,
) {
  const cache = useRef(preparedSources);
  const [result, setResult] = useState<{
    key: string;
    sources: FigureSource[];
    pending: number;
    /** The first failed file's error, as it was before files could fail one at a time. */
    error: string | null;
    /** The error of each file that could not be prepared, by file id. */
    failed: Record<string, string>;
  }>({ key: "", sources: [], pending: sampleIds.length, error: null, failed: {} });
  // Bumped by retry: runs the preparation again, which takes the prepared files from the cache.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const trees = figureHierarchies(state);
  // Selection-only gating changes do not invalidate memberships. Geometry, tree, assay and file
  // revisions do. JSON also makes an active↔parked hierarchy switch identity-neutral.
  const key = JSON.stringify([
    dataRevision,
    sampleIds.map((id) => {
      const sample = samples.find((s) => s.id === id),
        tree = sample && trees[sample.hierarchyId];
      return [
        id,
        sample?.name,
        sample?.hierarchyId,
        sample?.sample.dataRevision,
        tree?.gates,
        tree?.populations,
        tree?.root_population_id,
        tree?.source_hierarchy_id,
        tree?.source_gate_ids,
        tree?.source_population_ids,
      ];
    }),
  ]);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const sources: FigureSource[] = [];
    const failed: Record<string, string> = {};
    let index = 0;
    setResult({ key, sources: [], pending: sampleIds.length, error: null, failed: {} });
    function next() {
      if (cancelled) return;
      const id = sampleIds[index++];
      try {
        const sample = samples.find((s) => s.id === id);
        const tree = sample && trees[sample.hierarchyId];
        if (sample && tree) {
          const signature = JSON.stringify([
            sample.sample.dataRevision,
            tree.gates,
            tree.populations,
            tree.root_population_id,
          ]);
          const hit = cache.current.get(id);
          const source =
            hit?.signature === signature && hit.source.sample === sample.sample
              ? { ...hit.source, ...sample, tree }
              : prepareFigureSource(sample, tree, state);
          cache.current.set(id, { signature, source });
          sources.push(source);
        }
      } catch (error) {
        // This file only: its panels say why they are empty, and the other files go on.
        cache.current.delete(id);
        failed[id] = error instanceof Error ? error.message : String(error);
      }
      setResult({
        key,
        sources: [...sources],
        pending: Math.max(0, sampleIds.length - index),
        error: Object.values(failed)[0] ?? null,
        failed: { ...failed },
      });
      if (index < sampleIds.length) timer = setTimeout(next, 0);
      else {
        // Files gone from the workspace leave the cache; files the other tab prepared stay.
        const known = new Set(samples.map((s) => s.id));
        for (const id of cache.current.keys()) if (!known.has(id)) cache.current.delete(id);
      }
    }
    if (sampleIds.length) timer = setTimeout(next, 0);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // key deliberately excludes the active gating population and presentation controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, attempt]);
  return {
    ...result,
    pending: result.key === key ? result.pending : sampleIds.length,
    current: result.key === key,
    retry,
  };
}
