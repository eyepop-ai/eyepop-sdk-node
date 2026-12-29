import { PredictedObject, Prediction, Session } from '../types'
import type { MediaFrameOptions } from './media'
import { Area } from 'EyePop/data/data_types'
import { Camera, validateCamera } from '../camera'
import type { PredictionEventName, SourceOutput } from './outputs'
import type { DatasetRecording } from './dataset'

export enum PredictionVersion {
    V1 = 1,
    V2 = 2,
    /**
     * Adds selected predictions: a `select_crop` or `select_full` forward
     * reports each selection on a prediction of its own, `selected` set and
     * timed by the past frame it selected. Nothing else differs from V2.
     */
    V3 = 3,
    /**
     * Adds `milli_compute_units`. The version of a relayed pipeline (`WorkerOptions.relay`), which predicts in
     * version 4 only; an endpoint with `relay` asks for it on every source.
     */
    V4 = 4,
}

export const DEFAULT_PREDICTION_VERSION: PredictionVersion = PredictionVersion.V3

export interface WorkerSession extends Session {
    /**
     * @deprecated Pop ids are only retained for backwards compatibility.
     * Configure transient sessions with `WorkerOptions.pop`.
     */
    readonly popId: string
    /**
     * The account the compute session runs and is billed under. A worker endpoint
     * created from this session names it when it creates a compute session.
     */
    readonly accountId?: string | undefined
    readonly baseUrl: string | undefined
    /**
     * Transient sessions may not have a pipeline until the first source is processed.
     */
    readonly pipelineId: string | undefined
    /**
     * Whether this session's endpoint runs in pipeline mode, without a worker session. A worker
     * endpoint created from this session runs in pipeline mode too.
     */
    readonly isPipelineMode?: boolean | undefined

    authenticationHeaders(): any
}

export enum VideoMode {
    STREAM = 'stream',
    BUFFER = 'buffer',
}

/** How much of the frames a recording that is encoded again keeps; the server's default is standard. */
export enum RecordingQuality {
    STANDARD = 'standard',
    HIGH = 'high',
    HIGHEST = 'highest',
}

export interface FileSource {
    readonly file: File
    readonly videoMode?: VideoMode | undefined
}

export interface StreamSource {
    readonly stream: ReadableStream<Uint8Array> | Blob | BufferSource
    readonly mimeType: string
    readonly size?: number | undefined
    readonly videoMode?: VideoMode | undefined
    /**
     * A live upload: media that runs until it is stopped, such as a camera's MPEG-TS, rather than a file with an
     * end. The pipeline drops frames it cannot keep up with instead of falling behind, and does not pace it to its
     * timestamps unless it says `paced`: a stream sent as it is captured keeps no sender stall as latency
     * A worker session sends it as `isLive`.
     */
    readonly live?: boolean | undefined
    /**
     * A live upload the pipeline paces to its own timestamps: set it for a recording sent as live, which unpaced
     * plays as fast as it uploads. Off by default. Needs `live: true` when true, and cannot be set to the same value
     * as `realTime` (`realTime` is its opposite); either is refused with a `PipelineCommandError` `invalid_request` before anything is sent. In pipeline mode a
     * pipeline API older than the `paced` member refuses it, and the upload goes again without it (that API paces
     * it anyway); a worker session sends it as `paced`, and an instance older than the `paced` member ignores it
     * and paces every live upload.
     */
    readonly paced?: boolean | undefined
    /**
     * @deprecated A live upload is no longer paced unless it says `paced`. `realTime: true` is the same as
     * leaving `paced` unset; `realTime: false` on a live upload is the same as `paced: true`. Set together with
     * `paced` to the same value, it contradicts it and is refused. Needs `live: true` when true.
     */
    readonly realTime?: boolean | undefined
}

export interface PathSource {
    readonly path: string
    readonly mimeType?: string | undefined
    readonly videoMode?: VideoMode | undefined
}

export interface MediaStreamSource {
    readonly mediaStream: MediaStream
}

export interface UrlSource {
    readonly url: string
}

export interface AssetUuidSource {
    readonly assetUuid: string
}

export type Source = FileSource | StreamSource | PathSource | UrlSource | AssetUuidSource | MediaStreamSource

