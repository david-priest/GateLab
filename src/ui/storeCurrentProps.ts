// React 18 stores an element's props on its DOM node only at a commit that updates the node. For an
// element with no listeners and unchanging attributes, that is the render that mounted it, and the
// children stored there keep that render's handlers, and whatever they reach, alive: each row of the
// gate list and the population tree kept the gating of the render that added it. A listener prop
// that is new in every render makes React store the current props at every commit. The listener is
// for "encrypted", which only media elements receive, so it never runs here and writes nothing to
// the DOM.

/** Spread on an element with no listeners whose children carry handlers: `<span {...storeCurrentProps()}>`. */
export function storeCurrentProps(): { onEncrypted: () => void } {
  return { onEncrypted: () => {} };
}
