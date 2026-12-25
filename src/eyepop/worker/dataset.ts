/**
 * Recording a source into a Dataset API dataset.
 *
 * A source may carry `dataset`: the server records it to the media cache and keeps it, with every prediction made on
 * it, for the dataset uploader to upload into the dataset. Pipeline mode sends it on the socket's `setSource`; a
 * worker session (a relayed pipeline's included) on the instance's source: the body of a url, asset or media stream
 * source, and a `dataset` JSON part of an upload. How such a recording is doing is read by its `mediaId`: at
 * `GET {pipeline API url}/api/v1/media/{mediaId}/dataset` in pipeline mode, `GET {session base url}/media/{mediaId}/dataset`
 * on a worker session.
 */

import type { ProcessParams } from './worker_types'

/** Record this source into a Dataset API dataset; see `ProcessParams.dataset`. */
export interface DatasetRecording {
    /** The dataset's uuid, with or without hyphens. */
    uuid: string
    /** Upload every prediction made on the source as an annotation of its assets. The server's default is `true`. */
    annotate?: boolean | null | undefined
    /**
     * The pop's name in the annotations' label, `pop:<popName>`: a letter or digit followed by letters, digits, `.`,
     * `_`, `+` and `-`, at most 128 bytes. Without it the label is a short hash of the pop, so the recordings of one
     * pop share a label.
     */
    popName?: string | null | undefined
    /**
     * A stable id the caller picks for a camera or stream, the same across runs: at most 255 characters, no control
     * characters. The recorded chunks carry it as the Dataset API's `source_metadata.stream_id`, so the dataset's
     * sources view groups the runs of one camera as one stream. Without it, or empty, each run is a stream of its own.
     */
    streamId?: string | null | undefined
    /**
     * The stream's display name in the dataset's sources view: at most 255 characters, no control characters. Only
     * together with `streamId`.
     */
    streamName?: string | null | undefined
}

/** The least `mediaCacheSeconds` a source with `dataset` may ask for; without one it records for 3600 s. */
export const DATASET_MIN_MEDIA_CACHE_SECONDS = 600
/** The longest `dataset.popName`, in bytes. */
export const DATASET_MAX_POP_NAME_BYTES = 128
/** The longest `dataset.streamId` and `dataset.streamName`, in characters. */
export const DATASET_MAX_STREAM_CHARS = 255

// The Dataset API's grammar for the tag of pop:<popName>, as the pipeline API checks it.
const POP_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/
// A control character, Unicode's Cc: C0, DEL and C1, which streamId and streamName may not hold.
const CONTROL = /\p{Cc}/u
// The forms of a uuid the pipeline API parses: hyphenated, bare hex, braced or as a urn.
const HYPHENATED = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}'
// Go's uuid.Parse takes the urn prefix in any case, and of the 38-character form checks only the uuid between its
// first and last character, which are braces in practice.
const UUID = new RegExp(`^(?:${HYPHENATED}|[uU][rR][nN]:[uU][uU][iI][dD]:${HYPHENATED}|.${HYPHENATED}.|[0-9a-fA-F]{32})$`)

/** Whose token uploads a dataset recording: the caller's (stored encrypted), or the uploader's own key on premise. */
export type DatasetCredential = 'caller' | 'uploader'

/** A dataset recording's chunks by state. */
export interface DatasetChunkCounts {
    /** Waiting to settle, to be uploaded or to be retried. */
    readonly pending: number
    /** Uploaded. */
    readonly done: number
    /** Never to be uploaded; `drops` says why. */
    readonly dropped: number
}

/**
 * How a dataset recording is doing, as the pipeline API answers `GET /api/v1/media/{mediaId}/dataset`: observed
 * state, what the pipeline API and the dataset uploader wrote last.
 */
export interface DatasetRecordingStatus {
    readonly mediaId: string
    /** The dataset's uuid in its hyphenated form, whichever form the source gave. */
    readonly datasetUuid: string
    readonly annotate: boolean
    /** The pop's name in the annotations' label: the source's `popName`, or the pop's short hash. */
    readonly popName: string
    /** Whose token uploads it. The token itself is never answered. */
    readonly credential: DatasetCredential
    /** When the source started, an RFC 3339 time. */
    readonly startedAt: string
    /** When the source ended or its socket closed; `null` while it runs. */
    readonly endedAt: string | null
    /**
     * The recording's heartbeat, refreshed every few minutes while it is open. An open recording whose heartbeat is
     * 15 minutes old lost its pipeline API, and the uploader counts it as ended.
     */
    readonly lastSeenAt: string
    /**
     * The media timestamp, in nanoseconds, up to which predictions are written; `null` before any are. A number holds
     * it exactly up to 2^53 ns, about 104 days of media; past that it is rounded, as the JSON is parsed.
     */
    readonly coveredNs: number | null
    /** Stretches whose predictions were lost before they were written; their chunks upload without them. */
    readonly lostFlushes: number
    /** The chunks by state. A chunk counts once the uploader finds its segment, so the newest are not counted yet. */
    readonly chunks: DatasetChunkCounts
    /**
     * The dropped chunks by reason: `media_expired`, `media_gap`, `dataset_refused`, `credential_expired`,
     * `credential_unreadable`. Empty while nothing is dropped.
     */
    readonly drops: Readonly<Record<string, number>>
    /** Done chunks that name the asset they created. */
    readonly assets: number
    /** Bytes of the done chunks. */
    readonly bytesUploaded: number
}