export interface ResultStream extends AsyncIterable<Prediction> {
    cancel(): void
    /**
     * What the stream's remote calls (a VLM ability's calls to vlm-server) used so far, in milli compute units:
     * a running total while it runs, its total once it ended. Undefined until reported, and where a backend does
     * not report it; a local model reports none. Informational: the called API bills its calls itself.
     */
    readonly milliComputeUnits?: number | undefined
    /**
     * The recording's id, on a stream whose source records to the media cache (`mediaCacheSeconds` or `dataset`): an opaque
     * string to pass back unchanged to the endpoint's `mediaRange`, `mediaFrame` and `mediaClip`. In pipeline mode
     * it comes with the source's start (`v1.`), on a worker session with the `recording` event that starts the
     * source's result stream (`v2.`). Undefined until then and for a source that does not
     * record.
     */
    readonly mediaId?: string | undefined
    /**
     * The warnings the pipeline sent about the stream's source, in order, in pipeline mode and on a worker session
     * alike; the source runs on. One comes when a source that records goes more than 10 s without a keyframe
     * (`info.code` `media_cache_gop_too_long`, with `gap_ms` and `threshold_ms`); `mediaCacheReencode` avoids it.
     * Each is also logged once as a warning.
     */
    readonly warnings?: readonly PipelineWarning[] | undefined
    /**
     * The frame `prediction` was made on, from the job's recording (its `mediaId`), as JPEG bytes (PNG with
     * `options.png`): the endpoint's `mediaFrame` at the prediction's `timestamp`, cropped to `object`'s box when
     * given. An object's `x`, `y`, `width` and `height` are in the prediction's source pixels, which are the recorded
     * frame's; the box is rounded out to whole pixels and clipped to the source. Throws `PredictionFrameError`
     * (`reason` `no_media_id` or `no_timestamp`) when the job has no `mediaId` or the prediction no `timestamp`, and
     * `MediaReadError` when the read is refused. Required: a `ResultStream` written outside the SDK must add it.
     */
    mediaFrame(prediction: Prediction, object?: PredictedObject, options?: MediaFrameOptions): Promise<Uint8Array>
}

/** A pipeline `warning` about a source: its text, and its `info` (a `code`, a `level` and details) when it has one. */
export interface PipelineWarning {
    readonly message: string
    readonly info?: Record<string, unknown>
}

// Pop definition types

export enum PopComponentType {
    FORWARD = 'forward',
    INFERENCE = 'inference',
    TRACKING = 'tracking',
    CONTOUR_FINDER = 'contour_finder',
    COMPONENT_FINDER = 'component_finder',
}

export enum ForwardOperatorType {
    FULL = 'full',
    CROP = 'crop',
    CROP_WITH_FULL_FALLBACK = 'crop_with_full_fallback',
    /**
     * `SELECT_CROP` and `SELECT_FULL` forward one past frame per track, the one
     * of its most relevant detection, and their targets' results arrive late as
     * selected predictions. Only a tracking component's forward can select.
     */
    SELECT_CROP = 'select_crop',
    SELECT_FULL = 'select_full',
}

export enum SelectMode {
    MOST_RELEVANT = 'most_relevant',
}

/**
 * How a `select_crop` or `select_full` forward picks one frame per track.
 *
 * `relevancyModel` (by alias) or `relevancyModelUuid` names an ability that
 * runs on every tracked object of every frame; a detection it finds nothing on
 * is never selected. Without one, relevance comes from the detection's box
 * alone.
 *
 * A track shorter than `minTrackLengthSeconds` is never selected. With
 * `intervalSeconds` the first selection comes that long after the track
 * starts, then at most one per interval and only when a more relevant
 * detection turned up; the track's end reports a final one if it improved
 * since. Without it, a track is selected once, when it ends.
 */
export interface PopSelect {
    mode?: SelectMode
    relevancyModelUuid?: string
    relevancyModel?: string
    minTrackLengthSeconds?: number
    intervalSeconds?: number
}

export interface PopCrop {
    maxItems?: number
    boxPadding?: number
    orientationTargetAngle?: number
}

export interface PopForwardOperator {
    type: ForwardOperatorType
    includeClasses?: string[]
    crop?: PopCrop
    select?: PopSelect
}

export function isSelectOperator(operator: PopForwardOperator | undefined): boolean {
    return operator?.type === ForwardOperatorType.SELECT_CROP || operator?.type === ForwardOperatorType.SELECT_FULL
}

