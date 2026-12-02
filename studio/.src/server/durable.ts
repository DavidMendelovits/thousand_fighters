// Stub for the deployed store. Serverless functions have no disk and no shared memory, so a real hosted run needs
// blobs in object storage and docs and events in a database. Nothing here talks to a service yet.
//
// TODO(real runs on Vercel): implement StoragePort with
//   blobs  -> Cloudflare R2 (S3 API): PUT/GET by content hash, bucket from R2_BUCKET, keys from R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY
//   docs   -> Postgres table docs(collection text, id text, value jsonb, primary key (collection, id))
//   events -> Postgres table events(stream text, rev int, body jsonb, primary key (stream, rev)); after() is a range read
// and run builds on a worker that outlives one request (a queue consumer or a long-lived process): a build keeps
// working after the POST that started it returns, which a plain function invocation does not guarantee.
import type { StoragePort } from '../core/ports'

export function durableStorage(): StoragePort {
  throw new Error(
    'durable storage is not implemented yet: use STUDIO_STORAGE=memory or fs. See studio/README.md, "Real and stubbed".',
  )
}