/** What a job is, for what `dataset` it can take. */
export interface DatasetTarget {
    /** The source is a Dataset API asset, which cannot record: `dataset` on it is refused. */
    readonly asset: boolean
}

/**
 * Why `dataset` cannot be sent as given, or `null` when it can: what the servers refuse as `invalid_request` in
 * every mode, `dataset` on an `assetUuid` source (its media is a Dataset API asset already), a uuid that does not parse, a bad `popName`, `streamId` or `streamName` (or a `streamName` without a `streamId`) and `mediaCacheSeconds` below 600. A group is not refused: pipeline mode and a session's
 * `loadFromGroup` record it from worker v4.34.22 on, a session's multipart `uploadGroup` and `uploadStreamGroup`
 * with `dataset` from worker 4.34.25 on (the instance takes `dataset` on a multipart group from then), and an
 * older server refuses it itself with `invalid_request`. A session records only on an on-premise instance started
 * with dataset recording on (`eyepop instance init --dataset-recording on`), which uploads with its own key; a cloud
 * session refuses any source with `dataset` as `dataset_not_configured`, so record through pipeline mode there.
 * What a server cannot honour otherwise, such as a cloud session's instance without dataset recording,
 * it answers itself.
 */
export function datasetProblem(dataset: DatasetRecording, mediaCacheSeconds: number | undefined, target: DatasetTarget): string | null {
    if (dataset === null || typeof dataset !== 'object' || Array.isArray(dataset)) {
        return 'dataset must be an object with a uuid'
    }
    for (const [member, value] of Object.entries(dataset)) {
        // a member whose value is undefined never reaches the server, as JSON.stringify drops it
        if (value !== undefined && !MEMBERS.includes(member)) {
            return `dataset has a member ${JSON.stringify(member)}; it takes uuid, annotate, popName, streamId and streamName`
        }
    }
    if (typeof dataset.uuid !== 'string' || !UUID.test(dataset.uuid)) {
        return `dataset.uuid ${JSON.stringify(dataset.uuid)} is not a uuid`
    }
    // null is unset, as the server decodes it
    if (dataset.annotate !== undefined && dataset.annotate !== null && typeof dataset.annotate !== 'boolean') {
        return 'dataset.annotate must be true or false'
    }
    if (dataset.popName !== undefined && dataset.popName !== null) {
        if (typeof dataset.popName !== 'string') {
            return 'dataset.popName must be a string'
        }
        if (new TextEncoder().encode(dataset.popName).length > DATASET_MAX_POP_NAME_BYTES) {
            return `dataset.popName is longer than ${DATASET_MAX_POP_NAME_BYTES} bytes`
        }
        if (dataset.popName !== '' && !POP_NAME.test(dataset.popName)) {
            return "dataset.popName must start with a letter or digit and hold only letters, digits, '.', '_', '+' and '-'"
        }
    }
    for (const member of ['streamId', 'streamName'] as const) {
        const problem = streamTextProblem(member, dataset[member])
        if (problem !== null) {
            return problem
        }
    }
    if (isSet(dataset.streamName) && !isSet(dataset.streamId)) {
        return 'dataset.streamName needs a dataset.streamId'
    }
    if (target.asset) {
        // the media is a Dataset API asset already; the pipeline API and the instance refuse it with invalid_request (eyepop-instance#890)
        return 'dataset cannot record an asset source: its media is a Dataset API asset already'
    }
    if (mediaCacheSeconds !== undefined && mediaCacheSeconds < DATASET_MIN_MEDIA_CACHE_SECONDS) {
        return `mediaCacheSeconds ${mediaCacheSeconds} is below the ${DATASET_MIN_MEDIA_CACHE_SECONDS} a source with dataset needs to upload its chunks`
    }
    return null
}

// The members dataset takes; any other is refused, as the servers decode it strictly.
const MEMBERS: readonly string[] = Object.freeze(['uuid', 'annotate', 'popName', 'streamId', 'streamName'])

// A string member that is sent: present and not empty. null and '' are unset.
function isSet(value: unknown): value is string {
    return typeof value === 'string' && value !== ''
}