export interface PopForward {
    operator?: PopForwardOperator
    targets: PopComponent[]
}
export interface BaseComponent {
    type: PopComponentType
    id?: number
    forward?: PopForward
    /**
     * Enrich this component's point based predictions with world coordinates,
     * back-projected through the Pop's `depthMap`.
     *
     * Declared here because the instance declares it on one shared component
     * type, but only a component that runs its own inference can honour it -
     * inference and tracking - since that is what gives it an id for the worker
     * to select on. Asking for it on a forward, contour finder or component
     * finder is rejected when the Pop is compiled. A contour finder's points do
     * get enriched, but they belong to the object that fed it, so the request
     * goes on the inference component upstream.
     *
     * Enrichment needs a *metric* depth ability. A `relative` map is accepted
     * and silently produces no world coordinates: its shift is unknown, so a
     * cloud recovered from it would be distorted rather than merely unscaled.
     */
    toWorld?: boolean
}

export interface ForwardComponent extends BaseComponent {}

export enum InferenceType {
    IMAGE_CLASSIFICATION = 'image_classification',
    OBJECT_DETECTION = 'object_detection',
    KEY_POINTS = 'key_points',
    OCR = 'ocr',
    MESH = 'mesh',
    FEATURE_VECTOR = 'feature_vector',
    SEMANTIC_SEGMENTATION = 'semantic_segmentation',
    SEGMENTATION = 'segmentation',
}

export interface InferenceComponent extends BaseComponent {
    inferenceTypes?: InferenceType[]
    hidden?: boolean
    modelUuid?: string
    model?: string
    abilityUuid?: string
    ability?: string
    categoryName?: string
    confidenceThreshold?: number
    topK?: number
    topKClasses?: number
    classes?: string[]
    targetFps?: string
    /**
     * For an ability that reasons over a span of video, the length of each chunk in seconds, above 0.
     * A source sets its own with the same key in its `ComponentParams` values.
     */
    videoChunkLengthSeconds?: number
    /**
     * The share of the chunk length the next chunk repeats, below 0.5; negative leaves that share out
     * between chunks. Repeated frames are processed, and billed, again: overlap x sends about
     * 1 / (1 - x) of the frames. A source sets its own with the same key in its `ComponentParams`
     * values. An out-of-range value is refused by the server.
     */
    videoChunkOverlap?: number
    params?: { [index: string]: any }
}

export enum MotionModel {
    RANDOM_WALK = 'random_walk',
    CONSTANT_VELOCITY = 'constant_velocity',
    CONSTANT_ACCELERATION = 'constant_acceleration',
}

export enum Tracker {
    DEEPSORT = 'deepsort',
    BOTSORT = 'botsort',
}

/**
 * Tracks the objects of the component it forwards from. `tracker` picks the
 * worker's tracker. Each tracker takes only its own settings, plus the shared
 * `reidModel`, `reidModelUuid`, `maxAgeSeconds` and `agnostic`; the worker
 * refuses a Pop that sets the other tracker's. Unset, the tracker is the one
 * whose own settings the component sets, and deepsort when it sets neither's.
 * The botsort settings are at the end.
 */
export interface TrackingComponent extends BaseComponent {
    tracker?: Tracker
    reidModelUuid?: string
    reidModel?: string
    maxAgeSeconds?: number
    /**
     * How long a track the detector lost keeps moving as it last moved; after
     * it the track stands until it is matched again or `maxAgeSeconds` ends
     * it. Unset keeps the worker's default, 0.5 s. Must not be negative.
     */
    predictionHorizonSeconds?: number
    iouThreshold?: number
    simThreshold?: number
    agnostic?: boolean
    processNoisePosition?: number
    processNoiseVelocity?: number
    processNoiseAcceleration?: number
    processNoiseScale?: number
    processNoiseAspectRatio?: number
    measurementNoiseCx?: number
    measurementNoiseCy?: number
    measurementNoiseArea?: number
    measurementNoiseAspectRatio?: number
    /** How the tracker expects an object to move; not a motion detection setting. */
    motionModel?: MotionModel
    downweightLowConfidenceDetections?: boolean
    classBeta?: number
    classGamma?: number
    classHysteresis?: boolean
    classHysteresisHighThreshold?: number
    classHysteresisLowThreshold?: number
    classHysteresisMinHoldFrames?: number
    classHysteresisAllowedClasses?: string[]
    // botsort only: thresholds on a detection's confidence or on a matching cost
    trackHighThreshold?: number
    trackLowThreshold?: number
    newTrackThreshold?: number
    matchThreshold?: number
    secondMatchThreshold?: number
    unconfirmedMatchThreshold?: number
    fuseFirstAssociate?: boolean
    useEmbeddings?: boolean
    proximityThreshold?: number
    appearanceThreshold?: number
    unconfirmedEmbeddingScale?: number
    outputUnconfirmed?: boolean
}

