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

GateLab is a manual gating application for flow cytometry, mass cytometry (CyTOF) and the imaging flow cytometry of the BD FACSDiscover S8. It runs in a web browser, from a link, with nothing to install and no account. FCS files and workspaces are read and processed in the browser tab and are not uploaded.

GateLab reads gating strategies in the formats other programs write and writes them back in the same formats, so a strategy can move between GateLab, FlowJo, Cytobank and BD FACSChorus.

- **Files.** FCS files are read with the compensation matrix they carry. A FlowJo workspace (`.wsp` or FlowJo 11 `.flowjo`), a Gating-ML 2.0 file, or a BD FACSDiva or FACSChorus experiment imports with its gates and populations. After a FlowJo import, a report sets the event count FlowJo recorded for each population beside GateLab's.
- **Gating.** Rectangle, polygon, ellipse, range and quadrant gates are drawn on any pair of channels and combined into a population tree that every file in the workspace is gated with. A file, or a named group of files, can hold its own coordinates for a gate while the structure of the tree stays the same for all. A workspace can hold several trees, one of them current.
- **Compensation.** Compensation is applied in the app, by matrix inverse for fluorescence and by non-negative least squares for mass cytometry, from the matrix in the file, an imported one, or one calculated from single-stained controls.
- **Figures and statistics.** Figures are drawn from the live gates: the gating path to a population (Strategy), plots arranged across files, populations and channels (Illustration), charts of population composition and channel statistics with rank tests (Plotting), and pages that combine them (Layout). Figures export as SVG, PDF or PNG, and statistics as CSV.
- **Cell images.** The images of the BD FACSDiscover S8 are decoded from the waveform file (`.cvw`) BD FACSChorus exports beside each FCS file, or read from the TIFFs written by BD's CellView Image Extractor. The cell under the cursor is shown on any plot, a population's cells are set out on an image wall, and measurements of each image become channels that can be gated. In October 2026 we found no other published reader of the `.cvw` file.
- **Export.** The gating exports as a FlowJo workspace, which FlowJo and BD FACSChorus open, as Gating-ML 2.0, which Cytobank reads, and as a FACSChorus experiment. Gated populations export as FCS files.