function streamTextProblem(member: 'streamId' | 'streamName', value: unknown): string | null {
    if (value === undefined || value === null) {
        return null
    }
    if (typeof value !== 'string') {
        return `dataset.${member} must be a string`
    }
    // characters as code points, so a character outside the BMP counts once
    if (Array.from(value).length > DATASET_MAX_STREAM_CHARS) {
        return `dataset.${member} is longer than ${DATASET_MAX_STREAM_CHARS} characters`
    }
    if (CONTROL.test(value)) {
        return `dataset.${member} must not hold control characters`
    }
    return null
}

/** The codes a server refuses a dataset source with, beside `invalid_request`. */
const DATASET_REFUSALS = new Set(['dataset_refused', 'dataset_unavailable', 'dataset_not_configured'])

/**
 * The dataset refusal in an error body of an instance's source route, `{error, reason, message}`, or `null`: its
 * code, from `reason` or else `error`, and its message. `withInvalidRequest`, for a request that carried `dataset`,
 * also takes `invalid_request`, as pipeline mode answers it.
 */
export function datasetRefusalOf(text: string, withInvalidRequest: boolean = false): { code: string; message: string } | null {
    let body: unknown
    try {
        body = JSON.parse(text)
    } catch {
        return null
    }
    if (body === null || typeof body !== 'object') {
        return null
    }
    const fields = body as Record<string, unknown>
    const known = (value: unknown) => typeof value === 'string' && (DATASET_REFUSALS.has(value) || (withInvalidRequest && value === 'invalid_request'))
    const code = [fields['reason'], fields['error']].find(known) as string | undefined
    if (code === undefined) {
        return null
    }
    return { code, message: typeof fields['message'] === 'string' ? fields['message'] : '' }
}

/** `dataset` as a source sends it, in either mode: its members as given, an unset one left out. */
export function datasetMember(dataset: DatasetRecording): Record<string, unknown> {
    return {
        uuid: dataset.uuid,
        ...(dataset.annotate !== undefined && dataset.annotate !== null ? { annotate: dataset.annotate } : {}),
        ...(isSet(dataset.popName) ? { popName: dataset.popName } : {}),
        ...(isSet(dataset.streamId) ? { streamId: dataset.streamId } : {}),
        ...(isSet(dataset.streamId) && isSet(dataset.streamName) ? { streamName: dataset.streamName } : {}),
    }
}

/** The longest `motionPreRoll` and `motionPostRoll`, in seconds. */
export const MOTION_ROLL_MAX_SECONDS = 60

/**
 * Why the motion options cannot be sent as given, or `null` when they can: what every server refuses as
 * `invalid_request`. The pre-roll and the post-roll (counted from when motion is over), 0 to 60 s, confine inference
 * to the frames around motion and need `motionDetect` on; each is the source's own member, or else the one in its
 * `motionDetect`. `recordMotionOnly` records only those spans and needs `motionDetect` on and a source that records
 * (`mediaCacheSeconds` or `dataset`); it turns re-encoding on by itself, so only `mediaCacheReencode: false` is
 * refused with it. A group takes none of them, `recordMotionOnly: false` included.
 */
export function motionOnlyProblem(params: ProcessParams, group: boolean): string | null {
    // only an unset roll falls back: a null is sent as it is, so it is checked as it is
    const pre = params.motionPreRoll !== undefined ? params.motionPreRoll : params.motionDetect?.motionPreRoll
    const post = params.motionPostRoll !== undefined ? params.motionPostRoll : params.motionDetect?.motionPostRoll
    if (params.recordMotionOnly === undefined && pre === undefined && post === undefined) {
        return null
    }
    if (group) {
        return 'a group takes no recordMotionOnly, motionPreRoll or motionPostRoll: a group is still images'
    }
    for (const [name, value] of [['motionPreRoll', pre], ['motionPostRoll', post]] as const) {
        if (value !== undefined && !(typeof value === 'number' && value >= 0 && value <= MOTION_ROLL_MAX_SECONDS)) {
            return `${name} ${JSON.stringify(value)} is out of range: it is 0 to ${MOTION_ROLL_MAX_SECONDS} seconds`
        }
    }
    const motion = !!params.motionDetect && params.motionDetect.motionDetect !== false
    if ((pre !== undefined || post !== undefined) && !motion) {
        return 'motionPreRoll and motionPostRoll need motionDetect: they are the frames around motion'
    }
    if (params.recordMotionOnly !== true) {
        return null
    }
    if (!motion) {
        return 'recordMotionOnly needs motionDetect: it records around motion'
    }
    if (params.mediaCacheReencode === false) {
        return 'recordMotionOnly needs re-encoding: motion-only recording cannot be done with mediaCacheReencode: false, leave it unset'
    }
    if (params.mediaCacheSeconds === undefined && params.dataset === undefined) {
        return 'recordMotionOnly needs a source that records: set mediaCacheSeconds or dataset'
    }
    return null
}