export enum ContourType {
    ALL_PIXELS = 'all_pixels',
    POLYGON = 'polygon',
    CONVEX_HULL = 'convex_hull',
    HOUGH_CIRCLES = 'hough_circles',
    CIRCLE = 'circle',
    TRIANGLE = 'triangle',
    RECTANGLE = 'rectangle',
}

export interface ContourFinderComponent extends BaseComponent {
    contourType: ContourType
    areaThreshold?: number
}

export interface ComponentFinderComponent extends BaseComponent {
    dilate?: number
    erode?: number
    keepSource?: boolean
    componentClassLabel?: string
}

export type PopComponent = ForwardComponent | InferenceComponent | TrackingComponent | ContourFinderComponent | ComponentFinderComponent

/**
 * The depth ability whose frame level map feeds world coordinates.
 *
 * `ability` names it by alias and `abilityUuid` by uuid; give exactly one. A
 * Pop has one depth map because the worker back-projects every prediction
 * through it, so a second depth source would have nowhere to go. Naming one
 * makes the converter build the depth branch itself and keep it out of the
 * response - the caller asked for coordinates, not for a megabyte of base64
 * depth per frame.
 *
 * `toWorld` back-projects the map itself, so the response carries a point cloud
 * of the whole scene rather than one per segmented object. It is also what
 * reveals the map: without it the injected branch stays out of the response
 * entirely. Read the result with cloudOfDepth().
 *
 * Use a *metric* depth ability. A `relative` one is accepted and yields no
 * world coordinates at all.
 */
export interface PopDepthMap {
    ability?: string
    abilityUuid?: string
    toWorld?: boolean
}

/**
 * Source level parameters a Pop applies to every source it processes, each
 * overridable per source.
 *
 * Merged per field against whatever a source supplies, so a source giving its
 * own roi but no camera keeps its roi and takes the default camera. Because the
 * camera merges as one field, a source declaring its own lens replaces a
 * defaulted one outright rather than mixing the two.
 */
export interface SourceDefaults {
    camera?: Camera
    roi?: Area
    fps?: string
    /**
     * Run the Pop only while something moves.
     */
    motionDetect?: boolean
    /**
     * How little of a grid cell has to change for it to count as moved, 0 to 1; higher reacts to smaller
     * changes (default 0.75). Lower it, for example to 0.6, to ignore changes all over the frame such as
     * rain or image noise at night.
     */
    motionSensitivity?: number
    /**
     * The share of all grid cells that must move for the scene to count as moving, 0 to 1 (default 0.01:
     * one cell of the default 10x10 grid). Raise it to ignore movement in a small part of the frame, or
     * leave that part out with a region of interest.
     */
    motionThreshold?: number
    /**
     * Whole seconds without motion before the motion counts as over, 1 to 60 (default 1). Raise it to keep
     * short pauses inside one motion.
     */
    motionGap?: number
    /**
     * Grid cells across, 8 to 32 (default 10). A finer grid catches smaller or more distant objects.
     */
    motionGridX?: number
    /**
     * Grid cells down, 8 to 32 (default 10). A finer grid catches smaller or more distant objects.
     */
    motionGridY?: number
    /**
     * Seconds before motion begins from which frames go to inference and, with `recordMotionOnly`, into the
     * recording, 0 to 60 (default 0.5). Needs motion detection.
     */
    motionPreRoll?: number
    /**
     * Seconds after motion is over (`motionGap` seconds after the last movement) through which frames still go to
     * inference and, with `recordMotionOnly`, into the recording, 0 to 60 (default 0). Needs motion detection.
     */
    motionPostRoll?: number
}

export interface Pop {
    components: PopComponent[]
    postTransform?: string
    defaults?: SourceDefaults
    depthMap?: PopDepthMap
}

