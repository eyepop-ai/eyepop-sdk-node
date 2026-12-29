---
description: Files, streams, URLs, and image groups
icon: play
---

# Running Inference

`endpoint.process()` accepts a source and resolves to a `ResultStream`, an `AsyncIterable` of predictions.

This page is the Node call shapes. What a source is, every kind the platform accepts, and the options that shape how one is processed are covered once in [Sources and Options](../../platform/sources-and-options/README.md).

### Local files

```typescript
const results = await endpoint.process({ source: { path: 'image.jpg' } })
for await (const result of results) {
    console.log(result)
}
```

### Readable streams

Streams need an explicit MIME type.

```typescript
import fs from 'node:fs'
import { Readable } from 'node:stream'

const stream = Readable.toWeb(fs.createReadStream('image.jpg'))
const results = await endpoint.process({
    source: { stream, mimeType: 'image/jpeg' },
})
```

### Live streams sent as they are captured

A stream that runs until you stop it, such as a camera's MPEG-TS, is a live upload: set `live: true`. The pipeline
does not pace a live upload to its own timestamps, so a stream you send as it is captured keeps no stall in the
sender, a network hiccup or a slow first frame, on its latency. A recording sent as live needs
`paced: true`: unpaced, it plays as fast as it uploads.

```typescript
import { spawn } from 'node:child_process'
import { Readable } from 'node:stream'

const ffmpeg = spawn('ffmpeg', ['-i', 'rtsp://camera/stream', '-c', 'copy', '-f', 'mpegts', '-'])
const job = await endpoint.process({
    source: { stream: Readable.toWeb(ffmpeg.stdout), mimeType: 'video/mp2t', live: true },
})
for await (const prediction of job) {
    console.log(prediction)
}
```

- `live` and `paced` default to off. `paced: true` without `live: true` rejects with `PipelineCommandError`
  `invalid_request` before anything is sent.
- `realTime` is deprecated: a live upload is unpaced without it. `realTime: true` is the same as leaving `paced`
  unset, and `realTime: false` on a live upload is the same as `paced: true`. `realTime: true` without `live: true`,
  and `paced` and `realTime` set together (both `true` or both `false`), reject with `PipelineCommandError`
  `invalid_request` before anything is sent.
- Pipeline mode sends `"live": true` with the upload's `setSource`, and `"paced": true` for a paced live upload or
  `"realTime": true` for an unpaced one, never both: a pipeline API older than the `paced` member paces a live
  upload that does not say `realTime` (which needs worker 4.31.2 or later). An older pipeline API that refuses
  either member gets the upload again without it, as every later live upload on the endpoint, and the SDK logs a
  warning once. None of the stream is read before the pipeline API takes the source, so the retry loses no bytes.
- A worker session sends the upload's query parameters `isLive=true` and, for a paced live upload, `paced=true`; it never sends `realTime`. An instance older than the `paced` member ignores `paced` and
  paces every live upload.

### Public URLs

A URL is fetched by the platform, so nothing uploads from your application. [Source Types](../../platform/sources-and-options/sources.md) lists every scheme it accepts.

```typescript
const results = await endpoint.process({
    source: { url: 'https://example.com/video.mp4' },
})
```

### Image groups

