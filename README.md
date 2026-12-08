<h1 align="center">
  <img src="docs/assets/gatelab-logo.png" alt="GateLab" width="280">
</h1>

<p align="center"><b>Gate flow and mass cytometry data in your browser.</b></p>

<p align="center">Open FCS files or a FlowJo workspace, draw gates on a population tree that every file follows, and export counts, figures and gated events. Cell images from the BD FACSDiscover S8 are decoded in the browser too: hover a dot to see its cell, build an image wall, and gate on what the images measure. The files stay on your computer.</p>

<p align="center">
  <a href="https://doi.org/10.5281/zenodo.22787965"><img src="https://zenodo.org/badge/DOI/10.5281/zenodo.22787965.svg" alt="DOI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-08264c" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/runs_in-your_browser-08264c" alt="Runs in your browser">
  <img src="https://img.shields.io/badge/exchanges-FlowJo_.wsp_%C2%B7_Gating--ML_2.0-08264c" alt="Exchanges FlowJo .wsp and Gating-ML 2.0">
  <img src="https://img.shields.io/badge/imaging-BD_FACSDiscover_S8_cell_images-08264c" alt="Reads BD FACSDiscover S8 cell images">
  <img src="https://img.shields.io/badge/interface-English_%C2%B7_%E6%97%A5%E6%9C%AC%E8%AA%9E-08264c" alt="Interface in English and Japanese">
</p>

<p align="center">
  <a href="https://gate-lab.github.io/"><img src="https://img.shields.io/badge/Launch_GateLab-in_your_browser_%E2%86%92-0866ff?style=for-the-badge&labelColor=0866ff" alt="Launch GateLab in your browser"></a>
</p>

<p align="center">
  <a href="https://gate-lab.github.io/"><b>GateLab in your browser</b></a> · <a href="#using-gatelab">Using GateLab</a> · <a href="https://github.com/david-priest/GateLabR">GateLabR for R</a>
</p>

GateLab is a manual gating application for flow cytometry, mass cytometry (CyTOF) and the imaging flow cytometry of the BD FACSDiscover S8, and it runs in a web browser. It does five things.

Files and gating strategies open from the formats they are already in. FCS files are read in the browser, with the compensation matrix they carry. A FlowJo workspace (`.wsp`), a Gating-ML 2.0 file or a BD FACSDiva or FACSChorus experiment imports with its gates and populations. After a FlowJo import, a report sets the event count FlowJo recorded for each population beside GateLab's own.

Gates are drawn on a population tree that every file in the workspace follows; a workspace can hold several trees, and one is current. Rectangle, polygon, ellipse and quadrant gates go on any pair of channels, and populations are built from them. A file, or a named group of files, can keep its own coordinates for a gate while the structure of the tree stays the same for all. Compensation is applied in the app, by matrix inverse for fluorescence and by non-negative least squares for mass cytometry.

Figures are drawn from the live gates. The Strategy tab traces the gating path to a population, Illustration arranges plots across files, populations and channels, Plotting charts population composition by file or by metadata, and Layout places any of these, and walls of cell images, on a page. Figures export as SVG, PDF or PNG, and statistics as CSV.

Cell images from the BD FACSDiscover S8 are read in the browser. GateLab decodes the waveform file (`.cvw`) that BD FACSChorus exports beside each FCS file, or reads the folder of TIFFs written by BD's CellView Image Extractor, and shows the cell under the cursor on any plot. The Images tab sets out the cells of any population on an image wall, sorted by any channel, and cells picked on the wall become a population. Each image is masked and its objects counted; the count, a single-cell class and the mask's area, shape and intensity become channels of the file that can be plotted, gated and exported. In October 2026 we found no other published reader of the `.cvw` file.

The gating exports in the formats other programs read: a FlowJo workspace, which FlowJo and BD FACSChorus open, or Gating-ML 2.0, which Cytobank reads. Gated populations export as FCS files. A workspace saves as a `.gatelab` file, by reference to its FCS files or as a portable copy that carries them.