/**
 * Throw if a Pop cannot mean what it says.
 *
 * Only the parts a caller can get wrong locally: the worker rejects both of
 * these too, but as a 400 once the Pop is already in flight.
 */
export function validatePop(pop: Pop): void {
    if (pop.depthMap !== undefined) {
        // naming no ability is a depth branch that cannot be built, and naming
        // two is a Pop with no right answer
        if ((pop.depthMap.ability === undefined) === (pop.depthMap.abilityUuid === undefined)) {
            throw new Error('depthMap requires exactly one of ability or abilityUuid')
        }
    }
    if (pop.defaults?.camera !== undefined) {
        validateCamera(pop.defaults.camera)
    }
    validateForwards(pop.components)
}

/**
 * Whether any forward of the Pop is a `select_crop` or `select_full`.
 */
export function popSelects(pop: Pop | null | undefined): boolean {
    const selects = (components: PopComponent[] | undefined): boolean =>
        (components ?? []).some((component) => isSelectOperator(component.forward?.operator) || selects(component.forward?.targets))
    return selects(pop?.components)
}

// the same select rules the worker applies when it compiles the Pop; that a
// select sits on a tracking component's forward is left to the worker
function validateForwards(components: PopComponent[] | undefined): void {
    for (const component of components ?? []) {
        if (component.type === PopComponentType.TRACKING) {
            const tracker = (component as TrackingComponent).tracker
            // the worker refuses an unknown tracker as an invalid Pop; it takes the name in any case
            if (tracker !== undefined && !(Object.values(Tracker) as string[]).includes(String(tracker).toLowerCase())) {
                throw new Error(`tracker must be one of ${Object.values(Tracker).join(', ')}`)
            }
            const horizon = (component as TrackingComponent).predictionHorizonSeconds
            // the worker refuses a negative horizon as an invalid Pop
            if (horizon !== undefined && !(Number.isFinite(horizon) && horizon >= 0)) {
                throw new Error('predictionHorizonSeconds must be a finite number of seconds, not negative')
            }
        }
        const operator = component.forward?.operator
        if (operator !== undefined) {
            validateSelectOperator(operator)
        }
        validateForwards(component.forward?.targets)
    }
}

function validateSelectOperator(operator: PopForwardOperator): void {
    if (!isSelectOperator(operator)) {
        if (operator.select !== undefined) {
            throw new Error('select is only valid with the select_crop or select_full operator')
        }
        return
    }
    const select = operator.select
    if (select === undefined) {
        throw new Error(`${operator.type} requires a select block`)
    }
    if (select.mode !== undefined && select.mode !== SelectMode.MOST_RELEVANT) {
        throw new Error(`select mode ${select.mode} is not supported, the only mode is ${SelectMode.MOST_RELEVANT}`)
    }
    if (select.relevancyModel !== undefined && select.relevancyModelUuid !== undefined) {
        throw new Error('select can only have one of relevancyModelUuid or relevancyModel')
    }
    if (select.minTrackLengthSeconds !== undefined && select.minTrackLengthSeconds < 0) {
        throw new Error('select minTrackLengthSeconds cannot be negative')
    }
    if (select.intervalSeconds !== undefined && select.intervalSeconds <= 0) {
        throw new Error('select intervalSeconds must be positive')
    }
    if (operator.crop !== undefined) {
        if (operator.type !== ForwardOperatorType.SELECT_CROP) {
            throw new Error(`crop options are only valid with select_crop, not ${operator.type}`)
        }
        if (operator.crop.maxItems !== undefined) {
            throw new Error('select_crop forwards one detection per selection, maxItems does not apply')
        }
    }
}

/**
 * Run the Pop only while something moves. See
 * https://docs.eyepop.ai/platform/sources-and-options/options/motion-detection
 */
