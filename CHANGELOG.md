# Changelog

## [Unreleased]

## [4.13.0] - 2026-12-29

### Added

- **`process()` takes `capture: { width, height, fps, exposure }`** on a url source, the mode a `v4l2://` camera is opened in and its exposure (worker 4.36.0). **Behavior change in that worker:** `fps` and `targetResolution` on a camera apply to inference only and no longer choose its mode, so a camera source with either captures and records at the camera's own size and rate. Name the smaller mode in `capture` to keep it.
- `recordingQuality` (`RecordingQuality.STANDARD`, `HIGH`, `HIGHEST`) on the source parameters, sent only when set. Needs worker 4.36.0 or later.

### Changed

- A worker session's upload now sends `mediaCacheReencode` in its query, which instances read since eyepop-instance#726, and no longer warns that it has no effect. **Client impact:** an upload with `mediaCacheReencode: true` is now recorded encoded again.

## [4.12.1] - 2026-12-25

### Changed

- **`mediaCacheMotionOnly` is now `recordMotionOnly`**: it also governs dataset recordings. The old name is removed, not aliased. `recordMotionOnly: true` turns re-encoding on by itself, so `mediaCacheReencode` can be left unset; only `mediaCacheReencode: false` with it is refused. The SDK no longer refuses it, or a roll, for want of `motionDetect` on the source: the Pop's `defaults` may turn motion detection on, so the server checks that. **Client impact:** rename the member. Needs a worker release that knows `recordMotionOnly`; an older server refuses it as unknown.

### Added

- `motionPreRoll` and `motionPostRoll` on the Pop's `SourceDefaults` and on `MotionDetectConfig`, beside the other motion detection parameters. A roll set on the source wins over `motionDetect`, which wins over the Pop's `defaults`. Needs a worker release that knows them at Pop level.

## [4.12.0] - 2026-12-25

### Changed