It exists so that a gating strategy does not depend on one program or one computer. The hosted app opens from a link, with nothing to install and no account, and FCS files and workspaces are processed in the browser tab and are not uploaded. A strategy drawn in FlowJo or Cytobank can be continued here, and one drawn here can be opened in either.

To try it, open the [hosted app](https://gate-lab.github.io/) and choose **Tutorial ▸ Start the tutorial**, which loads a demo workspace and walks through every tab. GateLab can also be [run locally](#local-installation).


## GateLab in action

![Animated GateLab tour on a public human PBMC spectral-flow dataset: a rectangle, polygon and quadrant gate drawn on the Gating tab, the population tree, then the Strategy, Illustration, Plotting, Statistics and Scales tabs.](docs/assets/gatelab-tour.gif)

## GateLab or GateLabR?

[GateLabR](https://github.com/david-priest/GateLabR) is this same application served from an R session on a `SingleCellExperiment`: the interface and the gating engine are GateLab's, built into the R package, and R supplies the events and stores the result. Choose by where the data already are:

| | GateLab | GateLabR |
|---|---|---|
| Runs in | A local web browser | R / Shiny |
| Best starting point | FCS files | A `SingleCellExperiment` |
| Workspace | Self-contained `.gatelab` bundle | Gating metadata stored inside the SCE |
| Downstream hand-off | FCS, Gating-ML, FlowJo workspaces, statistics and figures | Populations in `colData`, plus FCS, Gating-ML, statistics and figures |
| BD FACSDiscover S8 cell images | Read from the `.cvw` waveform file or from BD's extracted TIFFs | Not yet |
| Install | Open the hosted app, or use Node.js + `npm` locally | R + Bioconductor dependencies |

GateLab's engine is written in TypeScript: FCS parsing, logicle and arcsinh transforms, compensation, gate membership, population evaluation, statistics, Gating-ML 2.0 and FlowJo workspace import and export, and FCS export. These operations are covered by unit tests and by cross-language fixtures derived from GateLabR's earlier R implementation. The interactive plots use D3 modules shared with GateLabR.

## Using GateLab

GateLab runs entirely in a modern web browser, either from the hosted app or from a local
installation. Chrome or Microsoft Edge are recommended for the best file open and save
experience.

### Tutorial and demo workspace

The **Tutorial** menu in the header opens a demo workspace and walks through every tab with
it: a published gating strategy with its two FCS records and compensation, the strategy used
to sort B cells for an in vitro assay in Priest et al., *Nat Commun* 15:6811 (2024),
Supplementary Figure 10A. The tutorial watches what you do rather than asking you to press
Next: each step moves on when its action is done, a button takes you to where a step happens,
and you can pause and resume where you left off. "About the demo workspace" in the same menu
cites the data. The demo file ships beside the app as `demo/gatelab-demo.gatelab`. With the
interface in Japanese (the Language menu at the top right), the tutorial is in Japanese too.

### Agents: letting an AI assistant draw gates

An agent (Claude Code, or anything that speaks MCP) can read the gating in an open GateLab
tab and propose gates, which appear in your tab at once as ordinary gates with a badge
saying who made them and why; you move, rename or undo them like any other, and saving stays
yours. The agent reaches the tab through a small relay that runs on your computer as an
[MCP](https://modelcontextprotocol.io) server. Setting it up, once:

1. Get GateLab's source on the computer the agent runs on and install its dependencies
   (Node.js 22 or later). The server is in `tools/agent-mcp`; the hosted app cannot start it
   for you.

   ```sh
   git clone https://github.com/david-priest/GateLab && cd GateLab && npm install
   ```

2. Register the server with the agent. For Claude Code:

   ```sh
   claude mcp add --scope user gatelab -- node "$PWD/tools/agent-mcp/server.mjs"
   ```

   (a session run inside this folder picks it up from the `.mcp.json` at the root instead).

3. Start the agent's session. The server starts with it and prints its address,
   `ws://127.0.0.1:48123/?token=…`; the same address is written to
   `~/.gatelab/agent-relay.json`, and the agent can tell you it (`gatelab_status`).

4. In GateLab open **Agent ▸ Connect to an agent…** and paste the address; the dialog repeats
   these steps. GateLabR connects its tab itself with `launchGatingApp(sce, agent = TRUE)`.

What the agent reads (counts, histograms, medians, pictures of the plot) goes to the agent's
model provider; the FCS files stay on your computer. The relay accepts connections from this
computer only, and only with its token.
[tools/agent-mcp/README.md](tools/agent-mcp/README.md) covers the options and
[tools/agent-mcp/AGENT_SPEC.md](tools/agent-mcp/AGENT_SPEC.md) is the specification the
agent itself reads: the data it sees, the commands it can send, and the rules it gates by.

## Features

- Multi-sample workspace in which every file is gated with the same population tree, the
  current tree, with overlay / comparison across samples. A workspace can hold several trees
  and one is current. A file, or a named group of files, can tailor a gate's coordinates and
  keep them until reverted or applied back to the tree; the structure stays the same for
  every file. See "Trees in a workspace" below.
- Interactive gating: rectangle / polygon / ellipse / quadrant gates, drag-to-edit, positive
  AND population hierarchies, and a population tree with counts / %parent / %total. A quadrant
  can be curly, as in FlowJo: beyond the crosshair its arms bend toward the upper right, and a
  handle at the end of each arm sets the bend. FlowJo's own curly quads import as curly
  quadrants with the bend fitted against FlowJo's counts (FlowJo writes the bend nowhere).
- Tabs: Gating, Images (present when cell images are attached), Strategy (single + multi-population back-gating), Illustration, Layout, Plotting (proportions and composition by file or metadata), Division profiler, Statistics, Metadata, Panel, Compensation, Scales.
- Illustration figures: a figure workspace with nested rows, columns and pages of files,
  populations and channels, grouping by sample metadata, overlays or pooling, biplots with
  gates and draggable labels, histograms, ridgelines and population-by-channel heatmaps, axes
  that follow the Gating tab, and PNG, PDF and SVG export.
- Layout: a page editor for figures. Plots from the Gating tab (right-click the plot, or Add to Layout), strategies, Illustration panels, Plotting charts, image walls from the Images tab and text are placed on a sheet of a chosen paper size, drawn once per file, population or metadata value as pages or tiles, and exported as PDF, SVG or PNG at the page's size or cropped to the content.
- Compensation: an embedded or imported spillover matrix for conventional flow (matrix
  inverse), NNLS spillover correction for mass cytometry, or a matrix started empty and set
  by hand, with a per-coefficient preview and a Remove that returns to the original values.
- Colour the gating plot by a third marker, by population, by sample or by a metadata column.
- **Cell images from the BD FACSDiscover S8.** GateLab reconstructs each event's images (LightLoss, FSC, SSC and the fluorescence imaging channels) from the waveform file (`.cvw`) FACSChorus exports beside the FCS file, in a worker in the browser, or reads the folder of TIFFs BD's CellView Image Extractor writes. Either is found beside the FCS file when a folder is opened, or attached from the Import menu, and is linked from the workspace rather than copied into it. A file without images loads nothing extra.
  - Cell inspector: the cell under the cursor on any plot, each channel on its own, the exposure, the mask outline and the event's image features from the FCS file; a click pins the cell.
  - Images tab: an image wall of any population, or of the events its gate leaves out, sorted by any channel. A histogram of a chosen channel marks the cells in view, and a range dragged on it limits the wall. Cells are picked as in Apple Photos (click, Cmd-click, Shift-click, a dragged rectangle) and become a population with its complement; Find similar orders the wall by likeness to the picked cells. A wall goes to the Layout tab as a labelled block.
  - Thumbnails of cells laid over the gating plot at their events' positions, chosen by a seed so the same seed shows the same cells.
  - Image-derived channels: each SSC image is masked at the threshold FACSChorus recorded and its objects are counted. The count, a single-cell class (one object, near the typical single cell on FACSChorus's size, eccentricity, long-axis moment, diffusivity and Delta CoM features) and the mask's area, perimeter, circularity, axes, diameter and intensity become channels of the file, saved with the workspace. On 400 events the mask area followed FACSChorus's own Size feature with a rank correlation of 0.9.
  - Colour the plot by image presence, object count or single-cell class, and size its points by any channel. Suggested biplots on FACSChorus's image features (BD's doublet plot, size against shape, co-localisation), and a ranking of channel pairs by how well their biplot separates two classes.
  - Gates on FACSChorus's own image features export to FACSChorus like any other; gates on the channels GateLab computes do not, and the sorter cannot sort on them.
- Import / export **Gating-ML 2.0** (GateLabR / Cytobank dialects); export populations as
  **FCS**; SVG / PDF figure export.
- Import gates from a **BD FACSChorus experiment file** (`.cef`, the FACSDiscover S8's): the
  gates as they are now, or the snapshot every sort record keeps of the gates it was sorted
  under, with the colours Chorus drew them in. Gates on linear axes import exactly. Gates on
  Chorus's biexponential axes are evaluated as Chorus evaluates them, in the display the S8's
  FCS file records for each parameter (`$PnR`, `PnM` and `PnMS`: the logicle's T, M and R):
  on the two recordings checked against Chorus's own statistics export, 58 of 62 population
  counts were exact and the rest within 0.12%. An S8 file also opens on that display, so its
  axes are the ones the sorter showed. A file from an older Chorus that records none still
  imports its gates straight in raw space, and says so. **Compare with FACSChorus
  statistics…** reads the `_Statistics.csv` Chorus exports and sets its population counts per
  recording beside GateLab's on the file of the same name, with the reason for every
  difference.
- **Export a FACSChorus experiment** (`.cef`): the viewed file's tree written back into the
  experiment file it came from, its live gates replaced and everything else — panels,
  reagents, carriers, worksheets, sort template and sort records — kept as Chorus wrote it, as
  a new `.cef` for Chorus to import. A gate imported from Chorus goes back to the vertices
  Chorus wrote; an unchanged tree gives back the file byte for byte. A population Chorus has no
  form for (several gates, an excluded gate) is left out and named.
- Every FCS the S8 exports carries the gates it was recorded under (a `BDCHORUSDATARECORD`
  keyword). **Import gates recorded in the loaded files…** reads them from the files
  themselves: one tree tailored per file where the recordings differ, no experiment file
  needed. With a `.cef` as well, the dialog lays the experiment's sorts and the loaded
  recordings out on one clock, saying which sort was running and which tree each carried.
- Import a **FlowJo workspace** (`.wsp`) and export one: one sample per loaded file, each with
  the tree it is gated under, in the layout FlowJo 10.10 writes. FlowJo opens it, and BD
  FACSChorus reads sort gates from it with Import from FlowJo, which is how a strategy drawn
  here reaches a FACSDiscover S8. Vertices are written raw; a polygon whose edges are straight
  in GateLab's space but not on the axis FlowJo will display is traced there to within 0.2% of
  its extent, and the export dialog says what was traced, recast or added.
- Self-contained `.gatelab` workspace bundle (workspace + original FCS + Gating-ML), with
  open → edit → save-in-place and debounced autosave.
- Debarcoding of a multiplexed CyTOF tube from a sample table: one row per sample, one 0/1
  column per barcode channel, and GateLab creates the four gates per barcode plane from a
  template and one named population per sample (see below).

GateLab populations combine their gates with AND, and any individual gate reference may
be negated (NOT). Gating-ML files using NOT import directly, including a complemented
population over an AND gate, which De Morgan turns into an OR of negated references.
Files containing OR populations, or gates whose channels cannot be matched to the loaded
data, are still rejected before import with the affected populations, gates, and channels
named. This prevents partial imports from silently changing membership. OR is held back
because a population carries one logic for all of its references, so a mixed expression
such as `A AND (B OR C)` has no faithful representation; supporting it needs a model
change rather than a policy change.

### Importing and saving a hierarchy as CSV

**Import hierarchy CSV…** (Gating section) reads a plain-text description of gates and
populations. Each population is one line, `# population: T cells < Cells = CD3+, not CD19+`:
its name, its parent after `<` (omit it to nest under the previous line, or the population
you attach to for the first), and its gates, `not` marking a NOT-reference. Each gate is one
line, `# gate: CD3+ | rectangle | CD3 x SSC-A | asinh, linear | x 2..8 | y 0..200000`: name,
rectangle or polygon, the two channels joined by `x`, the scale (`raw`, `asinh`, `linear`, or
one per axis), then the shape as `x lo..hi` and `y lo..hi` ranges or `(x,y)` points for a
polygon. A file of such lines alone imports under the population you choose. **Save hierarchy CSV…** writes any workspace the same way (quadrant
and ellipse gates cannot be written and are listed at the top of the file), so the file is a
readable, editable form of the strategy that round-trips.

### Debarcoding from a sample table

A multiplexed CyTOF tube is debarcoded in GateLab by manual gating on the barcode planes: four
gates per plane (one per state of the isotope pair) and one population per sample that
intersects one gate from each plane. **Import barcode scheme…** (Gating section) builds that
strategy from the wet-lab record instead of a blank canvas. The table is a CSV or TSV with one
row per sample and one column per barcode channel holding `1` or `0` (`+`/`-` also work); the
column header names the isotope (`89Y`, `194Pt`, or `89` alone). Optional columns: `name` for
the population, `file_name` for the exported FCS, and anything else becomes population
metadata. The existing string form (`89+196-113+115-194-195-` in a `barcode` column) is also
accepted. The import dialog offers a template CSV to download.

Which channels are drawn together is separate from the table: channels are paired in column
order, an odd channel is drawn against the DNA channel as a display-only axis, and the dialog
lets you re-pair before anything is created. The layout can also be declared in the file with
`# plane: 195Pt x 194Pt` lines, `(display)` marking a non-barcode axis. A blank state, a
duplicate combination, or a channel that cannot be matched stops the import with the row named.

The file can also define the QC hierarchy above the samples, in two kinds of optional header
line. `# population: Cells = AmplitudeGate, CenterGate, SingletsGate, DNA+Bead-Gate` lists a
population's gates; populations nest in the order written and the samples go under the last.
`# gate: CenterGate | rectangle | Time x Center | raw | x full | y 321.283..615.828` defines a
gate: name, rectangle or polygon, the two channels joined by `x`, the scale (`raw`, `asinh`,
`linear`, or one per axis such as `linear, asinh`), then the shape as `x lo..hi` and
`y lo..hi` ranges (`x full` spans the file's whole range, for Time) or `(x,y)` points for a
polygon. A gate named in a population line without a `# gate:` line of its own takes its shape
from the template by name, so a hand-written file can stay short; **Save barcode scheme…**
writes every gate, including the barcode polygons, so a saved file reproduces the whole
hierarchy on its own.

The shapes come from a template: the built-in one, the current workspace, or a template file.
**Save barcode scheme…** writes a workspace's existing debarcoding strategy back out as the two
files: the scheme table (CSV, one row per sample population with its 0/1 states, name, file
name and metadata) and the gate template (JSON). A template holds
two things. The QC chain above the samples (by default `Cells`, the intersection of the Gaussian
parameter gates against Time, a singlets gate on event length against DNA and a DNA-positive
bead-negative gate, then `Live`) is created between the chosen parent and the sample populations
when the dialog's checkbox is on; each gate keeps the form it was drawn in, rectangles for the
Gaussian and singlets gates and polygons for the rest, the Time axis is stretched to the loaded
file, and a gate whose channel the file lacks is left out and named. The barcode gates are all
polygons of seven or eight vertices (four per barcode plane, two per display-only plane) so
they can be bent, not only resized. The gates are ordinary gates afterwards: tweak them and
every population follows. A second scheme for the same run goes into a second workspace: save the
first as its scheme table and template, and import the second against that template, so
both start from identical barcode gates.

### Trees in a workspace

A workspace can hold several population trees. One is the current tree, and every file is
gated with it at the same time, so the structure is the same for every file. The tree's name
in the Populations header opens the tree manager, which lists the trees, each with its number
of populations and of files that tailor it, and makes one current, adds an empty one, or
duplicates, renames, deletes, exports or imports one. Making another tree current can be
undone, and a tree keeps its gates and each file's tailoring of them while it is not current.

A file can tailor a gate's coordinates: choose "{file} only" as the edit
target above the gate list, move the gate, and that file keeps its own coordinates for that
gate until it is reverted. The file's row shows how many gates it tailors, and on the tree a
gate reads "tailored in N files". A named group of files (the Groups menu in the file list)
holds coordinates of its own between the tree and its files, which is FlowJo's group level.
Apply to tree and Use for the tree push a file's or a group's coordinates into the tree;
Revert gate, Revert this file, Revert selected and Revert all take them back. A strategy whose
structure differs goes in as another tree. A FlowJo workspace with a tree per sample imports
as one tree tailored per file, and files whose structure differs are reported by name. A
workspace saved with several trees opens with its trees listed in the tree manager.

## How GateLab compares with other tools

GateLab is designed for researchers who want to leave proprietary cytometry software
without giving up a familiar manual-gating workflow. It runs locally in the browser,
uses portable self-contained workspaces and exchanges gates through Gating-ML—without
requiring R or a commercial desktop/cloud platform.

| | GateLab | FlowJo | Cytobank | CytoExploreR / flowGate |
|---|---|---|---|---|
| Interface | Local browser app | Desktop GUI | Cloud GUI | R with interactive gating helpers |
| Cost / license | Free, MIT, open source | Commercial | Commercial | Free, open source |
| Workspace and data | Self-contained `.gatelab` bundle with FCS files and gates | `.wsp` workspace linked to local FCS; ACS can bundle both | Cloud experiment | `GatingSet` / R objects |
| Gate exchange | Gating-ML 2.0 import and export; FlowJo `.wsp` import and export; FACSChorus experiment import and export; FACSDiva experiment import | `.wsp` / `.wspt` workspace formats | Gating-ML 2.0 import and export | `flowWorkspace` / `CytoML` ecosystem |
| Access for AI agents | An MCP server: an agent reads the gating and proposes gates in the open tab ([Agents](#agents-letting-an-ai-assistant-draw-gates)) | No MCP server documented | No MCP server documented | Scripted in R |
| Imaging flow cytometry | BD FACSDiscover S8 cell images from the `.cvw` file or extracted TIFFs: image wall, cell inspector, image-derived channels for gating | BD CellView images from extracted TIFFs (CellView Lens plugin for FlowJo 10.10; Image Wall in FlowJo 11) | None documented | None documented |
| R required | No | No | No | Yes |
| Processing location | Local browser | Local desktop | Cloud | Local R session |
| Best suited to | Open-source FCS gating with portable local workspaces | Established desktop cytometry workflows | Shared cloud-based experiments | Scriptable R / `flowWorkspace` pipelines |

See the official documentation for [FlowJo workspace and export
formats](https://docs.flowjo.com/flowjo/getting-acquainted/fj-export/),
[Cytobank Gating-ML exchange](https://support.cytobank.org/hc/en-us/articles/204765618-Exporting-and-Importing-Gates-within-Cytobank-and-with-Gating-ML),
and the Bioconductor [`flowGate` package](https://bioconductor.org/packages/flowGate/).
In October 2026 we found no MCP server documented for FlowJo or Cytobank, and no support for cell images documented for Cytobank, CytoExploreR or flowGate. FlowJo's image support is described in its documentation for the [Image Wall](https://flowjo.com/docs/flowjo11/graphs-and-gating/image-wall) and [BD CellView Lens](https://flowjo.com/docs/flowjo10/advanced-features/cellview-lens).

FlowJo is a trademark of Becton, Dickinson and Company. GateLab is an independent
project and is not affiliated with or endorsed by BD or FlowJo.

## Local installation

### What you need

- A current [Node.js LTS](https://nodejs.org/) installation (which includes `npm`).
- A Chromium-based browser such as Google Chrome or Microsoft Edge. GateLab uses the browser's File System Access API for opening and saving workspaces.

### Run GateLab locally

```sh
# Clone the repository and its GateLabR plotting-module submodule, then enter it.
git clone --recurse-submodules https://github.com/david-priest/GateLab.git
cd GateLab

# Install the JavaScript dependencies (needed only after cloning or when they change).
npm install

# Start GateLab.
npm run dev
```

If you already cloned GateLab without submodules, initialise them once before running
`npm install`:

```sh
git submodule update --init --recursive
```

Open the local URL printed in the terminal (normally <http://localhost:5173>) in Chrome or Edge. Leave that terminal running while using the app; press `Ctrl+C` there when you are finished.

### First workspace

1. Create a new workspace or open an existing `.gatelab` workspace.
2. Add one or more `.fcs` files.
3. Select a population and use the Gating tab to choose markers, inspect the plot, and draw rectangle, polygon, or quadrant gates.
4. Review population counts and percentages in the tree and Statistics tab. Use the other tabs to inspect strategy, panel, scales, proportions, and metadata.
5. Save the workspace as a `.gatelab` bundle to retain its FCS inputs and gating strategy. You can also export Gating-ML, statistics, figures, or gated populations as FCS as needed.

### Selecting files and pooling

The left file list uses row highlighting: click to select one file, Shift-click for a range, and Cmd-click (Mac) or Ctrl-click to add or remove files. Arrow keys move keyboard focus, Space toggles a row, and Enter views a file on its own. The Viewing marker identifies the file that supplies the plot's axes; bulk actions use the selected rows.

Selecting several files does not pool them. **Pool selected files** above the Gating plot draws the selected files' events together, and the pool then follows the selection: selecting or deselecting rows, or the metadata chips above the list, changes what is pooled. A gate drawn or moved on the pooled plot changes the tree for every file. Enter on a file, or **Return to single file**, leaves the pool.

Files are pooled only when their panels and assay layer match the viewed file's; a file that differs, or that follows another tree, is named above the plot and left out. Pooling draws the tree's gates, not each file's tailored ones. Illustration and Plotting keep their own file selections.

## Development commands

```sh
npm run dev      # Vite development server (normally :5173)
npm test         # Vitest engine unit tests
npm run build    # Type-check and create a production build
```

## Issues and feature requests

Found a bug or have an idea that would make GateLab more useful? Please
[open an issue](https://github.com/david-priest/GateLab/issues) with the details. Bug
reports and feature requests are welcome.

## License

MIT — see [LICENSE](LICENSE). GateLab bundles GateLabR's MIT-licensed D3 modules (license
retained at `vendor/GateLabR/LICENSE`) and d3.v7 (ISC, © Mike Bostock). Bundled third-party
components and their licenses (including DOMPurify, MPL-2.0/Apache-2.0, via jsPDF) are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