export interface MotionDetectConfig {
    /**
     * Run the Pop only while something moves.
     */
    motionDetect: boolean
    /**
     * How little of a grid cell has to change for it to count as moved, 0 to 1; higher reacts to smaller
     * changes (default 0.75). Lower it, for example to 0.6, to ignore changes all over the frame such as
     * rain or image noise at night.
     */
    motionSensitivity?: number
    /**
     * The share of all grid cells that must move for the scene to count as moving, 0 to 1 (default 0.01:
     * one cell of the default 10x10 grid). Raise it to ignore movement in a small part of the frame, or
     * leave that part out with a region of interest.
     */
    motionThreshold?: number
    /**
     * Whole seconds without motion before the motion counts as over, 1 to 60 (default 1). Raise it to keep
     * short pauses inside one motion.
     */
    motionGap?: number
    /**
     * Grid cells across, 8 to 32 (default 10). A finer grid catches smaller or more distant objects.
     */
    motionGridX?: number
    /**
     * Grid cells down, 8 to 32 (default 10). A finer grid catches smaller or more distant objects.
     */
    motionGridY?: number
    /**
     * Seconds before motion begins from which frames go to inference and, with `recordMotionOnly`, into the
     * recording, 0 to 60 (default 0.5). Needs motion detection.
     */
    motionPreRoll?: number
    /**
     * Seconds after motion is over (`motionGap` seconds after the last movement) through which frames still go to
     * inference and, with `recordMotionOnly`, into the recording, 0 to 60 (default 0). Needs motion detection.
     */
    motionPostRoll?: number
}

/**
 * A source's params for one component of the Pop, by the component's id. For a component that
 * chunks video, `values` may set the source's own chunking with the component's attribute names,
 * `videoChunkLengthSeconds` (above 0) and `videoChunkOverlap` (below 0.5, negative for gaps), which
 * win over the Pop's for that source. The params `video_chunk_length_ns` and `video_chunk_overlap`
 * are deprecated in favour of those.
 */
export interface ComponentParams {
    componentId: number
    values: { [index: string]: any }
}

/**
 * The box a source's video, or a group's images, is scaled down to fit inside.
 *
 * The worker scales after `fps` and motion detection, keeps the display aspect
 * ratio, gives a scaled frame square pixels and even sides, and never scales up:
 * a frame that fits already keeps its own size. Each side must be a whole number
 * from 64 to 16384 pixels; the worker refuses anything else.
 */
export interface TargetResolution {
    width: number
    height: number
}

/** The smallest and largest side a {@link TargetResolution} may have, in pixels. */
export const TARGET_RESOLUTION_SIDE_MIN = 64
export const TARGET_RESOLUTION_SIDE_MAX = 16384

/**
 * Throw if a target box has a side that is not a whole number from 64 to 16384.
 *
 * Checked locally so a bad one fails before an upload starts rather than as a
 * 400 partway through it. The rules are the worker's, not stricter ones.
 */
export function validateTargetResolution(target: TargetResolution): void {
    for (const side of ['width', 'height'] as const) {
        const value = target[side]
        if (!Number.isInteger(value) || value < TARGET_RESOLUTION_SIDE_MIN || value > TARGET_RESOLUTION_SIDE_MAX) {
            throw new Error(`targetResolution.${side} must be a whole number from ${TARGET_RESOLUTION_SIDE_MIN} to ${TARGET_RESOLUTION_SIDE_MAX} pixels, not ${value}`)
        }
    }
}

/**
 * The mode a camera (a `v4l2://` url source) is opened in, and what a recording keeps. What is set is met
 * exactly, a rate within 0.2%, or the source fails with the modes the camera offers. `width` and `height`
 * come together; `fps` is a fraction such as `'30'` or `'30000/1001'`. A size alone takes its highest rate,
 * a rate alone the largest size that has it. The source's `fps` and `targetResolution` apply to inference only.
 */
export interface CameraCapture {
    width?: number
    height?: number
    fps?: string
    /**
     * `'auto'` or milliseconds with at most one decimal, such as `'8.3'`. Unset leaves the camera's exposure
     * controls alone; a shorter exposure blurs less and needs more light. It never chooses the mode.
     */
    exposure?: string
}

export function captureProblem(capture: CameraCapture): string | null {
    const unknown = Object.keys(capture).filter(key => !['width', 'height', 'fps', 'exposure'].includes(key))
    if (unknown.length > 0) {
        return `capture takes width, height, fps and exposure, not ${unknown.join(', ')}`
    }
    const side = (value: number | undefined) => value !== undefined && Number.isInteger(value) && value >= 64 && value <= 32767
    if ((capture.width !== undefined || capture.height !== undefined) && !(side(capture.width) && side(capture.height))) {
        return 'capture needs width and height together, each a whole number from 64 to 32767'
    }
    if (capture.fps !== undefined && !(typeof capture.fps === 'string' && /^[1-9]\d*(\/[1-9]\d*)?$/.test(capture.fps))) {
        return `capture.fps must be a positive fraction such as "30" or "30000/1001", not ${capture.fps}`
    }
    const exposure = capture.exposure
    if (exposure !== undefined && exposure !== 'auto' && !(typeof exposure === 'string' && /^(0|[1-9]\d{0,4})(\.\d)?$/.test(exposure) && Number(exposure) > 0)) {
        return `capture.exposure must be "auto" or milliseconds with at most one decimal, such as "8.3", not ${exposure}`
    }
    return null
}

