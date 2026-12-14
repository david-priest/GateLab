// useSourceGeneration.ts — which attachment a file's cell images are, as React state. A view that
// keeps the file's scale or pictures lists it among its effects' dependencies, so replacing the
// images (Import > Replace cell images) makes it ask again for the new recording.

import { useCallback, useSyncExternalStore } from "react";
import type { ImageService } from "./imageService";

export function useSourceGeneration(service: ImageService | null, fileKey: string | null): number {
  const subscribe = useCallback((onChange: () => void) => (service ? service.subscribeSources(onChange) : () => undefined), [service]);
  const read = useCallback(() => (service && fileKey !== null ? service.sourceGeneration(fileKey) : 0), [service, fileKey]);
  return useSyncExternalStore(subscribe, read, read);
}
