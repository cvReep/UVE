# Sample media

The demo project uses openly licensed films from the Blender Foundation. Run
`npm run samples` (or `scripts/fetch-samples.sh`) to download them into
`samples/media/` (git-ignored).

| File | Used as | License |
|---|---|---|
| `tears-of-steel-casting.mp4` | **Your footage** — two actors, three takes of the same scene (talking-head / dialogue) | CC-BY 3.0 · (c) Blender Foundation · mango.blender.org |
| `big-buck-bunny-trailer.mp4` | **Reference video** — a professionally cut trailer with title cards and music | CC-BY 3.0 · (c) Blender Foundation · peach.blender.org |
| `sintel-trailer.mp4`, `caminandes-3-trailer.mp4`, `cosmos-laundromat-trailer.mp4` | Additional **references** so the Trend Lab has a library to find recurring patterns in | CC-BY 3.0 / 4.0 · (c) Blender Foundation |
| `blender-fracturing-tutorial.mp4` | Optional **educational / long-form** footage for repurposing | CC-BY 3.0 · (c) Blender Foundation |

The reference is analyzed for craft only: no frames, music or graphics from it
are reused in generated cuts. CC-BY requires attribution — the app adds it to
post descriptions automatically when licensed media is in a cut.