export interface ProcessParams {
    componentParams?: ComponentParams[] | undefined
    motionDetect?: MotionDetectConfig | undefined
    roi?: Area | undefined
    fps?: string | undefined
    /**
     * The mode a `v4l2://` camera is opened in, for a url source on a worker session; see {@link CameraCapture}.
     * Needs worker 4.36.0; an older one ignores it.
     */
    capture?: CameraCapture | undefined
    /** The box the video, or a group's images, are scaled down to fit inside; see {@link TargetResolution}. */
    targetResolution?: TargetResolution | undefined
    /**
     * This source's camera calibration, overriding the Pop's `defaults.camera`.
     *
     * Without one the worker assumes a 60 degree horizontal field of view,
     * which is a development scaffold: for canonical metric depth the guess
     * cancels out of X and Y and survives only in Z, so lateral measurements
     * stay exact while every distance along the optical axis is wrong by
     * however wrong the guess was.
     */
    camera?: Camera | undefined
    /**
     * Build RTSP SETUP URLs the pre-RFC-2326 way, by appending the SDP control
     * attribute to the stream URL. Applies to an `rtsp:` source only.
     *
     * Leave unset unless a camera will not open without it. The compliant
     * construction is what a camera advertising an absolute control URL needs -
     * Axis does - and forcing the old one gives such a camera a URL with the
     * address in it twice, which it answers 404.
     */
    rtspForceNonCompliantUrl?: boolean | undefined
    /**
     * Record the source to the media cache and keep its last this many seconds, on a worker session and in
     * pipeline mode alike. At most the server's maximum, one day by default. In pipeline mode the job's
     * `mediaId` names the recording once the source starts; the pipeline API refuses it without a media cache
     * and for a token that names no account. A group records too, from worker v4.34.22 (see `dataset`).
     */
    mediaCacheSeconds?: number | undefined
    /**
     * Record the source encoded again from its decode, with a keyframe every 2 s, for a camera that sends
     * keyframes too rarely. Takes effect with `mediaCacheSeconds`. On a worker session it applies to a url or an
     * asset source or an upload. In pipeline mode the pipeline
     * API takes it with `mediaCacheSeconds` as it is.
     */
    mediaCacheReencode?: boolean | undefined
    /**
     * How much of the frames a recording that is encoded again keeps: `STANDARD` (the server's default) to watch
     * back what happened, `HIGH` for small or faint detail such as data to train on, `HIGHEST` for the faintest
     * detail such as surface defects. Applies only where the server encodes (`mediaCacheReencode`,
     * `recordMotionOnly`, or a source it cannot record as it came), and not to live detection. Needs worker 4.36.0
     * or later; an older pipeline API refuses it and an older instance ignores it.
     */
    recordingQuality?: RecordingQuality | undefined
    /**
     * Record only around motion, to the media cache or a dataset: a recorded span runs from motion begin minus
     * `motionPreRoll` to motion over plus `motionPostRoll` (whole frames, before the roi), and an idle camera writes
     * no segments. Default false.
     * Needs motion detection, on the source or in the Pop's `defaults` (the server refuses it without), and a source that records (`mediaCacheSeconds` or `dataset`). It re-encodes the recording,
     * as `mediaCacheReencode` does, so only `mediaCacheReencode: false` is refused with it. A group takes neither this
     * nor the two rolls, `false` included. Each mistake is refused with `PipelineCommandError` `invalid_request`
     * before anything is sent. Pipeline mode and a worker session's url or asset source send it; a session's upload
     * routes do not take it or the two rolls below, so an upload ignores them unchecked and the endpoint logs a
     * warning once. Needs a worker release that knows `recordMotionOnly`: an older server refuses the member as
     * unknown.
     */
    recordMotionOnly?: boolean | undefined
    /**
     * Seconds before motion begins from which frames go to inference and, with `recordMotionOnly`, into the
     * recording, 0 to 60; needs motion detection, on the source or in the Pop's `defaults`. Wins over `motionDetect.motionPreRoll` and the Pop's `defaults`.
     * Every frame passes until motion detection first decides. The server's default is 0.5.
     */
    motionPreRoll?: number | undefined
    /**
     * Seconds after motion is over (the motion gap, `motionGap`, after the last movement) through which frames still go
     * to inference and, with `recordMotionOnly`, into the recording, 0 to 60; needs motion detection, on the source or in the Pop's `defaults`. Wins over
     * `motionDetect.motionPostRoll` and the Pop's `defaults`. The server's default is 0.
     */
    motionPostRoll?: number | undefined
    /**
     * Record the source into a Dataset API dataset: its recording, cut into
     * chunks, becomes the dataset's assets and, with `annotate` (the default), every prediction made on it their
     * annotations, labelled `pop:<popName>`. The source records to the media cache as with `mediaCacheSeconds`, for
     * 3600 s when that is unset, and the job's `mediaId` names the recording; read how its upload is doing with
     * `WorkerEndpoint.datasetStatus(mediaId)`. The dataset uploader uploads after the fact; nothing on the source's
     * path waits for it.
     *
     * Pipeline mode sends it on `setSource` (worker 4.34.16 or later). A worker session, a relayed pipeline's
     * included, sends it with the same shape on the instance's source: in the body of a url, asset or media stream
     * source, and as a `dataset` JSON part of an upload; an older instance does not take it. Refused with
     * `PipelineCommandError` `invalid_request` before anything is sent, in either mode: with
     * `mediaCacheSeconds` below 600, a `uuid` that is not a uuid, a `popName` outside the Dataset API's grammar or
     * over 128 bytes, a `streamId` or `streamName` over 255 characters or with a control character, or a
     * `streamName` without a `streamId`. `streamId` names the camera across runs, as the Dataset API's
     * `source_metadata.stream_id` of the recorded chunks. A server that cannot honour it refuses the source with `PipelineCommandError`
     * `dataset_not_configured` (it keeps no dataset recordings, a cloud session's instance for one), `dataset_refused`
     * (the Dataset API will not take the caller's uploads to the dataset) or `dataset_unavailable` (worth retrying).
     * An `assetUuid` source cannot record, its media being a Dataset API asset already: `process` rejects it with `dataset` with `PipelineCommandError` `invalid_request` ("dataset cannot record an asset source: its media is a Dataset API asset already") before anything is sent; drop `dataset`. A still image or a group records too, as one
     * asset per image (`<mediaId>/<i>`, tagged `group_index:<i>` and `group_size:<n>`), in pipeline mode and with a
     * worker session's `loadFromGroup` from worker v4.34.22, and with a worker session's multipart `uploadGroup`
     * and `uploadStreamGroup` from worker 4.34.25, whose instance takes `dataset` on a multipart group. A session
     * records only on an on-premise instance started with dataset recording on (`eyepop instance init
     * --dataset-recording on`), which uploads with its own key; a cloud session refuses every source with `dataset`
     * (`dataset_not_configured`), so record through pipeline mode there. An older
     * server refuses a group with `dataset` itself, with `PipelineCommandError` `invalid_request`.
     */
    dataset?: DatasetRecording | undefined
    /**
     * Where the source's results go beside this stream, for as long as the source lives: webhooks in pipeline
     * mode and on a relayed pipeline; webhooks, MQTT and NATS (stdout where the instance allows it) on a worker
     * session. What an output queued is still delivered after the source ends. A worker session takes them on a
     * url, asset, media stream or `loadFromGroup` source, not on an upload; pipeline mode on every source.
     * Checked before anything is sent with `validateSourceOutputs`. Needs worker v4.26.2 or later.
     */
    outputs?: SourceOutput[] | undefined
    /**
     * The prediction events this stream itself gets back: `prediction.made` (every live prediction),
     * `prediction.tracked` (one that starts or ends a track, sent whole) or `prediction.selected` (a selected
     * prediction). Without it every prediction comes back. `prediction.made` with `prediction.tracked` is refused,
     * and a group or an image upload must take `prediction.made`. Works with or without `outputs`, where `outputs`
     * are taken; needs worker v4.26.2 or later.
     */
    events?: PredictionEventName[] | undefined
}

export interface ProcessRequest extends ProcessParams {
    source: Source
}
