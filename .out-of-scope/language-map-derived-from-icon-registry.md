# Deriving the editor language map from the file-icon registry is out of scope

- Decided: 2026-12-15 · by devil (file-icons ruling, FI-1)
- Holds while: language ids are persisted in blocks and `isCodeFileName` decides page vs code file

## The concept

The file-icon registry knows about 1 500 file names and extensions. The idea is to make it the single source
of truth and generate `IDE_LANGUAGES`, `languageForFileName` and `isCodeFileName` from it, so that a name has
one table for both its icon and its language.

## Why not

- Language ids are written into stored blocks (`src/features/ide/model/codeFile.ts:32`,
  `pageStoreFacade.ts:71`, `page-file/model/pageFileFacadeOps.ts:163`). If the table changes, the stored
  data changes meaning.
- `isCodeFileName` decides whether a new name becomes a page or a code file (`newFileName.ts:23`). If icon
  extensions fed it, `Q3.pdf` or `plan.lock` would silently stop being pages.
- An icon is cosmetic and can be undone. A language or page/file decision is a storage format. Tying them
  together makes every icon-pack update a data migration.

## Prior requests

- 2026-12-15 (file-icons draft): "one registry drives icons and IDE_LANGUAGES".

## Reopen when

A storage migration exists that versions persisted language ids and the page/code decision, so changing the
table is a planned migration and not a side effect.
