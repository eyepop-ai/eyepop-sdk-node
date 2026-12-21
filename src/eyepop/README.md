# EyePop.ai Node SDK

The EyePop.ai Node SDK provides JavaScript and TypeScript access to EyePop for image and video inference.

## Installation

### Node

Requires Node.js 18 or newer. CI validates Node.js 22.

```shell
npm install --save @eyepop.ai/eyepop
```

See the [Node examples](https://github.com/eyepop-ai/eyepop-sdk-node/blob/main/examples/node) for runnable scripts.

### Browser

Browser applications can use the bundled SDK directly:

```html
<script src="https://cdn.jsdelivr.net/npm/@eyepop.ai/eyepop/dist/eyepop.min.js"></script>
```

API keys must not be used in browser code. Browser apps should connect with sessions created by your trusted backend.

### React Native

React Native applications should use the React Native package:

```shell
npm install --save @eyepop.ai/react-native-eyepop
```

See the [React Native example](https://github.com/eyepop-ai/eyepop-sdk-node/tree/main/examples/react_native/upload-example).

## Authentication

The SDK supports these authentication patterns:

- API key authentication for trusted server-side code.
- Persistent worker session selection for provisioned deployments (with `isPipelineMode: false`). **Deprecated**: the worker session flow is deprecated; use pipeline mode.
- Browser OAuth for dashboard users building local demos.

### Server-Side API Key

Set `EYEPOP_API_KEY` in your server environment. API keys are secrets and must not be exposed in browser bundles, mobile app bundles, or public repositories.

```shell
export EYEPOP_API_KEY=<your_api_key>
```

Pass a pop when the worker endpoint is constructed, so the pipeline is ready before media is processed.

```typescript
import { EyePop } from '@eyepop.ai/eyepop'
;(async () => {
    const endpoint = await EyePop.workerEndpoint({
        pop: {
            components: [
                {
                    type: 'inference',
                    ability: 'eyepop.person:latest',
                    categoryName: 'person',
                },
            ],
        },
    }).connect()
    try {
        const results = await endpoint.process({ source: { path: 'examples/example.jpg' } })
        for await (const result of results) {
            console.log(result)
        }
    } finally {
        await endpoint.disconnect()
    }
})()
```

Pass `pop` when creating the endpoint whenever possible. Use `endpoint.changePop(pop)` only when an already connected endpoint needs to switch Pops.

Pipeline mode is the default and runs no worker session; `EYEPOP_ENV=production|local` picks its pipeline API. With `isPipelineMode: false` (or `EYEPOP_PIPELINE_MODE=false`) and no `sessionUuid`, the SDK creates compute sessions with `POST /v1/sessions?wait=true`.

ModelLess CPU pops use the same constructor-pop path:

```typescript
const endpoint = await EyePop.workerEndpoint({
    pop: {
        components: [
            {
                type: 'inference',
                ability: 'eyepop.grounding-dino.detect:latest',
                categoryName: 'objects',
                params: {
                    prompts: [{ prompt: 'person' }],
                },
            },
        ],
    },
}).connect()
```

You can also pass the key explicitly from server-side configuration:

```typescript
const endpoint = await EyePop.workerEndpoint({
    apiKey: process.env.EYEPOP_API_KEY,
}).connect()
```

`accessToken` is accepted as the same bearer credential shape:

```typescript
const endpoint = await EyePop.workerEndpoint({
    accessToken: process.env.EYEPOP_ACCESS_TOKEN,
}).connect()
```

The nested `auth` option is still supported but deprecated. Pass `apiKey`, `accessToken`, `session`, or `oAuth2` at the top level for new code.

### Persistent Sessions

> **Deprecated.** The worker session flow, persistent and transient sessions alike, is deprecated. Use pipeline mode, the default.

If EyePop has provisioned a persistent worker session for your deployment, set `EYEPOP_SESSION_UUID` in the trusted server environment or pass `sessionUuid` explicitly, with pipeline mode off (`isPipelineMode: false`).

```shell
export EYEPOP_API_KEY=<your_api_key>
export EYEPOP_SESSION_UUID=<your_session_uuid>
```

```typescript
import { EyePop } from '@eyepop.ai/eyepop'
;(async () => {
    const endpoint = await EyePop.workerEndpoint({
        sessionUuid: process.env.EYEPOP_SESSION_UUID,
        isPipelineMode: false,
    }).connect()

    try {
        const results = await endpoint.process({ source: { path: 'sample.mp4' } })
        for await (const result of results) {
            console.log(result)
        }
    } finally {
        await endpoint.disconnect()
    }
})()
```

Persistent sessions are normally preconfigured. In that case, process media directly and do not call `changePop()` unless your deployment is meant to accept runtime Pop changes.

On a persistent session the endpoint works on a pipeline the session's agent does not own (one whose id does not start with `agent-`), when there is one. `changePop()` on a pipeline the session's declaration owns, a declared stream's or a processor's, rejects with `PipelineManagedError`, which names the pipeline, the session and the worker's `error`, `reason` and `serverMessage`; change the declaration instead. It does not retry.

Persistent deployments are created through compute-api or EyePop tooling. For example, a trusted server can create a persistent deployment with an inline pop and then pass the returned `session_uuid` to the SDK:

```shell
curl -sS -X POST "https://compute.eyepop.ai/v1/deployments?wait=true" \
  -H "Authorization: Bearer $EYEPOP_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "display_name": "node-modeless-deployment",
    "pop": {
      "components": [
        {
          "type": "inference",
          "ability": "eyepop.grounding-dino.detect:latest",
          "categoryName": "objects",
          "params": {
            "prompts": [{ "prompt": "person" }]
          }
        }
      ]
    }
  }'
```

The response includes `session_uuid`, `session_status`, `status_url`, and worker access metadata. Poll `status_url` until the deployment reaches `pipeline_ok`, then connect with `sessionUuid`.

### Browser and Mobile Clients

Do not put `EYEPOP_API_KEY` in browser or mobile application code. Connect on a trusted backend, call `endpoint.session()`, then pass only the session JSON to the client. A session from a pipeline mode endpoint makes the client run in pipeline mode too.

### Browser OAuth for Local Dashboard Demos

Dashboard users can run local browser demos with the current browser session:

```html
<script>
    document.addEventListener('DOMContentLoaded', async () => {
        const endpoint = await EyePop.workerEndpoint({ oAuth2: true }).connect()
        try {
            await endpoint.changePop({
                components: [
                    {
                        type: 'inference',
                        ability: 'eyepop.person:latest',
                        categoryName: 'person',
                    },
                ],
            })
        } finally {
            await endpoint.disconnect()
        }
    })
</script>
```

## Processing Media

### Local Files

```typescript
const results = await endpoint.process({ source: { path: 'examples/example.jpg' } })
for await (const result of results) {
    console.log(result)
}
```

`process()` returns an `AsyncIterable` of predictions. Images normally produce one prediction. Videos and animated image containers produce one prediction per frame.

### Readable Streams

Streams require an explicit MIME type:

```typescript
import fs from 'node:fs'

const stream = fs.createReadStream('examples/example.jpg')
const results = await endpoint.process({
    source: { stream, mimeType: 'image/jpeg' },
})
```

### Public URLs

Public HTTP(S), RTSP, and RTMP URLs can be processed without uploading the file from your application.

```typescript
const results = await endpoint.process({
    source: { url: 'https://demo-eyepop-videos.s3.amazonaws.com/test1_vlog.mp4' },
})
```

### Image Groups (multiple images, one result)

Send several images as a **single** source that the pop processes **together** as one inference unit — for example a multi-image VLM prompt. The group yields **one** prediction for the whole set, unlike batching below, where each image is an independent inference.

```typescript
// Local files
const results = await endpoint.uploadGroup(['a.jpg', 'b.jpg', 'c.jpg'])
for await (const result of results) {
    console.log(result)
}

// In-memory streams (optional parallel MIME types)
import fs from 'node:fs'
import { Readable } from 'node:stream'
const stream1 = Readable.toWeb(fs.createReadStream('a.jpg'))
const stream2 = Readable.toWeb(fs.createReadStream('b.jpg'))
const results = await endpoint.uploadStreamGroup([stream1, stream2], ['image/jpeg', 'image/jpeg'])

// Remote URLs (the server fetches each)
const results = await endpoint.loadFromGroup(['https://example.com/a.jpg', 'https://example.com/b.jpg'])
```

Image order is preserved end-to-end. A group may contain **up to 16 images** (enforced server-side). The pop's ability must be multi-image-capable; a single-image ability handed a group returns an error.

### Canceling Jobs

Queued and in-progress jobs can be cancelled from the result iterator:

```typescript
const results = await endpoint.process({
    source: { url: 'https://demo-eyepop-videos.s3.amazonaws.com/test1_vlog.mp4' },
})

for await (const result of results) {
    console.log(result)
    if ((result.seconds ?? 0) >= 10) {
        results.cancel()
    }
}
```

## Endpoint Options

These two options apply to worker sessions (`isPipelineMode: false`), a deprecated flow; pipeline mode, the default, ignores them. With a worker session, `EyePop.workerEndpoint({ pop }).connect()` starts a transient worker when needed and cancels queued jobs on that worker when it connects.

Disable worker startup:

```typescript
const endpoint = await EyePop.workerEndpoint({ pop, autoStart: false }).connect()
```

Keep pending jobs:

```typescript
const endpoint = await EyePop.workerEndpoint({ pop, stopJobs: false }).connect()
```

## Visualization

Rendering helpers are provided by [@eyepop.ai/eyepop-render-2d](https://www.npmjs.com/package/@eyepop.ai/eyepop-render-2d).

## Data Endpoint Preview

`EyePop.dataEndpoint()` provides preview support for dataset management and model optimization workflows. This API is experimental and subject to change.

### Auto-annotate jobs

An auto-annotate job annotates a dataset version's assets with a model alias (or `ep_model` with `source_model_uuid`), runs in the background and can be watched, stopped and resumed. Its assets are fixed when it is created: the accepted assets matching `filter`, in `sort` order, at most `max_assets`. It stops by itself once it has consumed `max_milli_compute_units`. When its version is frozen it carries on in the new modifiable version, and `dataset_version` says which one it writes to.

```typescript
import { AutoAnnotateJobItemStatus, DataApiError, EyePop } from '@eyepop.ai/eyepop'

const endpoint = await EyePop.dataEndpoint().connect()
let job = await endpoint.createAutoAnnotateJob('your-dataset-uuid', {
    auto_annotate: 'eyepop.person:latest',
    filter: { partitions: ['train'] },
    max_assets: 100,
    max_milli_compute_units: 500,
})
job = await endpoint.waitForAutoAnnotateJob(job.uuid, { timeoutMs: 60 * 60 * 1000 })
console.log(job.status, job.stop_reason, job.succeeded_assets, job.consumed_milli_compute_units)

const failed = await endpoint.listAutoAnnotateJobItems(job.uuid, { status: AutoAnnotateJobItemStatus.failed })
for (const item of failed.items) console.log(item.asset_uuid, item.error)

// The annotation the job wrote, even when another one is the asset's default
const asset = await endpoint.getAsset('an-asset-uuid', undefined, job.dataset_version, true, undefined, [job.annotation_source])
```

- `listAutoAnnotateJobs(dataset_uuid, { status, limit, offset, sort, order })` and `listAutoAnnotateJobItems(job_uuid, { status, limit, offset })` resolve with a `Page` of `items`, `total`, `limit` and `offset`.
- `stopAutoAnnotateJob` asks the job to stop; it ends `stopped` once its in-flight assets are done. `resumeAutoAnnotateJob` restarts a stopped job, and `deleteAutoAnnotateJob` deletes a finished job's record (its annotations stay).
- `auto_annotate_job_modified` change events (with `auto_annotate_job_uuid`) reach account and dataset event handlers, and `waitForAutoAnnotateJob` reacts to them; it polls every `pollIntervalMs` (30 s) too, and rejects with `AutoAnnotateJobTimeoutError` after `timeoutMs`.
- A data call answered with a non-2xx status throws `DataApiError` with `status`, `code` (e.g. `token_validity_too_short`, `job_token_refused`) and `detail`. A job needs a token valid for a while: the endpoint refreshes its token once and retries when the API answers `token_validity_too_short`, then throws. That 401 is no reason to log the user out.
- `autoAnnotateDatasetVersion` is deprecated in favour of jobs.

See [examples/data/auto_annotate_job.ts](../../examples/data/auto_annotate_job.ts).

## Composable Pops

See [Composable Pops](composable-pops.md) for client-side Pop composition.
