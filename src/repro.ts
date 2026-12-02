/**
 * Reproduction: the built-in `schedulePublish` job runs `payload.update()` in the
 * default locale (no `locale`, no `req`), so a scheduled unpublish, or a scheduled
 * publish with no specific locale, fails validation for a document whose required
 * localized field only has a value in a non-default locale.
 *
 * Run: pnpm repro   (tsx src/repro.ts)
 */
import 'dotenv/config'

import { getPayload } from 'payload'

import config from './payload.config'
import type { PayloadJob, TaskSchedulePublish } from './payload-types'

const payload = await getPayload({ config })

const EMAIL = 'scheduler@example.com'
const PASSWORD = 'throwaway-password'

const getSchedulingUser = async () => {
  const existing = await payload.find({
    collection: 'users',
    limit: 1,
    where: { email: { equals: EMAIL } },
  })
  if (existing.docs[0]) return existing.docs[0]
  return payload.create({ collection: 'users', data: { email: EMAIL, password: PASSWORD } })
}

const readPost = async (id: number | string) => {
  const doc = await payload.findByID({ collection: 'posts', depth: 0, id, locale: 'all' })
  return { _status: doc._status, title: doc.title as unknown as Record<string, string | null> }
}

type Result = {
  case: string
  postID: number | string
  input: Record<string, unknown>
  title: Record<string, string | null>
  status: string
  job: string
  error?: string
}

const runCase = async ({
  name,
  post,
  type,
  locale,
  userID,
}: {
  locale?: string
  name: string
  post: { id: number | string }
  type: 'publish' | 'unpublish'
  userID: number | string
}): Promise<Result> => {
  const before = await readPost(post.id)

  // Same input shape the admin "Schedule Publish" drawer queues (doc.value is a string there too).
  const shownInput = { type, ...(locale ? { locale } : {}) }
  const input = {
    ...shownInput,
    doc: { relationTo: 'posts', value: String(post.id) },
    user: { relationTo: 'users', value: userID },
  } as unknown as TaskSchedulePublish['input']

  const job = await payload.jobs.queue({
    input,
    task: 'schedulePublish',
    waitUntil: new Date(Date.now() - 1000),
  })

  await payload.jobs.runByID({ id: job.id })

  // A successful job row is deleted (deleteJobOnComplete); a failed one stays with hasError + log.
  const row = await payload.db.findOne<PayloadJob>({
    collection: 'payload-jobs',
    where: { id: { equals: job.id } },
  })

  const after = await readPost(post.id)

  let jobState = 'ok (job row deleted)'
  let error: string | undefined
  if (row) {
    const failedLog = [...(row.log ?? [])].reverse().find((l) => l.state === 'failed')
    if (row.hasError || failedLog) {
      jobState = 'FAILED'
      const err = (failedLog?.error ?? row.error) as { message?: string } | undefined
      error = err?.message ?? JSON.stringify(err)
    } else {
      jobState = `row still present (completedAt=${row.completedAt ?? 'null'})`
    }
  }

  return {
    case: name,
    postID: post.id,
    input: shownInput,
    title: before.title,
    status: `${before._status} -> ${after._status}`,
    job: jobState,
    ...(error ? { error } : {}),
  }
}

try {
  const user = await getSchedulingUser()
  const results: Result[] = []

  // Case 1: published post, title only in `de`, scheduled UNPUBLISH.
  const post1 = await payload.create({
    collection: 'posts',
    data: { title: 'Hallo', _status: 'published' },
    locale: 'de',
  })
  results.push(
    await runCase({
      name: '1 unpublish (title only in de)',
      post: post1,
      type: 'unpublish',
      userID: user.id,
    }),
  )

  // Case 2: draft post, title only in `de`, scheduled PUBLISH with locale "All" (no input.locale).
  const post2 = await payload.create({
    collection: 'posts',
    data: { title: 'Entwurf' },
    draft: true,
    locale: 'de',
  })
  results.push(
    await runCase({
      name: '2 publish, all locales (title only in de)',
      post: post2,
      type: 'publish',
      userID: user.id,
    }),
  )

  // Case 3 (control): same as case 2, but the publish targets `de` (input.locale: 'de').
  const post3 = await payload.create({
    collection: 'posts',
    data: { title: 'Entwurf' },
    draft: true,
    locale: 'de',
  })
  results.push(
    await runCase({
      name: '3 publish, locale de (title only in de)',
      locale: 'de',
      post: post3,
      type: 'publish',
      userID: user.id,
    }),
  )

  // Case 4 (control): published post with its title in the default locale `en`, scheduled UNPUBLISH.
  const post4 = await payload.create({
    collection: 'posts',
    data: { title: 'Hello', _status: 'published' },
    locale: 'en',
  })
  results.push(
    await runCase({
      name: '4 unpublish (title in en)',
      post: post4,
      type: 'unpublish',
      userID: user.id,
    }),
  )

  // Let Payload's async logger flush the job error logs before printing the summary.
  await new Promise((resolve) => setTimeout(resolve, 500))

  console.log('\n=== RESULTS ===')
  console.log('[\n' + results.map((r) => '  ' + JSON.stringify(r)).join(',\n') + '\n]')
  process.exit(0)
} catch (err) {
  console.error('Repro script crashed:', err)
  process.exit(1)
}