- **The motion detection parameters say what they do and which way to turn them.** `MotionDetectConfig` and `SourceDefaults` carry doc comments for `motionDetect`, `motionSensitivity`, `motionThreshold`, `motionGap`, `motionGridX` and `motionGridY`, and the README says what `motionSensitivity` does: higher reacts to smaller changes, and a lower value such as 0.6 ignores rain or image noise at night. It defaults to 0.75 (eyepop-pipeline#541; was 0.5). The webpack example labels its radio group "Motion sensitivity". **Client impact:** documentation only; nothing is sent differently, and an unset parameter still takes the worker's default.

### Added
- **Frames around motion, and recording only around motion** (eyepop-pipeline#538): `mediaCacheMotionOnly`, `motionPreRoll` and `motionPostRoll` on the source params, each sent only when set. `motionPreRoll` and `motionPostRoll` confine inference to the frames around motion (eyepop-pipeline#538): with `motionDetect`, only frames from `motionPreRoll` seconds before motion began (0 to 60 s, the server default is 0.5) to `motionPostRoll` seconds after motion is over (the motion gap, `motionGap`, after the last movement; 0 to 60 s, the server default is 0) go to inference, and every frame passes until motion detection first decides. `mediaCacheMotionOnly: true` records exactly those spans (whole frames, before the roi), and an idle camera writes no segments. It needs `motionDetect`, `mediaCacheReencode: true` and a source that records (`mediaCacheSeconds` or `dataset`); the rolls need `motionDetect`, not `mediaCacheMotionOnly`; a group takes none of them, `mediaCacheMotionOnly: false` included. Each mistake rejects with `PipelineCommandError` `invalid_request` before anything is sent. A worker session sends the members for a url or an asset and, for an upload, ignores them without checking them, with a one-time warning (its upload routes take none, as with `mediaCacheReencode`). Needs a worker with eyepop-pipeline#539 and the matching eyepop-instance change; an older server refuses the members as unknown. **Client impact:** additive; nothing is sent unless a member is set. With `motionDetect` and neither roll set, a worker with eyepop-pipeline#539 applies the server defaults: inference also gets the 0.5 s before each motion, which arrive as a burst when motion begins, with timestamps earlier than `motion_begin`, and where inference ends after motion is unchanged. `motionDetect` already ran inference only while there was motion, so such a source gets more frames than before, not fewer.

## [4.11.0] - 2026-12-23

### Added
- **A dataset recording names its camera or stream** (eyepop-instance#915, eyepop-worker 4.34.37). `DatasetRecording` takes `streamId`, a stable id the caller picks for a camera or stream across runs, and `streamName`, its display name, only together with `streamId`. The recorded chunks carry `streamId` as the Dataset API's `source_metadata.stream_id`, so `listDatasetSources` and the dataset's sources view group the runs of one camera as one stream. Each is at most 255 characters (`DATASET_MAX_STREAM_CHARS`, counted in Unicode code points) without control characters; an empty or `null` one is unset and not sent. A bad value, a `streamName` without a `streamId`, and a member `dataset` does not take reject with `PipelineCommandError` `invalid_request` before anything is sent, as a bad `popName` does. Both are sent wherever `dataset` is: pipeline mode's `setSource` (sources and groups), and a worker session's source body (url, media stream, `loadFromGroup`) and `dataset` JSON part (`upload`, `uploadGroup`, `uploadStreamGroup`). **Client impact:** additive; a `dataset` without them is sent as before. Needs eyepop-worker 4.34.37 or later: an older pipeline API or instance decodes `dataset` strictly and refuses a source carrying either with `PipelineCommandError` `invalid_request`.

## [4.10.0] - 2026-12-23

### Added
- **A dataset's recorded sources and their timelines** (Dataset API, next release after 0.97.0). `DataEndpoint.listDatasetSources(datasetUuid, groupBy?, version?)` lists a dataset version's recorded streams (`SourceGrouping.stream`, the default) or sources (`SourceGrouping.source`) with their counts and the time they cover. `getDatasetTimeline(datasetUuid, { stream_id | source_id, from_ns, to_ns, clock, max_gap_ns, limit })` lays one stream's or source's chunks along one clock as spans, gaps, overlapped chunks and stills. `getDatasetTimelinePlaylist` answers the same timeline as an HLS VOD playlist, and `datasetTimelinePlaylistUrl` its absolute URL for a player such as hls.js, which sends the bearer token on the playlist and on every segment (`TimelineSegmentUrls.proxy`, the default) or plays Cloud Storage URLs signed for 10 minutes (`TimelineSegmentUrls.signed`). **Client impact:** additive; needs a Dataset API with these routes.
- `listAssets` takes a tenth argument, `AssetSourceFilter`: `stream_id`, `source_id`, `captured_at_from_ns`, `captured_at_to_ns` and `tags` (`include_tag`), which the Dataset API filters assets by. `Asset` has `source_metadata` (`AssetSourceMetadata`), as the Dataset API answers it.

### Changed
- Examples: `examples/data/create_dataset_and_preview.ts` and `create_dataset_and_train.ts` auto-annotate with `eyepop.grounding-dino.detect:latest`. They used `grounding_dino_base`, which the Dataset API has retired.
- CI: the publish workflow and `release-it` refuse a release tag or workspace version of 5.0.0 or later. Version 5 and later come from [eyepop-sdk](https://github.com/eyepop-ai/eyepop-sdk).
- Tests: the SDK Integration workflow and `scripts/session-smoke.mjs` default second-step pop (formerly the CPU slot) is `tests/fixtures/pops/grounding-dino-detect-person.json` (`eyepop.grounding-dino.detect:latest`, prompt `person`) instead of the ModelLess `eyepop.localize-objects:latest`, which is served by the retiring component-api (VREE-371). That step now asserts at least 1 `person` at confidence 0.3 or more. Docs and examples use `eyepop.grounding-dino.detect:latest` and `eyepop.vlm.image:latest` in place of `eyepop.localize-objects` and `eyepop.image-contents`.
- Tests: the smoke scenarios `cpu-direct`, `cpu-then-gpu-upgrade` and `gpu-then-cpu-downgrade` are renamed `second-pop-direct`, `pop-change-second-gpu-second` and `pop-change-gpu-second`, and the `--cpu-*` flags and `EYEPOP_SMOKE_CPU_*` variables of `scripts/session-smoke.mjs` are now `--second-*` and `EYEPOP_SMOKE_SECOND_*`. CPU worker-session and CPU-to-GPU upgrade coverage is removed: it only existed for the ModelLess `eyepop.localize-objects` pop served by component-api, and no CPU ModelLess model remains, so both steps now run on GPU and the scenarios only cover a reconnect or pop change between two pops.

## [4.9.1] - 2026-12-18

### Changed
- **An `assetUuid` source with `dataset` is refused in the client** (OPA-86, eyepop-instance#890): `process({ source: { assetUuid }, dataset })` now rejects with `PipelineCommandError` `invalid_request` ("dataset cannot record an asset source: its media is a Dataset API asset already") before anything is sent, instead of recording nothing; the pipeline API and the instance refuse it with `invalid_request` now too. **Client impact:** a call that passes `dataset` with an `assetUuid` source must drop it; an `assetUuid` source without `dataset` is unchanged.
- Tests: the worker connect tests use `eyepop.image-contents:latest` instead of the retired `eyepop.vlm.preview`.
- Docs: a cloud worker session refuses a source with `dataset`, `uploadGroup` and `uploadStreamGroup` included, with `PipelineCommandError` `dataset_not_configured`; in the cloud record through pipeline mode. A worker session records a group only on an on-premise instance started with dataset recording on (`eyepop instance init --dataset-recording on`), with eyepop-worker 4.34.25 or later (AIW-231).

## [4.9.0] - 2026-12-17

### Added
- **Image groups record into a Dataset API dataset** (AIW-231; eyepop-worker v4.34.22, eyepop-instance AIW-227). `uploadGroup`, `uploadStreamGroup` and `loadFromGroup` take `dataset` and `mediaCacheSeconds` and no longer reject them with `PipelineCommandError` `invalid_request` before anything is sent. A recorded group is one asset per image, `<mediaId>/<i>`, tagged `group_index:<i>` and `group_size:<n>`; a group of one is a single image. Pipeline mode sends them on the group's `setSource`; a worker session's `loadFromGroup` sends them in the `GROUP` source's body, and `uploadGroup` and `uploadStreamGroup` send `mediaCacheSeconds` in the query beside the `dataset` JSON part (`mediaCacheReencode` is not sent for an upload, and warns once). `mediaCacheSeconds` below 600 with `dataset`, a bad `uuid` or `popName`, and `motionDetect` on a group still reject before the request. **Client impact:** additive. Pipeline mode and a worker session's `loadFromGroup` need eyepop-worker v4.34.22 or later; `uploadGroup` and `uploadStreamGroup` with `dataset` on a session need 4.34.25 or later. An older server refuses `dataset` on a group itself, as a `PipelineCommandError` `invalid_request`.

### Fixed
- `process({ path, dataset, ... })` without `source` throws an error that names `source` (#316). The object was taken as the deprecated V1 `process(source, params)` call, and every `ProcessParams` member was dropped without a sign: nothing was recorded and `mediaId` was undefined. The V1 call with a source alone, or with component params, is unchanged.

## [4.8.0] - 2026-12-16

### Added
- **Recording a source into a Dataset API dataset** (AIW-236; eyepop-instance spec 029, AIW-229). `ProcessParams.dataset` (`DatasetRecording`: `uuid`, `annotate`, `popName`) records the source into a dataset: its recording becomes the dataset's assets and, with `annotate` (the server's default), its predictions their annotations, labelled `pop:<popName>`. The source records to the media cache for 3600 s unless `mediaCacheSeconds` says otherwise, and the job's `mediaId` names the recording. Pipeline mode sends it on the pipeline API's `setSource`; a worker session, a relayed pipeline's included, sends the same shape on the instance's source, in the body of a url, asset or media stream source and as a `dataset` JSON part of an upload. `WorkerEndpoint.datasetStatus(mediaId)` reads how the upload is doing as a `DatasetRecordingStatus` (chunks by state, drops by reason, assets, bytes uploaded), from the pipeline API's `GET /api/v1/media/{mediaId}/dataset` or the instance's `GET /media/{mediaId}/dataset`; a refusal throws `MediaReadError`, `dataset_recording_not_found` for a recording without a dataset. A group rejects `dataset` with `PipelineCommandError` `invalid_request` before anything is sent, as do `mediaCacheSeconds` below 600, a `uuid` that is not one, and a `popName` outside the Dataset API's grammar or over 128 bytes. A server that cannot honour it rejects the job with `PipelineCommandError` `dataset_not_configured`, `dataset_refused` or `dataset_unavailable`, and its own `invalid_request` for a source with `dataset` with `PipelineCommandError` `invalid_request`, in either mode. Needs eyepop-worker 4.34.16 or later in pipeline mode, and an instance with AIW-229 on a worker session; an older server refuses `dataset`.

## [4.7.2] - 2026-12-11

### Fixed
- `uploadAsset` and `importAsset` percent-encode `external_id` in the query string (#312). A file name with `&`, `#`, `+` or `%`, such as `tree #2 & leaves+fruit.jpg`, was cut short or altered. If you worked around this by passing `encodeURIComponent(name)`, drop it: the SDK now encodes the value, and an encoded value would be encoded twice.
- `updateDatasetAutoAnnotate`, `addAssetAnnotation`, `updateAssetAnnotationApproval`, `previewAutoAnnotateAsset` and `updateAutoAnnotationStatus` percent-encode `auto_annotate`, as `listDatasetAutoAnnotates` does since the fix below.

## [4.7.1] - 2026-12-10

### Added
- `TrackingComponent.tracker` (`Tracker.DEEPSORT` or `Tracker.BOTSORT`) picks the worker's tracker, and the BoT-SORT tracker's settings: `trackHighThreshold`, `trackLowThreshold`, `newTrackThreshold`, `matchThreshold`, `secondMatchThreshold`, `unconfirmedMatchThreshold`, `fuseFirstAssociate`, `useEmbeddings`, `proximityThreshold`, `appearanceThreshold`, `unconfirmedEmbeddingScale` and `outputUnconfirmed` (eyepop-instance#833, eyepop-pipeline#424). `reidModel`, `reidModelUuid`, `maxAgeSeconds` and `agnostic` are shared. Unset, the tracker is the one whose own settings the component sets, and deepsort when it sets neither's; the worker refuses a Pop that sets the other tracker's settings. `validatePop` rejects an unknown tracker before anything is sent. Needs eyepop-worker 4.34.4 or later (eyepop-instance#833, eyepop-pipeline#424); an older worker refuses a Pop that sets any of these.

### Fixed
- `listDatasetAutoAnnotates` percent-encodes `auto_annotate` and `source` in the query string. A source with a `+`, such as `<ability>+<pipeline version>`, reached the server as a space and never matched, so the list came back empty for a source that was registered.
- **The auto-annotate job docs name the model alias as the API takes it**: `eyepop.person:latest`, not `eyepop/person:latest`, which the Dataset API refuses with `422`.

## [4.7.0] - 2026-12-08

### Added
- **Auto-annotate jobs on the data endpoint** (VREE-365): `createAutoAnnotateJob`, `listAutoAnnotateJobs`, `getAutoAnnotateJob`, `listAutoAnnotateJobItems`, `stopAutoAnnotateJob`, `resumeAutoAnnotateJob`, `deleteAutoAnnotateJob` and `waitForAutoAnnotateJob`, with the types `AutoAnnotateJobCreate`, `AutoAnnotateJobFilter`, `AutoAnnotateJobSort`, `AutoAnnotateJob`, `AutoAnnotateJobItem`, `Page<T>`, the enums `AutoAnnotateJobStatus`, `AutoAnnotateJobStopReason`, `AutoAnnotateJobItemStatus` and `AutoAnnotateJobTimeoutError`. Needs a Dataset API with auto-annotate jobs. A job's `annotation_source` is the `source` of the annotations it writes. See the data endpoint README and `examples/data/auto_annotate_job.ts`.
- **`DataApiError`**: a data call answered with a non-2xx status throws it, with `status`, `code` (the API's `detail.code`, e.g. `token_validity_too_short`) and `detail`. It is an `Error` with the same message as before, so code matching the message keeps working.
- **`include_sources` on `getAsset`**, after `top_k`, as on `listAssets`: only annotations with these sources, e.g. a job's `annotation_source`.
- **`auto_annotate_job_modified` change events**, with `ChangeEvent.auto_annotate_job_uuid`, reach account and dataset event handlers.

### Deprecated
- `autoAnnotateDatasetVersion` warns once: use `createAutoAnnotateJob`.

### Fixed
- `removeDatasetEventHandler` removed nothing while the dataset had other handlers: the handler kept receiving events.

## [4.6.0] - 2026-12-07

### Fixed
- **Breaking (behaviour, set by the worker):** a live stream upload is paced to its timestamps only when it says `paced` (AIW-201; eyepop-pipeline#507, eyepop-instance#856). The default changes with eyepop-worker 4.34.0, whatever SDK version the client runs: a recording sent as a live stream without `paced: true` plays as fast as it uploads there. This release adds `paced` so such a client can ask for it. Needs eyepop-worker 4.34.0 or later; an older worker paces every live upload unless it says `realTime`. A `stream` source takes `paced: true`, which needs `live: true`; `paced` and `realTime` set to the same value (both `true` or both `false`) contradict each other, since `realTime` is the opposite of `paced`. Either is refused with `PipelineCommandError` `invalid_request` before anything is sent, in both modes. Before, the pipeline paced every live upload unless it said `realTime`, so a camera stream kept every sender stall as latency for good. Client impact: a `stream` uploaded with `live: true` is no longer paced unless it also says `paced: true`; set it for a recorded file sent as live, which unpaced plays as fast as it uploads. Pipeline mode sends `"paced": true` for a paced live upload and `"realTime": true` for an unpaced one, never both; a pipeline API that refuses `paced` (`unknown field "paced"`, it predates eyepop-pipeline#507 and paces every live upload) gets the upload again without it, every later one of the endpoint too, and a warning is logged once. In local mode against an on-premise instance, a worker session's live `stream` upload now sends `isLive=true`, and `paced=true` when paced; before, a worker session dropped `live` with a warning, so the upload was not live at all. A live video now goes up streamed beside a prepared source, as a `videoMode: STREAM` video does, and its result stream waits up to 5 s for that upload's outcome when it ends, so an upload that failed is not reported as a normal end. An instance from before eyepop-instance#856 ignores `paced` and paces every live upload.

### Deprecated
- `StreamSource.realTime`: a live upload is unpaced by default now. `realTime: true` is the same as leaving `paced` unset; `realTime: false` on a live upload is the same as `paced: true`.

## [4.5.0] - 2026-12-02

### Added
- `TrackingComponent.predictionHorizonSeconds` (eyepop-instance#830, eyepop-pipeline#494): how long a track the detector lost keeps moving as it last moved; after it the track stands until it is matched again or `maxAgeSeconds` ends it. Unset keeps the worker's default, 0.5 s. `validatePop` rejects a negative or non-finite value before anything is sent. Needs eyepop-worker 4.32.0 or later (eyepop-instance#830, eyepop-pipeline#494); an older worker refuses a Pop that sets it.

## [4.4.0] - 2026-12-02

### Added
- Live and real-time stream uploads (eyepop-pipeline#480). A `stream` source takes `live: true`, a live upload that runs until it is stopped, and `realTime: true`, a live upload sent as it is captured, such as a camera's MPEG-TS. Pipeline mode sends them as `"live": true` and `"realTime": true` with the upload's `setSource`; a real-time upload is then not paced to its timestamps again, so one sender stall no longer stays on the stream's latency for good (a 0.5 s stall left every later frame 0.5 s late). Both default to off. `realTime` without `live` rejects with `PipelineCommandError` `invalid_request` before anything is sent. `realTime` needs eyepop-worker 4.31.2 or later: an older pipeline API refuses the member (`invalid_request`, `unknown field "realTime"`), and the SDK sends that upload again without it, every later live upload of the endpoint too, and logs a warning once. A worker session sends neither and warns once.
- Source outputs (AIW-195; eyepop-instance spec 027). `ProcessParams.outputs` names where a source's results go beside its stream, as `SourceOutput`s (`webhook`, `mqtt`, `nats`, `stdout`, with `events`, `format`, `queue`, `batch {maxEvents, maxDelay}` and `retry {initialBackoff, maxBackoff, giveUpAfter}`), and `ProcessParams.events` filters the predictions the stream itself gets back (`prediction.made`, `prediction.tracked`, `prediction.selected`). Pipeline mode sends both with every `setSource`; a worker session sends them on url, asset, media stream and `loadFromGroup` sources, and an upload with either rejects before it is sent, since the instance's upload route takes neither. What the server refuses as written (made with tracked, a still source without `prediction.made`, in pipeline mode or relayed anything but a webhook and the four cloud events, a webhook without an http(s) url, a duplicate name, out of range `queue` or `batch`) rejects with `SourceOutputError` before any request; `validateSourceOutputs()` runs the same check. Needs eyepop-worker v4.26.2 or later.
- Relayed pipelines (AIW-195; eyepop-instance spec 026). `WorkerOptions.relay` makes a local mode endpoint start its pipeline on the on-premise instance with `POST /pipelines {pop, relay: true}`: the pop runs in the cloud under the instance's account and the predictions come back as a local pipeline's, in prediction version 4 (`PredictionVersion.V4`). It needs an instance without a fixed pop; a refusal rejects `connect()` with `RelayRefusedError`. `relay` in pipeline mode, against a cloud endpoint or without a pop throws `RelayConfigurationError` at construction.
- `Prediction.backlog`: `true` on a prediction of a relay's caught-up backlog.

### Changed
- A chunked upload in pipeline mode reads nothing of its stream before the pipeline API's `send`. Before, it started reading as soon as the `setSource` went out, and a refused source cancelled the caller's stream.

## [4.3.0] - 2026-11-24

### Added
- A source can be scaled down to a target resolution (AIW-195). `ProcessParams.targetResolution: { width, height }` is sent as `targetResolution` in session mode (URL, group and asset bodies, and a multipart part on uploads, which now go multipart when it is the only extra) and with `setSource` in pipeline mode. The worker scales the video, or a group's images, down to fit inside the box after `fps` and motion detection, keeping the aspect ratio and never scaling up. Each side must be a whole number from 64 to 16384: `validateTargetResolution()` throws before any request otherwise. Needs a worker with the matching eyepop-pipeline; an older one ignores it.

### Fixed
- An upload with `componentParams`, `roi`, `fps`, `camera` or `targetResolution` streams its file. It used to read the whole file into memory before the request started, so a long or open-ended stream did not start uploading until it ended; it now goes up as a streamed multipart body, as a group upload does.
- `fps` on a single upload reaches the worker. On its own it did not switch the upload to multipart and was dropped.

## [4.2.5] - 2026-11-23

### Added
- A source sets its own video chunking (VREE-352): `componentParams: [{componentId, values: {videoChunkLengthSeconds: 4, videoChunkOverlap: 0.25}}]` overrides the Pop component's `videoChunkLengthSeconds` and `videoChunkOverlap` for that source, under the same names. The overlap now takes effect in the worker: overlap x repeats the last x of each chunk at the start of the next, so about 1 / (1 - x) of the frames are processed and billed; a negative overlap leaves gaps. A length of 0 or less, or an overlap of 0.5 or more, is refused by the server (400). The params `video_chunk_length_ns` and `video_chunk_overlap` are deprecated in favour of the component attributes.

## [4.2.4] - 2026-11-23

### Fixed
- In local mode, stopping a pipeline asks the instance and takes its refusal quietly. `disconnect()` and `changePop()` send the DELETE, and an on-premise instance refuses one for its own pipeline, the one `eyepop instance init` set up, or a declared stream's, with `409` and `boot_pipeline` or `declared_stream`; that refusal is now logged at debug instead of `stopping pipeline failed, status 409 …` at info. 4.2.2 stopped asking in local mode on `disconnect()`, which also left running every pipeline the endpoint's own sessions had started on an instance that starts a pipeline per session; such a pipeline is stopped again.
- In local mode, `changePop()` on an instance in single-pipeline mode (`eyepop instance init`) rejects with `PipelineManagedError` (`error` `pop_fixed`). Such an instance answers a new session with its own pipeline and ignores the pop, so the pop never changed, while `changePop()` resolved and `pop()` reported the new pop. The endpoint stays on the instance's pipeline with its previous pop. The same pop, with its keys in another order, is no change and does not reject. An instance that starts a pipeline per session runs the new pop, as before.

## [4.2.3] - 2026-11-23

### Fixed
- Local mode reaches an on-premise instance again. `isLocalMode: true` (or `EYEPOP_LOCAL_MODE=true`) now defaults to a worker session on `http://127.0.0.1:8080`, which is what an instance serves; since pipeline mode became the default, local mode went to a local pipeline API on `127.0.0.1:9002` instead, which an instance does not run, and connecting failed unless the code also passed `isPipelineMode: false`. Local mode is still pipeline mode when the options say so: `isPipelineMode: true`, `EYEPOP_PIPELINE_MODE=true`, a `pipelineApiUrl`, or `EYEPOP_ENV=local`. Without local mode nothing changes.
- In pipeline mode, a `session` holding a login token, one that names no worker session (no `popId`, `baseUrl` or `pipelineId`), is exchanged at `POST /v1/auth/authenticate` as an `accessToken` is, for the account `accountId`, the session's `accountId` or `EYEPOP_ACCOUNT_UUID` names, or the user's default account when none does. It used to be sent to the pipeline API as is, and a login token claims no account, so the pipeline API billed none of its sockets. This is how the dashboard connects since 4.0.0 made pipeline mode the default. A session token that already carries an account, or a session handed over from a pipeline mode endpoint, is still used as is.

## [4.2.2] - 2026-11-23

### Fixed
- In local mode, `disconnect()` leaves an on-premise instance its own pipeline. It used to ask the instance to stop the pipeline `eyepop instance init` set up, which the instance refuses, and logged `stopping pipeline failed, status 409 … boot_pipeline` on every disconnect. A pipeline the endpoint started itself is still stopped, and cloud sessions are unchanged.

## [4.2.1] - 2026-11-20

### Fixed
- An API key is exchanged for the account `accountId` (or `EYEPOP_ACCOUNT_UUID`) names, as a login token is: the SDK sends it as `account_uuid` to `POST /v1/auth/authenticate`, as the Python SDK does. It used to exchange an API key without it, so in pipeline mode a key whose user has several accounts got a token that names none, and the pipeline API refused `mediaCacheSeconds` and `mediaCacheReencode` with `invalid_request` ("the token names none"). An `accountId` the key may not use is now refused by the compute API (`403`) when the endpoint connects, where it used to be ignored.

## [4.2.0] - 2026-11-19

### Added
- `mediaCacheSeconds` and `mediaCacheReencode` on a job (`ProcessParams`), on a worker session and in pipeline mode alike (eyepop-instance spec 024): the source is recorded to the media cache and its last that many seconds are kept, re-encoded with a keyframe every 2 s with `mediaCacheReencode`. On a worker session an upload sends only `mediaCacheSeconds`: the session's upload routes do not take `mediaCacheReencode`, so it is not sent and the endpoint logs a warning, once, that it has no effect there (it applies to a url or an asset source). In pipeline mode a recording job's `mediaId` is set once its source starts: an opaque string to pass back unchanged to read the recording. The pipeline API refuses the options without a media cache, for a token that names no account, and for a group; a pipeline API before eyepop-worker v4.20.6 refuses them always.
- `warnings` on a job (`ResultStream`) in pipeline mode: the pipeline API's `warning` messages about its source, in order, each a `PipelineWarning` with its `message` and its `info` (`code`, `level` and details). Each is also logged as a warning. The pipeline API sends one when a source that records goes more than 10 s without a keyframe (`media_cache_gop_too_long`, with `gap_ms` and `threshold_ms`); the source runs on, and `mediaCacheReencode` avoids it. The SDK used to drop these messages.
- Reads of a recording by its `mediaId` (eyepop-instance spec 025, AIW-187): `WorkerEndpoint.mediaRange(mediaId)` answers `{ startNs, endNs }`, the first and last nanosecond the media cache holds; `mediaFrame(mediaId, timestampNs, { bbox, maxWidth, maxHeight, png, waitMs, deadlineMs, signal })` answers the frame at a prediction's timestamp as a `Uint8Array`, JPEG or PNG, optionally cropped to a box in the frame's pixels and fit to a size; `mediaClip(mediaId, startNs, endNs, { mode, waitMs, deadlineMs, signal })` answers `{ stream, startNs, endNs, milliComputeUnits }`, an MP4 `ReadableStream<Uint8Array>` and its real bounds, `mode` `exact` (re-encoded to the bounds, the default) or `keyframe` (copied from the keyframe at or before the start). In pipeline mode they read `GET {pipeline API}/api/v1/media/{mediaId}/range|frame|clip` under the socket's token; on a worker session `GET {session}/media/{mediaId}/...` on the session's instance. Timestamps are nanoseconds, a safe-integer `number` or a `bigint`. A clip's `milliComputeUnits` is the pipeline API's `X-Milli-Compute-Units` response header. A `425 media_not_yet_available`, and a `503` `overloaded` from the pipeline API (reads pass the same limiter as sockets), is asked again after its `Retry-After` until `deadlineMs` (30 s by default; 0 never asks again); a `401` authenticates again once, on a compute session by resolving the session again for a fresh session token; every other refusal throws the new `MediaReadError` (`status`, `error`, `reason`, `serverMessage`, `retryAfterMs`, and `cause` when the refusal's body could not be read). Needs eyepop-instance with spec 025 (#723 to #725).
- `mediaFrame(prediction, object?, options?)` on a job (`ResultStream`): the frame the prediction was made on, read at its `timestamp` and cropped to the object's box (source pixels, rounded out to whole pixels and clipped to the source). It throws the new `PredictionFrameError` (`reason` `no_media_id` or `no_timestamp`) when the job has no `mediaId` or the prediction no `timestamp`. **Breaking** for code that implements `ResultStream` itself: the interface now requires `mediaFrame`; the SDK's own jobs have it.
- On a worker session a recording job's `mediaId` is set from the instance's `recording` event, the first line of the source's result stream (`v2.…`), and the pipeline's `warning` events are kept on the job's `warnings` and logged, as in pipeline mode. A worker session used to drop both.

## [4.1.1] - 2026-11-19

### Fixed
- On a worker session, a source error the pipeline reports as `{"event": "error", "source_id", "message"}` now fails the job's iteration with `Error event for source <id>: <message>`, as an error of the instance's form `{"event": {"type": "error", ...}}` always did. The stream handed the pipeline's form to the event handler as a bare string, which has no `type`, so the error was dropped and the iteration ended as if the source had finished. Every event of that form now reaches the handler as a `StreamEvent` with `type`, `source_id`, `message` and the new `info`; types the SDK does not know, such as the `warning` of eyepop-worker v4.19.11, are still skipped. Pipeline mode was not affected (eyepop-instance#699).
- On a persistent worker session attached with `sessionUuid`, the endpoint now works on a pipeline the session's agent does not own: the first listed one whose id does not start with `agent-`, else the first listed one as before. compute-api lists a session's pipelines in no stable order, so on an agent-mode session `changePop()` could replace the pop of a declared stream's or a processor's pipeline.
- `changePop()` on a worker session that answers `409` rejects with `PipelineManagedError` (`status`, `pipelineId`, `sessionUuid`, and the worker's `error`, `reason` and `serverMessage`), whose message says the session's declaration (a declared stream or processor) manages the pipeline and to change the declaration instead; for `pop_fixed`, that the session fixes its pop. It used to reject with a plain `Error('Unexpected status 409: …')`. It is not retried. eyepop-instance answers this `409` for a declared stream's or a processor's pipeline from spec 021 PR 9 on.

## [4.1.0] - 2026-11-17

### Added
- An event classification task (VREE-347): `AutoAnnotateTask.event_classification`, for `InferRequest` and user-defined VLM abilities. It answers which prompts' events (an action, an activity, something that happens) take place in one video or video chunk, returned as `classes`, on `qwen3` only. The Dataset API refuses an event ability on `gpt_6_astra` or `gemini_4_argon`.
- A task takes optional `instructions` (VREE-347): `InferRequest`, `VlmAbilityCreate`, `VlmAbilityUpdate` and `VlmAbility` have `instructions`, the caller's own instructions for the task, added after the worker's. They refine what the model looks at, not the shape of the answer. `createVlmAbility` and `updateVlmAbility` throw `VlmAbilityModeError` before any request for instructions that are not 1 to `MAX_TASK_INSTRUCTIONS_LENGTH` (2000) characters (`invalid_instructions`), for instructions next to `text_prompt`, `transform_into` or `response_schema` (`task_excludes_free_form`), and, on a create, for instructions without a task (`instructions_without_task`). An update may change `instructions` alone. Needs eyepop-vlm with eyepop-vlm#512 and a Dataset API that stores them.

### Deprecated
- The worker session flow: `isPipelineMode: false` (or `EYEPOP_PIPELINE_MODE=false`), persistent and transient sessions, `sessionUuid`, `sessionName`, `pipelineImage`, `pipelineVersion`, `sessionReadyTimeoutSeconds`, `autoStart` and `stopJobs` and their environment variables. Use pipeline mode, the default.

## [4.0.0] - 2026-11-13

The first stable release of 4.0: `EyePop.workerEndpoint()` runs in pipeline mode by default. See 4.0.0-rc.1 for the breaking change, and rc.2 and rc.3 for the pipeline fixes.

### Fixed
- In a worker session, a streamed video upload now always goes up as an async upload beside a `prepareSource` result stream, whatever the client reports (AIW-163). Behind the session ingress, a response that starts before the request body ends cuts the rest of the upload, so a streamed video on one sync request lost everything after the first second. `HttpClient.isFullDuplex` is deprecated and no longer read. The React Native client sends a response-streaming request without a body over its socket.

## [4.0.0-rc.3] - 2026-11-13

### Fixed
- `EyePop.workerEndpoint({ auth: { session } })` with a login token session, one that names no worker session (no `popId`, `baseUrl` or `pipelineId`) and no `isPipelineMode`, now gets the pipeline mode default and follows `EYEPOP_PIPELINE_MODE`. It used to read the missing `isPipelineMode` as `false` and run a worker session. A session that names a worker session and does not say its mode is still a worker session.

## [4.0.0-rc.2] - 2026-11-13

### Added
- In pipeline mode, `motionDetect` (`MotionDetectConfig`: `motionDetect`, `motionSensitivity`, `motionThreshold`, `motionGap`, `motionGridX`, `motionGridY`) goes on the source's `setSource`, with the same names and meaning as on a worker session; a member left unset is not sent, so the pop's `defaults` apply (BUG-327). It needs a pipeline API of eyepop-worker v4.15.0 or later; an older one refuses the source with `PipelineCommandError` `invalid_request`.
- In pipeline mode, the `videoMode` of a `path`, `file` or `stream` source goes on its upload (AWSU-317). Unset, the pipeline API buffers a video upload, so an MP4 with its `moov` atom at the end plays; `VideoMode.STREAM` plays it as it arrives. Needs eyepop-worker v4.15.0 or later.

### Changed
- In pipeline mode, `uploadGroup`, `uploadStreamGroup` and `loadFromGroup` with `motionDetect` reject with `PipelineCommandError` `invalid_request` before anything is sent, as the pipeline API refuses a group with motion detection. They used to drop it with a warning.
- `motionDetect` and `videoMode` no longer log "is not sent to the pipeline API" in pipeline mode.

### Fixed
- In pipeline mode, a chunked upload whose source ended early (`end` with reason `error`) or whose job was cancelled while it was sending now sends its `uploaded` (with `member` for a group member). The pipeline API keeps a sending upload at the head of the socket's line until its `uploaded`, so every later chunked upload on that socket used to hang once the client had used its credit. An `error` the pipeline API answers to such a late `uploaded` is logged at debug and fails neither a job nor the socket.
- In pipeline mode, a chunked upload from a caller's stream that stops sending without closing no longer holds its job when the source ends or the job is cancelled: the SDK cancels the stream's pending read and sends `uploaded`. The job used to wait for the stream's next chunk, and so did every later chunked upload on the socket.

## [4.0.0-rc.1] - 2026-11-13

### Changed
- **Breaking:** `EyePop.workerEndpoint()` runs in pipeline mode by default. Set `isPipelineMode: false` or `EYEPOP_PIPELINE_MODE=false` for a worker session; `popId`, `sessionUuid`, `sessionName`, `pipelineImage`, `pipelineVersion` and their environment variables (`EYEPOP_POP_ID`, `EYEPOP_SESSION_UUID`, `EYEPOP_SESSION_NAME`, `EYEPOP_PIPELINE_IMAGE`, `EYEPOP_PIPELINE_VERSION`) are refused without it. The worker session flow is being phased out.
- **Breaking:** in a browser there is no environment, so every client defaults to pipeline mode; a browser client that uses a worker session or a `popId` must pass `isPipelineMode: false`.
- **Breaking:** `EYEPOP_PIPELINE_MODE` must be `true`, `yes`, `false` or `no` (any case), or empty; another value throws instead of reading as `false`.
- **Breaking:** a `session` handed to `workerEndpoint()` that does not say `isPipelineMode` is a worker session.
- **Breaking:** `EYEPOP_LOCAL_MODE=true` now means pipeline mode on `EYEPOP_URL` or `http://127.0.0.1:9002`, not a worker session on `http://127.0.0.1:8080`.
- **Breaking:** an unrecognised `EYEPOP_ENV` throws `no_pipeline_api_url` in pipeline mode; the SDK ignored the variable before.

### Added
- `EYEPOP_ENV=production` also picks the compute API that mints the token (`compute.eyepop.ai`), unless `eyepopUrl`, `EYEPOP_URL` or a `session` names one.
- `EYEPOP_ENV=production|local` picks the pipeline API (`pipeline.eyepop.ai`, `127.0.0.1:9002`), and the `pipelineApiUrl` option overrides it. Unset, the compute API names it as before.

## [3.27.1] - 2026-11-12

### Fixed
- `eyepop-render-2d`: a `RenderBox` with `showNestedClasses` no longer throws on an object whose `classes` have no `category`, such as a classifier's output on a crop. It used to throw `TypeError: Cannot read properties of undefined (reading 'localeCompare')` after drawing the class label, so the nested class labels, track id and confidence were missing (BUG-326). Classes without a category are drawn first.
- `RenderBox` no longer reorders the caller's prediction: it draws nested classes from a sorted copy, and no longer sorts `objects`, which it never drew from.

## [3.27.0] - 2026-11-10

### Added
- `VlmAbilityCreate.model` and `VlmAbilityUpdate.model` pick the model a user-defined VLM ability runs on: a `VlmModel`, `qwen3` (the Dataset API's default), `gpt_6_astra` or `gemini_4_argon`. `VlmAbility.model` reports it, `null` for an ability stored with a release that is none of them. `VLM_MODEL_WORKER_RELEASES` maps each model to its worker release (`qwen3_instruct`, `gpt-6-astra`, `gemini-4-argon`).
- `createVlmAbility` and `updateVlmAbility` throw a `VlmAbilityModelError` (with `reason`, a `VlmAbilityModelErrorReason`, and the faulty `fields`) before sending an unknown `model`, a `worker_release` that is none of the three releases (compared lowercase, with `_` as `-`), or a `model` and `worker_release` that disagree.
- `DEFAULT_VLM_MODEL` (`qwen3`), `normalizeWorkerRelease`, `modelForWorkerRelease` and `resolveWorkerRelease(model, workerRelease)` turn a worker release into its model and back, like the Python SDK's helpers. `modelForWorkerRelease` gives `qwen3` for an unset release and `null` for a release that is no model's.
- Every `DataEndpoint` call that returns a `VlmAbility` sets its `model`. When a Dataset API that predates `model` sends only `worker_release`, `model` is derived from the release (`qwen3` when it is unset). A model this SDK does not know reads as `null`.

### Deprecated
- `VlmAbilityCreate.worker_release`, `VlmAbilityUpdate.worker_release` and `VlmAbility.worker_release`; use `model`. `worker_release` is no longer required on create, is still sent when set, and logs a deprecation warning once per process. Until the next major release, a create or update with `model` also sends the model's `worker_release`, so it works against a Dataset API that still requires it. `InferRequest.worker_release` is unchanged.

## [3.26.0] - 2026-11-08

### Added
- User-defined VLM abilities can run an auto-label task, like an ad-hoc `InferRequest` (3.25.4). `VlmAbilityCreate`, `VlmAbilityUpdate` and `VlmAbility` have `task` (`AutoAnnotateTask.object_detection` or `image_classification`) and `prompts` (`AutoAnnotatePrompt[]`, `{label, prompt}`), with the same JSON shape as the Python SDK.
  - The Dataset API stores and runs the fields from eyepop-api-data#671 on; an older Dataset API ignores or refuses them.

### Changed
- `VlmAbilityCreate.text_prompt` and `transform_into` are optional. An ability is either free-form, with a non-empty `text_prompt` and optionally `transform_into` and `response_schema`, or a task, with `task` and a non-empty `prompts` and none of the other three. `createVlmAbility` throws a `VlmAbilityModeError` (with `reason`, a `VlmAbilityModeErrorReason`, and the faulty `fields`) before sending a create that mixes the two modes or sets neither, and `updateVlmAbility` throws one on an update that sets `task` or `prompts` together with `text_prompt`, `transform_into` or `response_schema`, or sets an empty `prompts`. Existing free-form creates are unchanged.

## [3.25.7] - 2026-11-06

### Fixed
- A login token (`oAuth2` or `accessToken`) is used as is again when the compute API cannot exchange it. Releases of compute-api before #498 refuse a user login at `POST /v1/auth/authenticate` with "API key authentication required for token refresh"; 3.25.5 and 3.25.6 raised that refusal as `401 AUTH_001`, so every browser and access-token sign-in failed against them.

## [3.25.6] - 2026-11-05

### Fixed
- `oAuth2: true` signs in at the Auth0 custom domains (`auth0.eyepop.ai`). The APIs only accept tokens issued there; the old `*.auth0.com` defaults made `connect()` fail with 401 AUTH_001.

### Changed
- The `oAuth2: true` default scope no longer asks for `admin:clouds`; it is `access:inference-api access:datasets`.

## [3.25.5] - 2026-11-05

### Added
- Compute units, informational only; the API that runs a call bills it.
  - In pipeline mode, a job's `milliComputeUnits` holds what its source's remote calls used so far, for example a VLM ability's calls to vlm-server. It is the running total from the pipeline API's periodic `usage` messages while the source runs, and its total from `end` once it ended. It stays `undefined` until the pipeline API reports any. A local model reports none.
  - `Prediction.compute_units` (whole units) and `Prediction.milli_compute_units` (prediction version 4) carry what one frame's remote calls used.
  - `InferAssetJob.milliComputeUnits` holds what vlm-server billed for an inference, 0 on a cache hit. It reads the response's `milli_compute_units`, falling back to the older `compute_units`.

### Changed
- A login token is exchanged at the compute API (`POST /v1/auth/authenticate`) before it is used, so the token the SDK sends carries the account the pipeline API requires (eyepop-instance ADR-0024, compute-api #498). This covers the `accessToken` option and the `oAuth2` browser login; an API key is exchanged as before, and `session` and local mode are not exchanged. The `accountId` option (`account_uuid`) names the account for a login with more than one. The exchanged token is cached until its `expires_in` less 60 seconds, and a 401 on a request or a pipeline mode socket exchanges again from the original credential and retries once. An `accessToken` that already carries the `https://ident.eyepop.ai/account-uuid` claim is used as it is without an exchange, and so is one the compute API refuses with "API key or user login required", so existing callers with an exchanged token keep working. Any other refusal is raised, including an expired or invalid login (`AUTH_001`, "Authentication failed"), 403, and 5xx. Calls that need a token at the same time share one exchange, and a 401 clears the token only if it is still the one that was refused.

## [3.25.4] - 2026-11-04

### Added
- `InferRequest.task` (`AutoAnnotateTask.object_detection` or `image_classification`) and `InferRequest.prompts` (`AutoAnnotatePrompt[]`, `{label, prompt}`) for vlm-server's auto-label tasks (eyepop-vlm v3.14.0 / server v2.8.0, AWSU-324).
  - The worker derives the prompt and output schema from the task, so `text_prompt`, `transform_into` and `response_schema` must stay unset. The server rejects them with 422.
  - Object detection returns `objects`, image classification `classes`, labeled with the prompts' labels. A task takes one image.
  - Worker releases that run tasks: `qwen3-instruct` (local Qwen), `gpt-6-astra` (OpenAI) and `gemini-4-argon` (Gemini on Vertex AI).
  - Leave `config.max_new_tokens` unset for a task to get the worker's default; the server's 200-token default for plain requests would cut off a detection answer.

### Changed
- In pipeline mode, an endpoint runs its jobs on up to 4 sockets (the `pipelineSockets` worker option, exported default `PIPELINE_SOCKETS`) instead of one. A socket's pipeline plays its sources one after another, so one socket of 704-pixel images ran `common-objects.large` at about 30 images per second on a T4 with the GPU about a third busy; 4 sockets ran about 89 with the GPU 98 percent busy (2026-10-29). A new socket opens only while every open one has a source, with the pop set on it, and each job goes on the socket with the fewest open sources, so jobs run one after another still use one socket. When the pipeline API refuses another socket, the job goes on an open one instead of waiting, and the endpoint asks again only 10 s later. A live source goes on an idle socket or a new one, which `pipelineSockets` does not count, and no other job is sent on a socket that has one, so images no longer queue behind a camera that never ends and a camera refused `overloaded` takes no other source down with its socket. `changePop` sets the pop on every open socket. Jobs still go out in submission order, but a job on a less busy socket may finish before an earlier one.

## [3.25.3] - 2026-10-30

### Fixed
- Selected predictions arrive on an endpoint that does not know its Pop: a persistent deployment attached by session UUID, or an on-premise instance in local mode without a pop. Every endpoint now asks for prediction version 3, where it used to ask for it only when the Pop it was given had a select forward and asked for version 2 otherwise. `DEFAULT_PREDICTION_VERSION` is `V3`.
- In pipeline mode, a source the pipeline API refuses `queue_full` goes again once another source on the socket ended, instead of rejecting its job. The socket holds at most 256 open sources and 32 MiB of uploads sent in one message (eyepop-instance `image-max-bytes`); with images of about 600 KiB, about 53 fit, so a batch of 500 images on one endpoint lost many of them to `queue_full` (seen with the Python SDK, 2026-10-29, which had the same behaviour). A refused source may now go after jobs submitted later. A `queue_full` refusal with none of the endpoint's other sources open on the socket still rejects the job, since no end would make room.

## [3.25.2] - 2026-10-30

### Changed
- **Breaking**: `Prediction.meshs` and `PredictedObject.meshs` are renamed `meshes`, matching the key the worker now sends; `RenderFace` draws face meshes from `meshes`.
- The local mode docs no longer pass a pop. An on-premise instance serves the pop chosen with `eyepop instance init` or `eyepop instance set`, and the endpoint runs on the instance's own pipeline and leaves it running on disconnect.

## [3.25.1] - 2026-10-23

### Fixed
- `uploadGroup` and `uploadStreamGroup` on a worker session no longer fail with `400 missing file part` (BUG-310, #239). They had failed this way since 3.17.0. The cause was that their file parts carried no `filename`, so the worker read them as form values rather than files. Each file part now carries `filename="blob"`, as the single-file `upload` and the Python SDK's `upload_group` do. Pipeline mode was not affected.
- `encodeMultipartFormData` escapes `"`, CR and LF in a part's `name` and `filename` as `%22`, `%0D` and `%0A`, as the HTML multipart/form-data encoding does, so a caller's value can't break the `Content-Disposition` header.

## [3.25.0] - 2026-10-21

### Added
- Pipeline mode (SDK-27, the Node side of SDK-24): `isPipelineMode: true` on `EyePop.workerEndpoint()`, or `EYEPOP_PIPELINE_MODE=true`, runs a worker endpoint's jobs on the pipeline API's socket (eyepop-instance spec 019) instead of a worker session. The endpoint is the same `WorkerEndpoint` with the same methods; only its backend differs. The compute API's `/v1/configs` names the pipeline API (`pipeline_api_url`). One socket per endpoint: the pop goes as `setPop`, each job as one `setSource` in submission order, uploads of known size up to 8 MiB in one message and others in chunks under the server's credit, groups as one `group` source, and a `mediaStream` as a WHIP ingress signalled with `whipIceServers`, `whipOffer` and `whipIce` on the socket. Node sends the token as `Authorization: Bearer`, a browser as the `eyepop.bearer.<jwt>` subprotocol; an API key never reaches the pipeline API. The README's "Pipeline Mode" section lists what the mode supports, and what it refuses or does not send yet (AWSU-317). `examples/node/pipeline_mode.ts` runs it.
- `WorkerEndpoint.backend()`, what runs the endpoint's jobs: a `SessionBackend` (a worker session, as before) or a `PipelineBackend` (the pipeline API), behind the `WorkerBackend` interface.
- `WorkerSession.isPipelineMode`: a session from a pipeline mode endpoint says so, and `EyePop.workerEndpoint({ session })` then runs in pipeline mode too, so a server can hand its pipeline mode session to a client (#237). An explicit `isPipelineMode` wins over the session, and the session over `EYEPOP_PIPELINE_MODE`. The session carries its token's real `validUntil`. A worker session's `isPipelineMode` is `false`.
- `PipelineSocketClosedError`, `PipelineCommandError` and `PipelineSourceError`.
- In pipeline mode, cancelling a job sends `stopSource` for its source (eyepop-instance spec 019 User Story 7, stop one source), so a cancelled live source stops on the pipeline instead of running until the socket closes. A pipeline API from before `stopSource` answers it `unknown_command`, which is logged at debug and changes nothing else.
- In pipeline mode, a WHIP source whose WebRTC connection fails ends its job with an error saying so, and sends `stopSource` for it, instead of waiting for predictions that never come. The ICE server urls the pipeline API returns and each ICE connection state are logged at debug.

### Changed
- `WorkerEndpoint` keeps the public methods and their checks and hands each job to its backend as a `WorkerWork`. The worker session code (the compute session, the transient pipeline, the pop config and how each job is started) moved into `SessionBackend` unchanged; the job classes in `worker/jobs.ts` are the session backend's and stay exported.
- A `path` source resolved in Node now carries its file's `size`.

## [3.24.0] - 2026-10-21 [YANKED]

Not published. The v3.24.0 tag was cut by mistake from the 3.23.0 tree before the release was merged; its npm publish was cancelled, so no package carries 3.24.0. Its changes ship in 3.25.0.

## [3.23.0] - 2026-10-12

### Added
- The `SELECT_CROP` and `SELECT_FULL` forward operators (AWSU-245), with `PopSelect`, `SelectMode` and the `select` member of `PopForwardOperator`. On a tracking component's forward they pick each track's most relevant detection and run the targets once on the past frame it was seen in: on a crop of it, or on that whole frame. `relevancyModel`, `minTrackLengthSeconds` and `intervalSeconds` decide what is relevant and when a selection is reported. `validatePop` checks the rules the worker applies (a `select` block for a select operator and only there, `crop` only on `SELECT_CROP` and without `maxItems`), and `popSelects` tells whether a Pop has a select forward.
- `Prediction.selected`, set on a selected prediction: the targets' results for one selection. It arrives late, carries the past frame's `timestamp`, and its object's `trackId` links it to that track's live predictions.
- `PredictionVersion.V3`, the prediction version that carries selected predictions. An endpoint asks for it whenever its Pop has a select forward and keeps asking for `V2` otherwise, so a worker that does not know `V3` is never sent it.
- `pop_demo --pop face-select`, one face per person track.
- `examples/webpack/src/track-demo.html`, a browser demo of selected predictions. Its Pop is always person, then tracking with re-identification, then a select forward to an ability typed into the page, which has no default; crop or whole frame, the relevancy model (by default `eyepop.person.face.short-range:latest`), the minimum track length and the interval are inputs too. The Pop they describe is shown read-only; Edit opens it for editing and Save parses, validates and applies it, keeping the editor open with the error above it when that fails. A saved Pop is used until an input changes. A webcam or a dropped video is the source; a still has no tracks to select from, so images are not taken. An observed-tracks table updates live. Each row is one track with its id, class, when it was first seen, its age and its state (active, out of view, ended, or too short for an ended track shorter than the minimum track length, which is listed last), all from the live predictions and their `track_events`. The selections and the ability's result come from the selected predictions, and a row flashes when one arrives. Selected predictions never move the video, which is stepped by the live ones alone.

### Fixed
- Every job now sends the endpoint's prediction version. The job classes accepted one but none passed it on, so every request asked for the default.
- `Renderer2d` skips a selected prediction rather than drawing a past frame's boxes over the current one, and `renderTrail` ignores an object older than its track's newest entry, which would otherwise have aged the whole trail.
- `renderTrail` drops expired tracks every ten seconds as intended. It never recorded when it last did, so once ten seconds of stream had passed it scanned every track on every draw.

## [3.22.0] - 2026-10-12

### Added

- `classes` on `InferenceComponent` (AWSU-310, inference component `classes` attribute): the class labels to restrict the component's predictions to, e.g. `{ type: PopComponentType.INFERENCE, ability: 'eyepop.common-objects:latest', classes: ['person', 'car'] }`. The worker drops every other class before `topK`. A label the ability does not have makes the Pop invalid.

## [3.21.0] - 2026-10-07

### Changed

- `EyePop.dataEndpoint()` reads the account from `EYEPOP_ACCOUNT_UUID`, the name every other EyePop tool uses. It used to read only `EYEPOP_ACCOUNT_ID`, so an environment set up for the CLI or the `eyepop-testing` fixtures gave the SDK no account.
- `examples/webpack/src/world-demo.html` takes a dropped file as a source, not only a webcam. Whenever no live stream holds the pipeline, the video preview is itself the drop target — an image or a video dropped on it (or chosen by clicking it) runs through the same Pop, the same overlay, the same measurements and the same 3D tab, with the intrinsics rederived from what the file reports as its resolution rather than what a camera did. Hand-typed calibration values survive that, since only values the page derived are recomputed. A dropped video is stepped by its own results rather than played at real time: the preview is seeked to each prediction's `seconds` and only then drawn, so the overlay always belongs to the frame under it and one prediction is held rather than all of them — a worker is rarely exactly as fast as the media it is reading, and a scene cloud is megabytes a frame. Changing the feature or the calibration runs the loaded file again, since a still has no next frame to pick a new Pop up on. The drop target is enabled only while a session is open, and says so otherwise: the Pop runs on the worker, and a drop that quietly opened a session would make Connect mean nothing.
- The demo's camera selector, Start and Stop are one control: a selector of the cameras found, named "Connect webcam", while nothing is streaming, and a "Disconnect webcam" button while something is. The two are never both meaningful, so only one is on the page at a time. Connect is likewise a toggle — it reads "Disconnect" once a session is open — and carries a spinner while either is in flight, since opening a session takes seconds and disables everything it unlocks.
- Both of the demo's views carry a fullscreen toggle, overlaid on the view itself rather than placed beside it — the control belongs to the picture, and in fullscreen there is nowhere else for it to be. The video preview letterboxes its media inside the screen with the overlay canvas pinned to that rectangle rather than to the screen, so the drawing stays on the picture instead of spilling onto the black beside it; the 3D view simply fills the screen, its renderer following the container it already watches, and takes focus so the arrow keys keep working. Escape and the browser's own chrome are handled, since they leave fullscreen without going through either button.
- The demo's feature switch offers three Pops rather than two. **Point cloud** is now a Pop with nothing in it but a `depthMap` naming `eyepop.depth.metric.large-landscape` and asking for `toWorld`: no detector runs, the map itself is back-projected, and the whole scene arrives as one cloud — which is also what reveals the map, so the video tab draws it as a turbo heatmap through `renderDepth`. **Person point cloud** is what "Point cloud" used to be, a hidden SAM2 encoder behind a person detector with a component finder splitting each mask, its `erode` exposed. **Hand distance** is unchanged. Erode applies to the person clouds alone — the other two have no mask to shrink. The 3D view's cloud capacity rises to 520,000 points so the large map's 924x518 grid arrives whole, and the measurements panel lists per-carrier point counts for the two cloud features, where there is no distance to report.
### Added
- `accountId` on `WorkerOptions` and `WorkerSession` (BUG-295), the option the data endpoint already takes, and read the same way: from `EYEPOP_ACCOUNT_UUID`, then the deprecated `EYEPOP_ACCOUNT_ID`. A worker endpoint sends it as `account_uuid` when it creates a compute session, and reuses a live session only when it belongs to that account. compute-api is about to refuse a session it cannot attribute to an account, with `400 VAL_001: account_uuid is required`, and a worker sends the raw API key, which does not always name one; until now the SDK gave a caller no way to name it. A session handed to another endpoint carries the account along, so the endpoint built from it creates its sessions under the same one. Unset sends nothing, as before.
- `ComputeApiError`, thrown when a compute-api request to list, fetch or create a session fails. It carries the HTTP `status` and compute-api's error `code` (for example `VAL_001` when no account can be derived for a new session), so a caller can branch on them instead of parsing the message, which is unchanged (BUG-295).
- `ComputeAccountMismatchError`: a session picked by `sessionUuid` that runs under another account than the configured `accountId` is refused rather than attached to, since it would be reported and billed against the wrong account. `session()` now reports the account the compute session runs under, as compute-api returns it (BUG-295).
- `rtspForceNonCompliantUrl` on a process request, for RTSP servers that only answer the pre-RFC-2326 SETUP URL. The worker builds the compliant URL by default, which is what a camera advertising an absolute control attribute needs - Axis does, and concatenating the two gives it a path with the address in twice, which it answers 404. Leave it unset unless a camera will not open without it: unset is not sent, so the worker decides.

### Deprecated
- `EYEPOP_ACCOUNT_ID`. It is still read when `EYEPOP_ACCOUNT_UUID` is unset, with a one-time `console.warn`.

### Fixed
- `EyePop.workerEndpoint()` fills its defaults into a copy of the options it is given, not into the caller's object. A caller who reused one options object kept the first endpoint's account (and every other default read from the environment) for every later endpoint.
- Name a real depth ability everywhere. The README examples and camera tests used `eyepop.depth.anything-3:latest`, which does not exist, and both `pop_demo` defaults used `eyepop.depth.large:latest`, which is not one of the four metric abilities and so would be accepted while silently producing no world coordinates. All of them now use `eyepop.depth.metric.small:latest`, and the READMEs name the full set — `eyepop.depth.metric.{small,small-landscape,large,large-landscape}`. The browser world demo keeps `-landscape`, which fits a webcam; the shipped example stills are portrait.

## [3.20.1] - 2026-09-10

### Added

- `response_schema` on the VLM ability types - `InferRequest`, `AutoPromptConfig`, `VlmAbilityCreate`, `VlmAbilityUpdate` and `VlmAbility`. Set it to constrain a VLM's output to a structured object matching the given Open API schema, which arrives parsed on each prediction's `details`. Typed as the exported `ResponseSchema`, an alias for `OpenAPIV3_1.SchemaObject` from `openapi-types` - a types-only dependency that adds nothing to the runtime bundle, mirroring the python SDK's use of `openapi-pydantic`'s `Schema` rather than leaving callers to hand-build an untyped object.
- Running Inference links out to the docs site's Sources and Options reference, which covers every source type and per-source option next to the Python SDK's equivalents.

### Fixed

- `Prediction.details` and `PredictedObject.details` are typed `Array<Record<string, any>>` rather than `Array<Map<string, any>>`, as are the `metrics`, `extra_params` and `auto_annotate_params` members of the dataset, model and evaluation types. All of them arrive through `JSON.parse`, which yields plain objects and never a `Map`, so the old declaration typechecked code that could only fail at runtime - `details[0].get('label')` compiled, and threw. Read them with index access instead.

### Removed

- `PopComponentType.TRACING`, the alias kept for pops serialized before 3.0.0. Nothing in the package referenced it. Use `TRACKING`.

## [3.20.0] - 2026-09-04

### Added

- World coordinates on predictions. `worldX`, `worldY` and `worldZ` (meters) now deserialise on key points, outline points and contour points, including cutouts - they are members of `Point2d`, so every carrier the worker enriches inherits them. Prediction v2 only, and a point the worker could not place carries none of the three rather than a zero or a NaN, so test for `undefined`. `Point3d.z` is untouched and independent: `z` is model-relative depth in whatever convention the model uses, `worldZ` is meters.
- `examples/node/pop_demo.ts --toWorld` adds world coordinates to any of its example pops, composed or flat: it names a depth ability and walks the component tree - nested `forward` targets included - opting in every component that can carry them. Hidden components are skipped, since their predictions never reach the response, while their targets are still walked. `--depthMapToWorld` asks for the scene cloud instead, or as well, and stands on its own: given neither a pop nor a model it builds the scene-only Pop rather than refusing for want of something to run. `--cameraHfovDegrees` or `--cameraIntrinsics`, with optional `--cameraRotation` and `--cameraTranslation`, supply the source calibration, and without one the demo says which guess the worker is falling back to. `--output` summarizes `world` payloads instead of dumping megabytes of base64, and reports how many points came back placed - which is what separates a calibration that worked from one that quietly did not. `--worldOut scene.ply` writes everything in the results that carries world coordinates to an ASCII PLY in meters - key points, outlines, contours with their cutouts, mask point clouds and the scene cloud alike, so a pop that produces no masks still has something to write. `cloudsOfPrediction()` finds the dense clouds only; the sparse carriers hold `worldX`/`worldY`/`worldZ` on the points themselves, and the demo walks those too, labelling each series by class and carrier and numbering a class that appears more than once. One colour per series, with the labels as header comments since a PLY has no notion of a series, and the points are joined by `element edge`: outlines and contours as closed rings in the order the worker emitted them, key points as skeletons through the renderer's own `POSE_CONNECTIONS`. A pair with an unplaced point in it is skipped rather than bridged, so a partially placed contour breaks where the hole is instead of drawing a line the geometry does not have. Viewers that ignore PLY edges show the points exactly as before. Points the worker could not place are dropped rather than written as the NaN a viewer reads as a corrupt vertex, and coordinates are rounded to a tenth of a millimeter, which halves the file and costs nothing a depth model could resolve. Open it in MeshLab, CloudCompare or Blender. There is still no node counterpart to the python `--visualize-world` plot: that one draws through `EyePopWorldPlot` in the SDK, and the node SDK has no world plotting API to draw through.
- `Mask.world`, the dense per-object point cloud, with `decodePointCloud()` and `cloudOfObject()` to read it: one xyz triple per mask pixel, indexed exactly like the bitmap. `PointCloud.at(i, j)` samples by mask pixel and `atSource(x, y)` by source coordinate, since the mask spans the object's bounding box. NaN is the wire's omission sentinel here and is preserved, unlike `decodeDepthMap()`, which rejects a malformed payload but has no NaN to keep.
- `Pop.depthMap` (`PopDepthMap`, with `ability` or `abilityUuid`) names the depth ability whose map the worker back-projects through, and `toWorld` on a component selects whose predictions get translated. `validatePop()` rejects a depth map naming neither or both, locally, rather than leaving it to come back as a 400.
- `PopDepthMap.toWorld` back-projects the map itself, so the results carry a point cloud of the whole scene rather than one per segmented object. It is also what reveals the map: without it the depth branch the Pop builds stays out of the response. It stands on its own - a Pop with nothing but a `depthMap` asking for `toWorld` is complete, no component has to opt in.
- `Depth.world`, the scene point cloud, read by `cloudOfDepth(depth, sourceWidth, sourceHeight)`. Same encoding as `Mask.world` but on the depth map's own grid, so `at(i, j)` lands on the index that pixel's value sits at in `Depth.values`. Both members ship: a NaN point says only that a pixel could not be placed, while the value at that index says why - `+Infinity` for sky, or a reading that is not a distance at all. `cloudsOfPrediction()` returns every cloud in one prediction, scene last.
- `Depth.semantic` says what a depth map's values mean: `canonical_metric`, `metric`, `relative` or `unknown`. Always present in prediction v2, so an absent member means a worker that predates the field rather than a map that declined to say. Only the two metric flavours can be back-projected.
- Camera calibration per source: a `camera` on `ProcessParams`, and in the Pop's `defaults`. `Camera` carries normalised intrinsics (`fx`, `fy`, `cx`, `cy` as fractions of the frame rather than pixels, so one calibration survives a resolution change) or an `hfovDegrees` shorthand, the OpenCV distortion coefficients, and a camera-to-world pose as a unit quaternion plus a translation in meters. Exactly one of `intrinsics` and `hfovDegrees` is required; both is rejected rather than resolved by precedence. `validateCamera()` runs before a source is submitted, so a bad calibration is an error locally rather than a 400 halfway through an upload. Without one the worker assumes a 60 degree field of view, which leaves lateral measurements exact and every distance along the optical axis wrong by however wrong that guess is.
- `examples/webpack/src/world-demo.html`, a browser demo of world coordinates end to end: webcam preview, camera selector, and a calibration panel, running 2d body points back-projected through `eyepop.depth.metric.small-landscape` and overlaying the distance in meters between each person's wrists, live, with a line joining them. The wrists stand in for the hands - the 2D body model has no hand point of its own. The Pop names a `depthMap` without `toWorld`, so the worker builds the depth branch and keeps it out of the response: on a live stream that is the difference between a few key points per frame and a megabyte of base64. Intrinsics are prefilled from the resolution the camera reports and an assumed field of view, using the same arithmetic the worker applies to the `hfovDegrees` shorthand, and the page says outright that they are computed rather than measured, since a browser never reports a focal length. `validateCamera()` runs before the stream starts, and a pose whose wrists were found but could not be placed is drawn dashed rather than dropped, so missing depth reads differently from a missing person. A feature switch above the calibration picks what the Pop runs: hand distance as described, or point cloud, which adds `eyepop.sam.small:latest` beside the body points and a component finder to split its mask, with the finder's `erode` exposed as an input. The mask is not drawn over the video in either mode - the 3D tab is where it becomes a cloud, alongside the skeletons. Switching applies through `changePop()`, so it works on a running pipeline rather than only before the stream starts. The page has two tabs: the video with that overlay, and a 3D view of the world coordinates themselves - three.js, with a Z-up axes helper, a ground grid at Z = 0 and orbit controls. The 3D tab draws every carrier the worker placed, not only the wrists: key points joined into skeletons through the renderer's `POSE_CONNECTIONS`, outlines and contours as closed rings, mask and scene clouds as points, one colour per series. Its buffers are preallocated and rewritten in place with the draw range moved rather than rebuilt per frame, since a new `BufferGeometry` every frame at 30fps is what turns a point cloud viewer into a garbage collector. Extrinsics are entered as yaw, tilt and height - a unit quaternion is not something to type by hand - with the quaternion actually sent shown beside them; left off, the coordinates come back in the camera's own frame, which the 3D tab states rather than leaving to be inferred. A pose does not change the measured distance, a rigid transform preserving distances, only where the points sit.
- `POSE_2D_CONNECTIONS`, `POSE_3D_CONNECTIONS`, `POSE_CONNECTIONS` and the `POSE_2D_CATEGORY` / `POSE_3D_CATEGORY` labels are exported from `@eyepop.ai/eyepop-render-2d`. They were module-private, so anyone drawing key points where the 2D renderer cannot reach - a 3D scene, a point cloud export, another canvas - had to copy the joint table, which is how two drawings of one skeleton come to disagree about where a wrist is. Joints are pairs of class labels rather than indices, so a model that emits its points in another order still draws correctly.

### Removed

- `examples/web`, the plain-script browser examples served straight off `python3 -m http.server`. They had gone stale against the SDK - `ingress.js` could not even connect, because `TransientPopId` is not one of the two names the webpack banner puts on `globalThis` and its member is `Transient` rather than `transient`, so Connect threw a `ReferenceError`. The webpack examples cover the same ground and are built against the local workspace, so they cannot drift from the SDK the same way. `upload` and `ingress` already existed there; `world-demo` is new.
## [3.19.1] - 2026-09-03

### Added

- Frame-level `depth` prediction member (`Depth` type) as produced by depth estimation abilities (e.g. `eyepop.depth.*`): base64 little-endian float32 map with the source frame's aspect ratio, sky pixels as `+Infinity`. `decodeDepthMap()` returns a `DepthMap` with typed values, finite min/max, and proportional source-coordinate sampling (`at()`, `isSky()`).
- `Render2d.renderDepth()`: turbo-colormap depth heatmap overlay (near = warm, far = cool, sky untouched by default), portable across node-canvas, browser, and react-native canvases.
- The `Mask` type is now exported from `@eyepop.ai/eyepop`.

### Fixed

- Compute session connection errors now preserve structured pipeline failure details from Compute API responses and sessions.
- Dataset event WebSocket failures now report the structured `EyePopDataWebSocketError` instead of rejecting with a raw browser event, and background reconnect failures no longer surface as unhandled promise rejections.
- Dataset event subscriptions are replayed after a reconnect; previously a reconnected session received only account-level events.
- The core package declares its direct `url-join` dependency, which previously reached the build only through workspace hoisting.