To try it, open the [hosted app](https://gate-lab.github.io/) and choose **Help ▸ Take the tour**, which opens a demo workspace and walks through the tabs. GateLab can also be [run locally](#local-installation).

![Animated GateLab tour on a public human PBMC spectral-flow dataset: a rectangle, polygon and quadrant gate drawn on the Gating tab, the population tree, then the Strategy, Illustration, Plotting, Statistics and Scales tabs.](docs/assets/gatelab-tour.gif)

## GateLab or GateLabR?

[GateLabR](https://github.com/david-priest/GateLabR) serves this same application from an R session on a `SingleCellExperiment` or a flowWorkspace `GatingSet`: the interface and the gating engine are GateLab's, built into the R package, and R supplies the events and stores the result in the object. Choose by where the data are:

| | GateLab | GateLabR |
|---|---|---|
| Runs in | A web browser | A browser tab served from R |
| Starting point | FCS files | A `SingleCellExperiment` or a `GatingSet` |
| Workspace | A `.gatelab` file | Stored in the object |
| Populations for the next step | FCS files, Gating-ML, FlowJo workspaces, statistics and figures | `colData` columns or `GatingSet` nodes, plus the same exports |
| BD FACSDiscover S8 cell images | Read from the `.cvw` file or from extracted TIFFs | Not yet |
| Install | None for the hosted app; Node.js to run it locally | R and Bioconductor packages |

## Using GateLab

GateLab runs in a current web browser. Chrome or Microsoft Edge are recommended, because opening and saving workspaces in place uses the File System Access API, which other browsers lack.

### Tour and demo workspace

**Help ▸ Take the tour** opens a demo workspace and walks through the tabs with it. Each step moves on when its action is done, a button goes to where a step happens, and a paused tour resumes where it was left. The demo is the gating strategy used to sort B cells for an in vitro assay in Priest et al., *Nat Commun* 15:6811 (2024), Supplementary Figure 10A, with its two FCS records and compensation. **Help ▸ About the demo workspace** cites the data. **Workspace ▸ Open the demo workspace** opens it without the tour. With the interface in Japanese (the Language menu at the top right), the tour is in Japanese too.

### First workspace

1. Add FCS files with **+ Add files…** in the file list, or drop them on it, or open a saved workspace with **Workspace ▸ Open Workspace…**.
2. Choose two channels on the Gating tab and draw a gate with the toolbar. A gate creates a population, shown in the population tree with its count, percentage of parent and percentage of total.
3. Select a population to draw its events, and gate further within it.
4. Use the other tabs for figures, statistics, metadata, panel names, scales and compensation.
5. Save with **Workspace ▸ Save Workspace…**, and export gates, statistics, figures or gated populations from the **Export** menu.

### Workspaces

A workspace is saved as a `.gatelab` file. **Save Workspace…** and **Save As…** write the gating with references to the FCS files, which stay where they are. Such a workspace is saved again automatically 15 seconds after a change. **Save Portable Copy…** writes a separate, self-contained copy that holds the FCS files and any computed compensated values, for moving the work to another computer, and the open workspace stays as it is. A portable copy that is opened saves back into itself.

**Workspace ▸ Gating states…** saves the gating under a name and returns to it later, in one undo step. The states are kept in the workspace. **Workspace ▸ Revert workspace…** returns to the workspace as it was opened or to a checkpoint the browser kept. A workspace also records the view it was left in (the tab, the files, the populations and the plots) and opens on it.

### Trees and tailoring

A workspace can hold several population trees. One is the current tree, and every file is gated with it, so the structure is the same for every file. The tree's name in the Populations header opens the tree manager, which lists the trees with their number of populations and of files that tailor them, and makes one current, adds an empty one, or duplicates, renames, deletes, exports or imports one. Making another tree current can be undone, and a tree keeps its gates and each file's tailoring while it is not current. A strategy whose structure differs goes in as another tree.

A file can hold its own coordinates for a gate. The Tailoring switch in the gate list, or **Tailor for this file** in the gate's ⋯ menu, gives the viewed file its own copy of the gate, which it keeps until it is reverted. The file's row shows how many gates it tailors, and the population tree shows on a gate in how many files it is tailored. A named group of files, made from the file list's ⋯ menu, holds coordinates of its own between the tree and its files. **Use for …** pushes a file's or a group's coordinates into the tree, and **Revert to …**, **Revert this file**, **Revert … selected files…** and **Revert all files…** take them back. **File list ⋯ ▸ Tailored gates…** lists every tailored gate with how far it was moved and a reason for it. A FlowJo workspace with a tree per sample imports as one tree tailored per file, and files whose structure differs are reported by name.

### Selecting files and pooling

Click a file to view it, Shift-click to select a range, and Cmd-click (Mac) or Ctrl-click to add or remove a file. The arrow keys view the next or previous file, Shift with an arrow extends the selection, Cmd or Ctrl with an arrow moves the focus only, Space toggles a row, and Cmd-A or Ctrl-A selects all. The file marked Viewing supplies the plot's axes, and actions on files apply to the selected rows.

Selecting several files does not pool them. The **Single | Pooled** switch in the file list, beside Select all, draws the selected files' events together, and the pool then follows the selection. A gate drawn or moved on the pooled plot changes the tree for every file. Files are pooled only when their panel and assay layer match the viewed file's. A file that differs is left out, and the strip above the plot says how many of the selected files are pooled. A pooled plot draws the tree's gates, with each file's tailored version as a dashed outline when tailoring is shown. Illustration and Plotting keep their own file selections.

### Agents: letting an AI assistant draw gates

An agent (Claude Code, or another client of the [Model Context Protocol](https://modelcontextprotocol.io)) can read the gating in an open GateLab tab and propose gates. The gates appear in the tab as ordinary gates, labelled with who made them and why, and can be moved, renamed or undone like any other. Nothing is saved until the user saves. The agent reaches the tab through a relay that runs on the same computer as an MCP server. Setting it up, once:

1. Clone GateLab's source on the computer the agent runs on and install its dependencies (Node.js 22 or later). The server is in `tools/agent-mcp`, and the hosted app cannot start it.

   ```sh
   git clone https://github.com/david-priest/GateLab && cd GateLab && npm install
   ```

2. Register the server with the agent. For Claude Code:

   ```sh
   claude mcp add --scope user gatelab -- node "$PWD/tools/agent-mcp/server.mjs"
   ```

   A session started inside this folder finds it in the `.mcp.json` at the root instead.

3. Start the agent's session. The server starts with it and prints its address, `ws://127.0.0.1:48123/?token=…`. The same address is written to `~/.gatelab/agent-relay.json`, and the agent can report it (`gatelab_status`).

4. In GateLab, open **Agent ▸ Connect to an agent…** and paste the address. The dialog repeats these steps. In GateLabR, `launchGatingApp(sce, agent = TRUE)` connects the tab itself.

**Agent ▸ Agent-assisted gating…** gives the agent a goal, such as a population to isolate, and shows its proposals as previews. The agent can save only a copy that the user confirms.

What the agent reads (counts, histograms, medians and images of the plot) is sent to the agent's model provider, and the FCS files stay on the computer. The relay accepts connections from the same computer only, and only with its token. [tools/agent-mcp/README.md](tools/agent-mcp/README.md) describes the options, and [tools/agent-mcp/AGENT_SPEC.md](tools/agent-mcp/AGENT_SPEC.md) is the specification the agent reads: the data it sees, the commands it can send and the rules it gates by.

## Features by tab

- **Gating.** Up to four plots side by side, drawn as pseudocolour, dots or contours. Gates: rectangle, polygon, ellipse, range on a histogram, and quadrants, which can be curly (beyond the crosshair the arms bend toward the upper right, with a handle at the end of each arm) or spider quadrants whose arms move separately. A gate can be fitted to the events it holds, extended to the plot's edges, or closed against its neighbours. The plot can be coloured by a third channel, by population or by sample, its points sized by a channel, and a control file drawn in grey beneath it.
- **Populations.** A population is the intersection (AND) of its gates within its parent, and any gate can be excluded from it (NOT). **Review** in the Populations header shows a population over an ancestor gate's plot in each selected file, on shared axes, with its counts. The Populations ⋯ menu edits populations in bulk through a CSV file and marks sibling populations that share events.
- **Images** (present when cell images are attached). An image wall of a population, or of the events its gate leaves out, sorted by any channel, with a histogram to limit the wall to a range. Cells are picked by click, Cmd-click, Shift-click or a dragged rectangle and become a population with its complement. **Find similar** orders the wall by likeness to the picked cells. **Measure cells** masks each image and counts its objects (details below).
- **Strategy.** The gating path to one or several populations, with an arrow from each gate to the plot of the population it makes. Several strategies, a tab each, with undo and redo.
- **Illustration.** A figure of nested rows, columns and pages of files, populations and channels, grouped by sample metadata, with overlays or pooling: biplots with gates and movable labels, histograms, ridgelines and population-by-channel heatmaps. A biplot can take several X and Y channels. QC sheets make a page per file of channels against Time, or of a primary detector against the others for a single-stained control.
- **Plotting.** Population proportions by file or by metadata as stacked bars, boxes, points, lines or donuts; a channel per cell as violins, boxes or ridgelines; a channel statistic per sample; and a heatmap of populations by channels. Groups are compared by rank-sum or Kruskal-Wallis tests, pairwise Wilcoxon tests with Holm or Benjamini-Hochberg adjustment, and paired signed-rank tests, including a change from a baseline group. Each chart has its data table.
- **Layout.** A page editor: plots from the Gating tab, strategies, Illustration panels, Plotting charts, image walls and text are placed on a sheet of a chosen paper size, drawn once per file, population or metadata value, with shapes, images, panel letters and guides, and exported as PDF, SVG or PNG.
- **Division.** A dye-dilution profiler for CFSE or CellTrace: division boundaries on a histogram per file, and each event's division as a category for Plotting and for colouring.
- **Statistics.** Count, percentage of parent and of total, median, mean, geometric mean, SD and CV per population and channel, on raw or transformed values, with a minimum event count below which values are greyed, exported as CSV.
- **Metadata.** Sample metadata, typed or imported from CSV or TSV and joined on the file name, and population metadata.
- **Panel.** Display names for channels, imported and exported as a panel template. **Review titration…** groups stained tubes by clone, conjugate, lot and detector, orders them by dose, and reports the stain index, replicates and a chosen working dose.
- **Scales.** The transform and axis range of each channel, with a lock that keeps them the same across files.
- **Compensation.** Several matrices with one active: the file's own, an imported one, one set by hand, or one calculated from single-stained controls (**Calculate from controls…**). Each coefficient can be previewed before it is applied, and **Remove** returns to the original values. For mass cytometry, NNLS correction with a check view that reads a matrix against the events.

## Cell images from the BD FACSDiscover S8

GateLab reconstructs each event's images (LightLoss, FSC, SSC and the fluorescence imaging channels) from the waveform file (`.cvw`) that FACSChorus exports beside the FCS file, in a worker thread in the browser, or reads the folder of TIFFs that BD's CellView Image Extractor writes. Either is found beside the FCS file when a folder is opened, or attached from the Import menu, and is linked from the workspace, not copied into it. A file without images loads nothing extra.

- The cell inspector shows the cell under the cursor on any plot, each imaging channel separately, the exposure, the mask outline and the event's image features from the FCS file. A click pins the cell.
- Thumbnails of cells can be laid over the gating plot at their events' positions, chosen by a seed so that the same seed shows the same cells.
- **Measure cells** on the Images tab masks each SSC image at the threshold FACSChorus recorded and counts its objects. The count, a single-cell class (one object, near the typical single cell on FACSChorus's size, eccentricity, long-axis moment, diffusivity and Delta CoM features) and the mask's area, perimeter, circularity, axes, diameter and intensity become channels of the file, saved with the workspace. On 400 events the mask area followed FACSChorus's own Size feature with a rank correlation of 0.9.
- The plot can be coloured by image presence, object count or single-cell class. Suggested biplots use FACSChorus's image features (BD's doublet plot, size against shape, co-localisation), and channel pairs are ranked by how well their biplot separates two classes.
- Gates on FACSChorus's own image features export to FACSChorus like any other gate. Gates on the channels GateLab computes do not, and the sorter cannot sort on them.

## Exchange with other programs

**FlowJo.** A FlowJo workspace (`.wsp`, or FlowJo 11 `.flowjo`), opened with **Import ▸ Import gating (GatingML / FlowJo / FACSChorus)…**, imports with one sample per loaded file, each with the tree it is gated under, and **Import ▸ Compare with the recorded counts…** sets FlowJo's counts beside GateLab's. FlowJo's curly quadrants import as curly quadrants, with the bend fitted against FlowJo's counts, since FlowJo writes the bend nowhere. GateLab exports a workspace in the layout FlowJo 10.10 writes, which FlowJo opens and from which BD FACSChorus reads sort gates with Import from FlowJo. Vertices are written raw. A polygon whose edges are straight in GateLab's space but not on the axis FlowJo will display is traced there to within 0.2% of its extent, and the export dialog says what was traced, recast or added.

**Gating-ML 2.0.** Gating-ML exports in a standard form and a Cytobank-compatible form, and imports from GateLab, GateLabR, Cytobank, FlowKit, flowUtils and FlowJo. A population that excludes a gate imports directly, including a complemented population over an AND gate. An OR population is left out with everything beneath it and named in a warning, and the rest of the file is imported. A file with gates whose channels cannot be matched to the loaded data is refused before import, with the populations, gates and channels named.

**BD FACSChorus.** A BD FACSChorus experiment file (`.cef`, the FACSDiscover S8's), opened with **Import ▸ Import gating (GatingML / FlowJo / FACSChorus)…**, gives the gates as they are now, or the snapshot of the gates that each sort record keeps, with the colours Chorus drew them in. Gates on linear axes import exactly. Gates on Chorus's biexponential axes are evaluated as Chorus evaluates them, in the display the S8's FCS file records for each parameter (`$PnR`, `PnM` and `PnMS`: the logicle's T, M and R). On the two recordings checked against Chorus's own statistics export, 58 of 62 population counts were exact and the rest within 0.12%. An S8 file also opens on that display, so its axes are the ones the sorter showed. A file from an older Chorus that records none imports its gates in raw space, and says so. **Compare with FACSChorus statistics…** reads the `_Statistics.csv` that Chorus exports and sets its population counts beside GateLab's, with the reason for every difference. Every FCS file the S8 exports carries the gates it was recorded under, and **Import gates recorded in the loaded files…** reads them from the files themselves, one tree tailored per file where the recordings differ. With a `.cef` as well, the dialog sets the experiment's sorts and the loaded recordings on one timeline. **Export ▸ Export FACSChorus experiment…** writes the viewed file's tree into a copy of the experiment file it came from: its live gates are replaced and everything else (panels, reagents, carriers, worksheets, sort template and sort records) is kept as Chorus wrote it. A population Chorus has no form for (several gates, an excluded gate) is left out and named.

**Other exports.** Gated populations as FCS files; each event's population memberships as CSV; a MIFlowCyt report written from the instrument and parameter keywords the files carry; and a gating template (`.gatelabtree`) that **Import ▸ Apply gating template…** applies to other files, with a review of how their channels match.

### Hierarchy and debarcoding from a text file

**Import ▸ Import hierarchy CSV…** reads a plain-text description of gates and populations, and **Export ▸ Save hierarchy CSV…** writes a workspace the same way, so the file is a readable, editable form of the strategy that round-trips. Each population is one line, `# population: T cells < Cells = CD3+, not CD19+`: its name, its parent after `<` (omitted to nest under the previous line), and its gates, `not` marking an excluded gate. Each gate is one line, `# gate: CD3+ | rectangle | CD3 x SSC-A | asinh, linear | x 2..8 | y 0..200000`: name, rectangle or polygon, the two channels joined by `x`, the scale (`raw`, `asinh`, `linear`, or one per axis), then the shape as `x lo..hi` and `y lo..hi` ranges or `(x,y)` points for a polygon. Quadrant and ellipse gates, and polygons on a logicle axis, cannot be written and are listed at the top of a saved file.

The same import debarcodes a multiplexed CyTOF tube from a sample table: a CSV or TSV with one row per sample and one column per barcode channel holding `1` or `0` (`+` and `-` also work), the column header naming the isotope (`89Y`, `194Pt`, or `89`). Optional columns: `name` for the population, `file_name` for the exported FCS, and any other column becomes population metadata. A `barcode` column in the string form `89+196-113+115-194-195-` is accepted too. GateLab creates four gates per barcode plane, one per state of the isotope pair, and one population per sample that intersects one gate from each plane. Channels are paired in column order, an odd channel is drawn against the DNA channel as a display-only axis, and the dialog allows re-pairing before anything is created, and `# plane: 195Pt x 194Pt` lines declare the pairing in the file, with `(display)` marking a non-barcode axis. A blank state, a duplicate combination or a channel that cannot be matched stops the import with the row named. The dialog offers a template CSV to download.

The gate shapes come from a template: the built-in one, the current workspace, or a template file. The built-in template places a QC chain above the samples (`Cells`, the intersection of the Gaussian parameter gates against Time, a singlets gate on event length against DNA and a DNA-positive bead-negative gate, then `Live`), created between the chosen parent and the sample populations when the dialog's checkbox is on. A gate whose channel the file lacks is left out and named. The barcode gates are polygons, five vertices on a barcode plane and eight on a display-only plane, so they can be bent as well as resized, and every sample population follows a gate that is moved. A second scheme for the same run goes into a second workspace: save the first as its hierarchy CSV, and import the second against it, so that both start from identical barcode gates.

## Comparison with other tools

| | GateLab | FlowJo | Cytobank | CytoExploreR / flowGate |
|---|---|---|---|---|
| Interface | Web application, run in the local browser | Desktop application | Web application | R, with interactive gating helpers |
| Licence | MIT, open source | Commercial | Commercial | Open source |
| Workspace and data | `.gatelab` file, referring to the FCS files or holding them | `.wsp` workspace referring to local FCS files; ACS archives hold both | Cloud experiment | `GatingSet` and R objects |
| Gate exchange | Gating-ML 2.0, FlowJo workspace and FACSChorus experiment import and export; FACSDiva experiment import | `.wsp` / `.wspt` workspaces | Gating-ML 2.0 import and export | `flowWorkspace` / `CytoML` |
| Access for AI agents | MCP server ([Agents](#agents-letting-an-ai-assistant-draw-gates)) | None documented | None documented | Scripted in R |
| Imaging flow cytometry | BD FACSDiscover S8 images from the `.cvw` file or extracted TIFFs: image wall, cell inspector, image-derived channels | BD CellView images from extracted TIFFs (CellView Lens for FlowJo 10.10; Image Wall in FlowJo 11) | None documented | None documented |
| R required | No | No | No | Yes |
| Where data are processed | Local browser | Local desktop | Cloud | Local R session |

Sources: the documentation of [FlowJo's workspace and export formats](https://docs.flowjo.com/flowjo/getting-acquainted/fj-export/), [Cytobank's Gating-ML exchange](https://support.cytobank.org/hc/en-us/articles/204765618-Exporting-and-Importing-Gates-within-Cytobank-and-with-Gating-ML), FlowJo's [Image Wall](https://flowjo.com/docs/flowjo11/graphs-and-gating/image-wall) and [BD CellView Lens](https://flowjo.com/docs/flowjo10/advanced-features/cellview-lens), and the Bioconductor [`flowGate`](https://bioconductor.org/packages/flowGate/) package. In October 2026 we found no MCP server documented for FlowJo or Cytobank, and no support for cell images documented for Cytobank, CytoExploreR or flowGate.

FlowJo is a trademark of Becton, Dickinson and Company. GateLab is an independent project and is not affiliated with or endorsed by BD or FlowJo.

## Local installation

GateLab needs a current [Node.js LTS](https://nodejs.org/) installation, which includes `npm`, and Chrome or Microsoft Edge.

```sh
# Clone the repository with its GateLabR plotting-module submodule.
git clone --recurse-submodules https://github.com/david-priest/GateLab.git
cd GateLab

# Install the JavaScript dependencies (after cloning, and when they change).
npm install

# Start GateLab.
npm run dev
```

A clone made without `--recurse-submodules` needs `git submodule update --init --recursive` before `npm install`. Open the local address printed in the terminal (normally <http://localhost:5173>) in Chrome or Edge, and leave the terminal running while the app is in use. `Ctrl+C` stops it.

### Development commands

```sh
npm run dev       # Vite development server (normally port 5173)
npm test          # every test, with Vitest
npm run build     # type check and production build
npm run headless  # gate FCS files from the command line, without the app
```

[docs/headless.md](docs/headless.md) describes the command-line runner, which evaluates a gating tree with GateLab's engine and writes counts, memberships, populations as FCS and a strategy figure.

GateLab's engine is written in TypeScript: FCS parsing, logicle and arcsinh transforms, compensation, gate membership, population evaluation, statistics, Gating-ML 2.0, FlowJo workspace and FACSChorus import and export, and FCS export. It is tested against reference values from GateLabR, flowCore, flowWorkspace, FlowUtils and FlowJo, among other tests. Tests that read real instrument files outside the repository are skipped where those files are absent. The interactive plots use D3 modules shared with GateLabR.

## Citation

If you use GateLab in published work, please cite the Zenodo archive. The DOI [10.5281/zenodo.22787965](https://doi.org/10.5281/zenodo.22787965) refers to every version of GateLab, and each version's record on Zenodo has a DOI of its own. GitHub's "Cite this repository" button gives the citation from [`CITATION.cff`](CITATION.cff) in several styles.

## Issues and feature requests

Bug reports and feature requests are welcome as [GitHub issues](https://github.com/david-priest/GateLab/issues).

## Licence

MIT; see [LICENSE](LICENSE). GateLab bundles GateLabR's MIT-licensed D3 modules (licence retained at `vendor/GateLabR/LICENSE`) and d3.v7 (ISC, © Mike Bostock). Bundled third-party components and their licences (including DOMPurify, MPL-2.0/Apache-2.0, via jsPDF) are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
