# Scheduled publish / unpublish ignores the document's locale

Minimal reproduction on the official `blank` template (`create-payload-app@3.94.2 -t blank`, SQLite).

## What it shows

The built-in `schedulePublish` job task (`payload/dist/versions/schedule/job.js`) calls

```ts
req.payload.update({
  id,
  collection,
  data: { _status },
  depth: 0,
  overrideAccess: user === null,
  publishSpecificLocale,
  user,
})
```

with no `locale`, no `draft` and no `req`. The Local API then sets `req.locale` to `localization.defaultLocale`,
and because `draft` is not set the update runs full validation in that locale. When a required localized field
only has a value in a non-default locale, the job fails with
`The following field is invalid: Title`, and the document keeps its status.

| #   | Scheduled action                                                   | Document                                    | Expected             | Actual                       |
| --- | ------------------------------------------------------------------ | ------------------------------------------- | -------------------- | ---------------------------- |
| 1   | unpublish (the schedule drawer never sends a locale for unpublish) | published, `title` only in `de`             | `published -> draft` | job fails, stays `published` |
| 2   | publish, locale "All" (`input.locale` unset)                       | draft, `title` only in `de`                 | `draft -> published` | job fails, stays `draft`     |
| 3   | publish, locale `de` (control)                                     | draft, `title` only in `de`                 | `draft -> published` | works                        |
| 4   | unpublish (control)                                                | published, `title` in `en` (default locale) | `published -> draft` | works                        |

Case 3 works because `publishSpecificLocale` makes the update run in `de`. Case 4 works because the default locale
happens to hold the required value.

The admin "Schedule" drawer only sends `locale` for a publish with a specific language selected
(`@payloadcms/ui` `ScheduleDrawer`: `locale.value !== 'all' && type === 'publish'`), so cases 1 and 2 are what an
editor gets from the UI.

## Config

Changes to the template (see `src/payload.config.ts` and `src/collections/Posts.ts`):

```ts
localization: { locales: ['en', 'de'], defaultLocale: 'en', fallback: true },

// collection `posts`
fields: [{ name: 'title', type: 'text', required: true, localized: true }],
versions: { drafts: { schedulePublish: true } },
```

No plugins, hooks or access rules were added. `schedulePublish: true` registers the `schedulePublish` task.

## Run it

```bash
pnpm install
cp .env.example .env     # then set PAYLOAD_SECRET, e.g. to the output of: openssl rand -hex 32
pnpm repro               # = tsx src/repro.ts
```

The SQLite database (`repro.db`) is created and its schema pushed on the first run. Delete it to start over.

`src/repro.ts` uses the Local API to:

1. create a user who stands in for the person who scheduled the job,
2. create a post for each case,
3. queue a `schedulePublish` job with the same input the admin "Schedule" drawer sends:
   `{ type, doc: { relationTo: 'posts', value: String(id) }, locale?, user: { relationTo: 'users', value } }`,
4. run it right away with `payload.jobs.runByID()`,
5. read the job row back (a successful job is deleted; a failed one stays with `hasError` and a `log` entry) and the
   post's `_status`.

## Expected output

All four jobs succeed:

```text
=== RESULTS ===
[
  {"case":"1 unpublish (title only in de)", ... ,"status":"published -> draft","job":"ok (job row deleted)"},
  {"case":"2 publish, all locales (title only in de)", ... ,"status":"draft -> published","job":"ok (job row deleted)"},
  {"case":"3 publish, locale de (title only in de)", ... ,"status":"draft -> published","job":"ok (job row deleted)"},
  {"case":"4 unpublish (title in en)", ... ,"status":"published -> draft","job":"ok (job row deleted)"}
]
```

## Actual output (Payload 3.94.2)

```text
=== RESULTS ===
[
  {"case":"1 unpublish (title only in de)","postID":1,"input":{"type":"unpublish"},"title":{"de":"Hallo"},"status":"published -> published","job":"FAILED","error":"The following field is invalid: Title"},
  {"case":"2 publish, all locales (title only in de)","postID":2,"input":{"type":"publish"},"title":{"de":"Entwurf"},"status":"draft -> draft","job":"FAILED","error":"The following field is invalid: Title"},
  {"case":"3 publish, locale de (title only in de)","postID":3,"input":{"type":"publish","locale":"de"},"title":{"de":"Entwurf"},"status":"draft -> published","job":"ok (job row deleted)"},
  {"case":"4 unpublish (title in en)","postID":4,"input":{"type":"unpublish"},"title":{"en":"Hello"},"status":"published -> draft","job":"ok (job row deleted)"}
]
```

Payload also logs `ERROR: Error running task 1. Attempt 1 - max retries reached` for cases 1 and 2. The error is
`The following field is invalid: Title`, thrown from `payload.update()` inside the `schedulePublish` handler.

## Environment Info

Same result on Linux (`node:22.23.5-alpine`, pnpm 10, `pnpm install --frozen-lockfile`) and on macOS.

```text
Binaries:
  Node: 22.23.5
  pnpm: 10.34.9
Relevant Packages:
  payload: 3.94.2
  next: 16.4.6
  @payloadcms/db-sqlite: 3.94.2
  @payloadcms/drizzle: 3.94.2
  @payloadcms/graphql: 3.94.2
  @payloadcms/next/utilities: 3.94.2
  @payloadcms/richtext-lexical: 3.94.2
  @payloadcms/translations: 3.94.2
  @payloadcms/ui/shared: 3.94.2
  react: 19.2.9
  react-dom: 19.2.9
Operating System:
  Platform: linux
  Arch: arm64
```
