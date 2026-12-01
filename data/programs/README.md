# Programs

`programs.yaml` defines Hirz's guided multi-week programs (PLAN §2.5, ADR 0035). It holds structure
only; titles and step text are in the i18n catalogs (`programs.<key>.*`, `programs.steps.<step>.*`, or
the checklist's own text for `checklist` steps), in English and Arabic.

Each program has a `key`, an estimated total effort in `minutes`, and `weeks`: a list of weeks, each a
list of steps. A week's steps open on that week of the program; earlier steps stay open.

Step kinds:

- `checklist` — `ref` is a checklist item key; done when that item is done or marked not applicable.
- `check` — `ref` is a condition Hirz evaluates from your data (`PROGRAM_CHECKS` in
  `packages/shared/src/programs.ts`).
- `manual` — `ref` names a step only in this program; you tick it yourself.

The server validates the file at startup (unknown checklist items or checks are an error).