A [group](../../platform/sources-and-options/sources.md#image-groups) is one source processed together as a single inference unit, returning one prediction for the whole set.

```typescript
// local files
const fileGroupResults = await endpoint.uploadGroup(['a.jpg', 'b.jpg', 'c.jpg'])

// readable streams, with optional parallel MIME types
import fs from 'node:fs'
import { Readable } from 'node:stream'

const a = Readable.toWeb(fs.createReadStream('a.jpg'))
const b = Readable.toWeb(fs.createReadStream('b.jpg'))
const streamGroupResults = await endpoint.uploadStreamGroup([a, b], ['image/jpeg', 'image/jpeg'])

// remote URLs
const urlGroupResults = await endpoint.loadFromGroup([
    'https://example.com/a.jpg',
    'https://example.com/b.jpg',
])
```

[Image groups](../../platform/sources-and-options/sources.md#image-groups) covers the size limit, the ordering guarantee, and which abilities accept a group.

### Canceling jobs

Queued and in-progress jobs can be cancelled from the result iterator.

```typescript
const results = await endpoint.process({
    source: { url: 'https://example.com/video.mp4' },
})

for await (const result of results) {
    console.log(result)
    if ((result.seconds ?? 0) >= 10) {
        results.cancel()
    }
}
```

### Camera calibration

`process()` and the group methods take a `camera`, which is what lets a [depth map](../../platform/depth-and-world-coordinates/depth-maps.md) become positions in meters:

```typescript
const results = await endpoint.process({
    source: { url: 'rtsp://camera.example.com/stream1' },
    camera: { hfovDegrees: 72 },
})
```

Set it once for every source with `pop.defaults` instead — see [Composable Pops](composable-pops.md#world-coordinates).

### Recordings: thumbnails and clips

A source with `mediaCacheSeconds`, or with `dataset` ([below](#recording-to-a-dataset)), is recorded to the media cache, and its job's `mediaId` names the recording once the source starts. The endpoint reads it back by that `mediaId`: in pipeline mode from the pipeline API, on a worker session from the session's instance. A recording outlives its job, its socket and its session; once a session has ended, read its `mediaId` with a pipeline mode endpoint of the same account.

`recordingQuality` (`RecordingQuality.STANDARD`, the default, `HIGH` or `HIGHEST`) is how much of the frames a recording that is encoded again keeps: `standard` to watch back what happened, `high` for small or faint detail such as data to train on, `highest` for the faintest detail such as surface defects. The bitrate is capped by level, at 1080p30 8, 15 and 30 Mbit/s (at most 86, 162 and 324 GB a day; the cap grows with the frame size and rate). It applies only where the server encodes: with `mediaCacheReencode`, `recordMotionOnly`, or a source it cannot record as it came; an H.264 or H.265 stream recorded as it arrives keeps what the camera sent. It does not change live detection. Needs worker 4.36.0 or later; in pipeline mode an older one refuses it, and on a worker session an older one ignores it.

`motionPreRoll` and `motionPostRoll` confine inference to the frames around motion: with motion detection, on the source or in the Pop's `defaults`, only frames from `motionPreRoll` seconds before motion began (0 to 60 s, the server default is 0.5) to `motionPostRoll` seconds after motion is over (the motion gap, `motionGap`, after the last movement; 0 to 60 s, the server default is 0) go to inference, and every frame passes until motion detection first decides. Set them on the source, in `motionDetect`, or in the Pop's `defaults`, as the other motion detection parameters; a roll on the source wins. `recordMotionOnly: true` records exactly those spans (whole frames, before the roi), and an idle camera writes no segments. It is set per source, needs motion detection, on the source or in the Pop's `defaults`, and a source that records (`mediaCacheSeconds` or `dataset`), and re-encodes the recording by itself: only `mediaCacheReencode: false` is refused with it. The rolls need motion detection, not `recordMotionOnly`; a group takes none of the three, `recordMotionOnly: false` included. Each mistake rejects with `PipelineCommandError` `invalid_request`: before anything is sent, except a missing motion detection, which only the server can tell, since the Pop may turn it on. A worker session sends the members for a url or an asset and, for an upload, ignores `recordMotionOnly` and the rolls set on the source without checking them, with a one-time warning; `motionPreRoll` and `motionPostRoll` set in `motionDetect` do go with an upload and apply. Needs a worker release that knows `recordMotionOnly`; an older server refuses it as unknown.

```typescript
const results = await endpoint.process({
    source: { url: 'rtsp://camera.example.com/stream1' },
    mediaCacheSeconds: 3600,
})

for await (const prediction of results) {
    for (const object of prediction.objects ?? []) {
        // the frame this prediction was made on, cropped to the object, at most 160 by 160, as JPEG bytes
        const thumbnail = await results.mediaFrame(prediction, object, { maxWidth: 160, maxHeight: 160 })
    }
}

const mediaId = results.mediaId!
const { startNs, endNs } = await endpoint.mediaRange(mediaId)
const clip = await endpoint.mediaClip(mediaId, startNs, Math.min(endNs, startNs + 60e9))
// clip.stream is the MP4 as it arrives; clip.startNs and clip.endNs are its real bounds
```

- `endpoint.mediaRange(mediaId)` answers `{ startNs, endNs }`, the first and last nanosecond the cache still holds.
- `endpoint.mediaFrame(mediaId, timestampNs, options)` answers the frame at a prediction's `timestamp` as a `Uint8Array`: JPEG, or PNG with `png: true`; cropped to `bbox` (`x`, `y`, `width`, `height` in the frame's pixels); fit to `maxWidth` and `maxHeight`, aspect kept and never enlarged.
- `endpoint.mediaClip(mediaId, startNs, endNs, options)` answers `{ stream, startNs, endNs, milliComputeUnits }`: `mode: 'exact'` (the default) re-encodes the window to its exact bounds, `mode: 'keyframe'` copies it from the keyframe at or before `startNs` without encoding. The server caps a window, 300 s by default.
- `results.mediaFrame(prediction, object?, options?)` is `mediaFrame` at the prediction's `timestamp`, cropped to the object's box; it throws `PredictionFrameError` (`reason` `no_media_id` or `no_timestamp`) before any request when there is nothing to read. An object's coordinates are in the prediction's source pixels, which are the recorded frame's.

Timestamps are nanoseconds from the start of the source's media, as predictions carry them. A number holds them exactly up to 2^53 ns, about 104 days; the reads also take a `bigint`, and refuse a number that is not a safe integer.

A frame read right after its prediction often finds the moment not cached yet: the server waits up to `waitMs` (2000 by default, at most 10000) and then answers `425` with `Retry-After`, after which the SDK asks again until `deadlineMs` (30000 by default, 0 to not ask again) has passed. A pipeline API at capacity answers `503` `overloaded` with `Retry-After`, since reads pass the same limiter as sockets, and the SDK asks again the same way. Any other refusal throws `MediaReadError` with the HTTP `status` and the server's `error`, `reason` and `serverMessage`; `reason` is the code to act on, for example `stream_not_found` (404), `media_expired` (410), `clip_too_long` (400) or `media_cache_not_configured` (503).

The pipeline API prices each read in milli compute units, in a dry run for now, and sends them in the `X-Milli-Compute-Units` response header: a clip's is its `milliComputeUnits`; a worker session's reads are part of its session minutes. The pipeline's warnings about a source, such as `media_cache_gop_too_long` for a camera that sends keyframes too rarely, are on the job's `warnings` in both modes and logged.

### Recording to a dataset

A source with `dataset` is recorded into a Dataset API dataset: the recording, cut into chunks, becomes the dataset's assets, and every prediction made on it their annotations. The server keeps the recording and its predictions, and the dataset uploader uploads them after the fact, so nothing on the source's path waits for the upload.

```typescript
const results = await endpoint.process({
    source: { url: 'rtsp://camera.example.com/stream1' },
    dataset: { uuid: '06b22d203f8f776b80006951157417ea', annotate: true, popName: 'people', streamId: 'dock-cam-1', streamName: 'Loading dock' },
})

for await (const prediction of results) {
    // the predictions come back as for any source
}

const status = await endpoint.datasetStatus(results.mediaId!)
// status.chunks is { pending, done, dropped }; status.drops counts the dropped chunks by reason
```

- `uuid` is the dataset's, with or without hyphens. `annotate`, `true` by default, uploads the predictions as annotations. `popName` names the pop in the annotations' label, `pop:<popName>`; without it the label is a short hash of the pop, so the recordings of one pop share a label. It must be a letter or digit followed by letters, digits, `.`, `_`, `+` and `-`, at most 128 bytes.
- `streamId` is a stable id you pick for the camera or stream, the same across runs; the recorded chunks carry it as the Dataset API's `source_metadata.stream_id`, so the dataset's sources view (`listDatasetSources`) groups the runs of one camera as one stream. `streamName` is that stream's display name and is only taken together with `streamId`. Each is at most 255 characters (`DATASET_MAX_STREAM_CHARS`) with no control characters; empty or `null` is unset. They need a worker release that knows them; an older server refuses a `dataset` carrying either with `invalid_request`.
- The source records to the media cache as with `mediaCacheSeconds`, for 3600 s when that is unset, and its job's `mediaId` names the recording, which the reads above also take. `mediaCacheSeconds` below 600 is refused: the uploader needs the room to let a chunk settle and to retry it.
- Pipeline mode sends `dataset` on the pipeline API's `setSource`. A worker session, a relayed pipeline's included, sends it with the same shape on the instance's source: in the body of a url, asset or media stream source, and as a `dataset` JSON part of an upload.
- An `assetUuid` source is already in the Dataset API, so it cannot record: `process` with `dataset` on it rejects with `PipelineCommandError` `invalid_request` ("dataset cannot record an asset source: its media is a Dataset API asset already") before anything is sent, in either mode. Drop `dataset`. The pipeline API and the instance refuse it with `invalid_request` too.
- The SDK refuses `dataset` with `PipelineCommandError` `invalid_request` before anything is sent for a `uuid`, `popName`, `streamId`, `streamName` (or a `streamName` without a `streamId`) or `mediaCacheSeconds` the servers would refuse. A server's own `invalid_request` for a source with `dataset` is a `PipelineCommandError` in either mode too, which is how a server before worker v4.34.22 answers a group with `dataset`.
- A server that cannot honour it rejects the job with `PipelineCommandError` and the code: `dataset_not_configured` where it keeps no dataset recordings (a cloud session's instance, for one), `dataset_refused` with the Dataset API's answer when the Dataset API will not take the caller's uploads to the dataset (the cloud checks this as a dry run under the caller's token), and `dataset_unavailable`, worth retrying, when the Dataset API or the server's database could not answer.
- `endpoint.datasetStatus(mediaId)` answers how the recording is doing, in pipeline mode from the pipeline API's `/api/v1/media/{mediaId}/dataset`, on a worker session from its instance's `/media/{mediaId}/dataset`: `mediaId`, `datasetUuid`, `annotate`, `popName`, `credential` (`caller`, or `uploader` on premise), `startedAt`, `endedAt` (`null` while it runs), `lastSeenAt` (its heartbeat), `coveredNs` (how far its predictions are written, `null` before any are), `lostFlushes`, `chunks` (`pending`, `done`, `dropped`), `drops` by reason (`media_expired`, `media_gap`, `dataset_refused`, `credential_expired`, `credential_unreadable`), `assets` and `bytesUploaded`. It reports what the server and the uploader wrote last; a chunk counts once the uploader finds its segment, so a running recording's newest chunks are not counted yet. A recording the account does not hold, or one made without `dataset`, throws `MediaReadError` `dataset_recording_not_found` (404). It costs nothing.

Dataset recording needs worker 4.34.16 or later in pipeline mode; on a worker session, an instance that takes `dataset`.

#### Recording a still image or an image group

A still image (`path`, `file`, `stream`, `url` of an image) and an [image group](#image-groups) take `dataset` and `mediaCacheSeconds` like any other source. A group is one source and so one recording, and it becomes one asset per image:

```typescript
const results = await endpoint.loadFromGroup(['https://example.com/a.jpg', 'https://example.com/b.jpg', 'https://example.com/c.jpg'], {
    dataset: { uuid: '06b22d203f8f776b80006951157417ea' },
    mediaCacheSeconds: 3600,
    events: ['prediction.made'],
})
```

- Each image is an asset whose `external_id` is `<mediaId>/<i>`, `i` being its index in the group, with the tags `group_index:<i>` and `group_size:<n>`. A group of one image is a single image: one asset, `external_id` `<mediaId>`, no group tags.
- The predictions go to the images by their lines. A line that carries a `group_index` is the prediction of that image only. When any line carries one, a line without one goes to every image. When none does, a group of N images (N > 1) whose recording holds exactly N lines gets one line per image, in order; in every other case, such as a VLM answer for the whole group, every line goes to every image. The pipeline emits no `group_index` today, so the count rule decides.
- `mediaCacheSeconds` and the 600 s minimum with `dataset` are as for a video.
- Pipeline mode and `loadFromGroup` on a worker session need worker v4.34.22 or later. An older server refuses `dataset` on a group itself, and the job is rejected with `PipelineCommandError` `invalid_request`.
- `loadFromGroup` on a worker session sends `dataset`, `mediaCacheSeconds` and `mediaCacheReencode` in the instance's `GROUP` source. `uploadGroup` and `uploadStreamGroup` send `dataset` as a JSON part and `mediaCacheSeconds` in the query (`mediaCacheReencode` is not sent for an upload; the endpoint warns once). With `dataset` they need worker 4.34.25 or later, on an on-premise instance started with dataset recording on (`eyepop instance init --dataset-recording on`), which uploads with its own key; an older instance answers `invalid_request`, a `PipelineCommandError`. A cloud worker session refuses any source with `dataset`, groups included, with `PipelineCommandError` `dataset_not_configured`: "dataset recording on the instance uploads with the instance's own API key, and this instance passes its callers' tokens through; record through the pipeline API instead". In the cloud, record through pipeline mode, the default, which records with the caller's credential. `mediaCacheSeconds` alone is read by the instance for a group upload.

### Next steps

* [Sources and Options](../../platform/sources-and-options/README.md) — every source the platform accepts, and the options that shape processing
* [Composable Pops](composable-pops.md) — chain models into a pipeline
* [Visualization](visualization.md) — draw predictions on a canvas
* [Depth and World Coordinates](../../platform/depth-and-world-coordinates/README.md) — depth maps, calibration, and meters

## Camera capture mode

A camera on the instance's machine is opened in the mode `capture` names, and records at it:

```typescript
await endpoint.process({ source: { url: 'v4l2:///dev/video0' }, capture: { width: 1920, height: 1080, fps: '30' }, fps: '5' })
```

Here the camera captures 1080p at 30 frames a second and inference sees 5 of them. A mode the camera does not offer fails the source with the modes it does; a size alone takes its highest rate, a rate alone the largest size that has it. `exposure: '8.3'` (milliseconds) or `'auto'` sets the camera's exposure; it never changes the mode, and without it the exposure controls are left alone. A shorter exposure means less blur but needs more light: in manual mode a camera may raise its gain, so the picture gets noisy rather than dark. The camera keeps the setting until `'auto'` or another value. From worker 4.36.0, `fps` and `targetResolution` apply to inference only and no longer choose a camera's mode: a camera source with either records at the camera's own size and rate, which takes more USB bandwidth, CPU and storage, unless `capture` says otherwise. Older workers ignore `capture`. Pipeline mode takes no cameras.
