import type { OpenAPIV3_1 } from 'openapi-types'

import { Point2d, Prediction, Session } from '../types'

export enum DataApiType {
    dataset = 'dataset',
    vlm = 'vlm'
}

export type AutoAnnotate = string

export interface DataSession extends Session {
    readonly accountId: string
    readonly datasetApiUrl: string | undefined
    readonly vlmApiUrl: string | undefined
}

export function getBaseUrl(session: DataSession, dataApiType: DataApiType): string {
    switch (dataApiType) {
        case DataApiType.dataset:
            return session.datasetApiUrl ?? ''
        case DataApiType.vlm:
            return session.vlmApiUrl ?? ''
        default:
            throw new Error(`unsupported type ${dataApiType}`)
    }
}

export interface DatasetVersionAssetStats {
    total?: number
    accepted?: number
    rejected?: number
    annotated?: number
    auto_annotated?: number
    auto_annotated_approved?: number
    ground_truth_annotated?: number
}

export interface DatasetVersion {
    version: number
    modifiable: boolean
    created_at: Date
    updated_at: Date
    assets_modified_at: Date
    last_analysed_at?: Date
    hero_asset_uuid?: string
    asset_stats?: DatasetVersionAssetStats
    default_source_model_uuid?: string
}

export interface DatasetParent {
    dataset_uuid: string
    dataset_version: number
}

export interface Dataset {
    uuid: string
    name: string
    description?: string
    auto_annotates: string[]
    auto_annotate_params?: AutoAnnotateParams
    tags: string[]
    account_uuid: string
    created_at: Date
    updated_at: Date
    modifiable_version?: number
    versions: DatasetVersion[]
    parent?: DatasetParent
    searchable: boolean
}

export interface DatasetCreate {
    name: string
    description?: string
    tags?: string[]
    auto_annotates?: string[]
    auto_annotate_params?: AutoAnnotateParams
    searchable?: boolean
}

export interface DatasetUpdate {
    name?: string
    description?: string
    tags?: string[]
    auto_annotates?: string[]
    auto_annotate_params?: AutoAnnotateParams
    searchable?: boolean
}

export interface DatasetHeroAssetUpdate {
    uuid: string
}

export enum AutoAnnotateStatus {
    error = "error",
    requested = "requested",
    in_progress = "in_progress",
    completed = "completed"
}

export interface DatasetAutoAnnotateCreate {
    auto_annotate: string
    auto_annotate_params?: Record<string, any>
    source_model_uuid?: string
    status?: AutoAnnotateStatus
    status_message?: string
    source?: string
    metrics?: Record<string, any>
}


export interface DatasetAutoAnnotateUpdate {
    status?: AutoAnnotateStatus
    status_message?: string
    metrics?: Record<string, any>
}

export interface DatasetAutoAnnotate {
    created_at?: Date
    updated_at?: Date
    dataset_uuid: string
    dataset_version: number
    source_ability_uuid?: string
    source_model_uuid?: string
    auto_annotate?: string
    auto_annotate_params?: Record<string, any>
    status?: AutoAnnotateStatus
    status_message?: string
    source?: string
    metrics?: Record<string, any>
}

export interface AssetImport {
    url: string
    ground_truth?: Prediction
}

export enum AssetStatus {
    rejected = 'rejected',
    upload_in_progress = 'upload_in_progress',
    upload_failed = 'upload_failed',
    transform_failed = 'transform_failed',
    transform_in_progress = 'transform_in_progress',
    accepted = 'accepted',
}

export enum AnnotationType {
    ground_truth = 'ground_truth',
    prediction = 'prediction',
    auto = 'auto',
}

export enum UserReview {
    approved = 'approved',
    rejected = 'rejected',
    unknown = 'unknown',
}

export enum AssetInclusionMode {
    all_assets = 'all_assets',
    annotated_only = 'annotated_only',
    manual_annotated_only = 'manual_annotated_only',
    auto_annotated_only = 'auto_annotated_only',
}

export enum AnnotationInclusionMode {
    all = 'all',
    user_reviewed = 'user_reviewed',
    user_approved = 'user_approved',
    ground_truth = 'ground_truth',
}

export interface AutoAnnotatePrompt {
    prompt: string
    label: string
}

export enum AutoAnnotateTask {
    object_detection = 'object_detection',
    image_classification = 'image_classification',
    /** Which prompts' events take place in one video or video chunk; `classes`, on `qwen3` only. */
    event_classification = 'event_classification',
}

/** The longest `instructions` a task takes. */
export const MAX_TASK_INSTRUCTIONS_LENGTH = 2000

export interface AutoAnnotateParams {
    /**
     * @deprecated use prompts instead
     */
    candidate_labels?: string[]
    prompts?: AutoAnnotatePrompt[]
    task?: AutoAnnotateTask
    confidence_threshold?: number
}

export interface Annotation {
    type: AnnotationType
    user_review: UserReview
    approved_threshold?: number
    auto_annotate?: string
    source?: string
    source_ability_uuid?: string
    uncertainty_score?: number
    predictions: Prediction[]
}

export enum TranscodeMode {
    original = 'original',
    video_original_size = 'video_original_size',
    image_original_size = 'image_original_size',
    image_fit_1024 = 'image_fit_1024',
    image_fit_640 = 'image_fit_640',
    image_fit_224 = 'image_fit_224',
    image_cover_1024 = 'image_cover_1024',
    image_cover_640 = 'image_cover_640',
    image_cover_224 = 'image_cover_224',
}

export enum AreaType {
    RECTANGLE = "rectangle",
    CONTOUR = "contour"
}

export interface BaseArea {
    type: AreaType
}

export interface RectangleArea extends BaseArea {
    x: number
    y: number
    width: number
    height: number
}

export interface ContourArea extends BaseArea {
    points: Point2d[]
}

export type Area = RectangleArea | ContourArea

export interface TimeSpan {
    start_timestamp?: number
    end_timestamp?: number
}

export interface Roi {
    name: string
    area?: Area
    time_span?: TimeSpan
}
export interface Asset {
    uuid: string
    external_id?: string
    mime_type: string
    file_size_bytes: number
    original_image_width?: number
    original_image_height?: number
    original_duration?: number
    original_frames?: number
    status: AssetStatus
    created_at: Date
    updated_at: Date
    partition?: string
    review_priority?: number
    model_relevance?: number
    annotations: Annotation[]
    rois: Roi[]
    /** Where the asset came from, e.g. the chunk of a source recorded into the dataset; absent for an upload without it. */
    source_metadata?: AssetSourceMetadata
}

/**
 * Where an asset came from, as its writer gave it. A source recorded into a dataset (`ProcessParams.dataset`) writes one
 * asset per ~60 s MPEG-TS chunk with `origin` `pipeline`.
 */
export interface AssetSourceMetadata {
    /** What wrote the asset, `pipeline` for a recorded source. */
    origin: string
    /** The stream: a camera, the same across runs. */
    stream_id?: string | null
    stream_name?: string | null
    /** The source: one run of a stream. */
    source_id?: string | null
    media_id?: string | null
    /** The chunk's first frame's media time, in ns. */
    timestamp_ns?: number | null
    /** The chunk's first frame's wall-clock capture time, in ns since the epoch, when the source has one. */
    captured_at_ns?: number | null
    /** The chunk's media duration, in ns: its `timestamp_ns` plus this is the next chunk's `timestamp_ns`. */
    duration_ns?: number | null
    tags?: string[]
}

/** Which assets `listAssets` answers by their `source_metadata`; every condition given must hold. */
export interface AssetSourceFilter {
    stream_id?: string | undefined
    source_id?: string | undefined
    /** Inclusive lower bound of `captured_at_ns`. */
    captured_at_from_ns?: number | undefined
    /** Exclusive upper bound of `captured_at_ns`. */
    captured_at_to_ns?: number | undefined
    /** Assets with any of these tags. */
    tags?: string[] | undefined
}

/** What `listDatasetSources` groups by: `stream` one group per `stream_id`, and per `source_id` without one; `source` per `source_id`. */
export enum SourceGrouping {
    stream = 'stream',
    source = 'source',
}

/** The recorded assets of one stream, or of one source, in a dataset version. */
export interface DatasetSourceGroup {
    /** Absent for a source recorded without a stream. */
    stream_id?: string
    stream_name?: string
    /** Absent when grouped by stream and the group is a stream. */
    source_id?: string
    /** How many sources (runs) the group holds. */
    source_count: number
    asset_count: number
    video_count: number
    image_count: number
    /** Assets without `captured_at_ns`, which a `captured_at` timeline leaves out. */
    uncaptured_count: number
    first_captured_at_ns?: number
    /** The end of the latest capture: its `captured_at_ns` plus its `duration_ns`. */
    last_captured_at_ns?: number
    /** The sum of the assets' `duration_ns`: recorded time, without gaps. */
    duration_ns: number
}

/** The clock a timeline lays its chunks along: the wall-clock capture time, or the media time of one source. */
export enum TimelineClock {
    captured_at = 'captured_at',
    media = 'media',
}

/** Which assets a timeline lays out, and how. Give `stream_id` or `source_id`. */
export interface DatasetTimelineQuery {
    stream_id?: string | undefined
    source_id?: string | undefined
    /** The window's start on the clock, in ns. */
    from_ns?: number | undefined
    /** The window's end on the clock, exclusive, in ns. */
    to_ns?: number | undefined
    /** Unset: `captured_at` when any asset has a capture time, else `media`, which needs `source_id`. */
    clock?: TimelineClock | undefined
    /** The longest time between two chunks that still joins them into one span, in ns; the server's default is 1 s. */
    max_gap_ns?: number | undefined
    /** The most assets to lay out; the server's default is 5000, at most 20000. */
    limit?: number | undefined
    dataset_version?: number | undefined
}

export interface TimelineChunk {
    asset_uuid: string
    mime_type: string
    source_id: string | null
    /** Where the chunk starts, on the timeline's clock. */
    start_ns: number
    duration_ns: number
    timestamp_ns: number | null
    /** It does not continue the media of the chunk before it in its span: another source, or a jump in its media time. */
    discontinuity: boolean
}

/** Chunks that follow each other without a gap longer than `max_gap_ns`. */
export interface TimelineSpan {
    start_ns: number
    end_ns: number
    chunks: TimelineChunk[]
}

export interface TimelineGap {
    start_ns: number
    end_ns: number
}

/** An image on a timeline: one point in time. */
export interface TimelineStill {
    asset_uuid: string
    mime_type: string
    source_id: string | null
    at_ns: number
}

/**
 * One stream's or source's assets along one clock. Times are ns, numbers: exact up to 2^53 ns since the epoch, which
 * rounds a capture time to about a quarter of a microsecond.
 */
export interface DatasetTimeline {
    dataset_uuid: string
    dataset_version: number
    stream_id: string | null
    source_id: string | null
    clock: TimelineClock
    from_ns: number | null
    to_ns: number | null
    start_ns: number | null
    end_ns: number | null
    spans: TimelineSpan[]
    gaps: TimelineGap[]
    /** Chunks wholly covered by the chunks before them, left out of the spans. */
    overlapped: TimelineChunk[]
    stills: TimelineStill[]
    /** Assets of the group without a time on this clock, left out. */
    unplaced_count: number
    /** More assets than `limit`: the timeline stops at the last one answered. */
    truncated: boolean
}

/** Where a timeline playlist's segments are fetched from: this API with the bearer token, or Cloud Storage URLs signed for 10 minutes. */
export enum TimelineSegmentUrls {
    proxy = 'proxy',
    signed = 'signed',
}

export enum ModelType {
    epdet_b1 = 'epdet_b1',
    imported = 'imported',
    vlm_ability = 'vlm_ability'
}

export enum ModelTask {
    object_detection = 'object_detection',
    image_classification = 'image_classification',
    keypoint_detection = 'keypoint_detection'
}

export enum ModelStatus {
    error = 'error',
    draft = 'draft',
    requested = 'requested',
    in_progress = 'in_progress',
    available = 'available',
    published = 'published',
}

export interface ModelMetrics {
    cpr?: number[][3]
}

export enum ModelExportStatus {
    in_progress = 'in_progress',
    finished = 'finished',
    error = 'error',
}

export enum ExportedBy {
    eyepop = 'eyepop',
    qc_ai_hub = 'qc_ai_hub',
}

export enum ArtifactType {
    eyepop_bundle = 'eyepop_bundle',
    weights_file = 'weights_file',
}

export interface QcAiHubExportParams {
    device_name: string
}

export interface ModelExport {
    format: ModelFormat
    exported_by: ExportedBy
    export_params?: QcAiHubExportParams
    status: ModelExportStatus
    status_message?: string
}

export interface Model {
    uuid: string
    name: string
    description?: string
    external_id?: string
    pretrained_model_uuid?: string
    extra_params?: Record<string, any>
    task?: ModelTask
    classes?: string[]
    type: ModelType
    status: ModelStatus
    status_message?: string
    metrics?: ModelMetrics
    account_uuid: string
    created_at: Date
    updated_at: Date
    dataset_uuid: string
    dataset_version: number
    exports?: ModelExport[]
}

export interface ModelCreate {
    name: string
    description: string
    external_id?: string
    pretrained_model_uuid?: string
    extra_params?: Record<string, any>
    task?: ModelTask
    classes?: string[]
}

export interface ModelUpdate {
    name: string
    description: string
    external_id?: string
    task?: ModelTask
    classes?: string[]
}

export enum ModelTrainingStage {
    waiting = 'waiting',
    scheduling = 'scheduling',
    preparing = 'preparing',
    training = 'training',
    exporting = 'exporting',
}

export interface ModelSample {
    asset_uuid: string
    prediction: Prediction
}

export interface ModelTrainingProgress {
    stage: ModelTrainingStage
    queue_length?: number
    started_at: Date
    finished_at?: Date
    metrics?: ModelMetrics
    samples?: ModelSample[]
    remaining_seconds_min?: number
    remaining_seconds_max?: number
}

export enum ChangeType {
    dataset_added = 'dataset_added',
    dataset_removed = 'dataset_removed',
    dataset_modified = 'dataset_modified',
    dataset_version_modified = 'dataset_version_modified',
    asset_added = 'asset_added',
    asset_removed = 'asset_removed',
    asset_status_modified = 'asset_status_modified',
    asset_annotation_modified = 'asset_annotation_modified',
    model_added = 'model_added',
    model_removed = 'model_removed',
    model_modified = 'model_modified',
    model_status_modified = 'model_status_modified',
    model_progress = 'model_progress',
    events_lost = 'events_lost',
    workflow_started = 'workflow_started',
    workflow_succeeded = 'workflow_succeeded',
    workflow_failed = 'workflow_failed',
    workflow_task_started = 'workflow_task_started',
    workflow_task_succeeded = 'workflow_task_succeeded',
    workflow_task_failed = 'workflow_task_failed',
    auto_annotate_job_modified = 'auto_annotate_job_modified',
}


export interface ChangeEvent {
    change_type: ChangeType
    account_uuid: string
    dataset_uuid: string
    dataset_version?: number
    asset_uuid?: string
    mdl_uuid?: string
    message?: string
    workflow_task_name?: string
    auto_annotate_job_uuid?: string
}

export type OnChangeEvent = (event: ChangeEvent) => Promise<void>

export interface CreateWorkflowConfig {
    dataset_uuid?: string
    dataset_version?: number
    model_uuid?: string
    config?: Record<string, any>
}

export interface CreateWorkflow {
    parameters?: CreateWorkflowConfig
}

export interface Workflow {
    workflow_id: string
}

export interface ListWorkflowItemMetadataLabels {
    account_uuid: string
    dataset_uuid?: string
    model_uuid?: string
    phase: WorkflowPhase
}

export interface ListWorkFlowItemMetadata {
    workflow_id: string
    created_at: Date
    labels: ListWorkflowItemMetadataLabels
}

export interface ListWorkFlowItem {
    metadata: ListWorkFlowItemMetadata
}

export enum WorkflowPhase {
    unknown = 'Unknown',
    pending = 'Pending',
    running = 'Running',
    succeeded = 'Succeeded',
    failed = 'Failed',
    error = 'Error',
}

export enum ModelFormat {
    TensorFlowLite = 'TensorFlowLite',
    TensorFlowGraphDef = 'TensorFlowGraphDef',
    ONNX = 'ONNX',
    TorchScript = 'TorchScript',
    TorchScriptCpu = 'TorchScriptCpu',
    TorchScriptCuda = 'TorchScriptCuda',
    PyTorch = 'PyTorch',
    ModelLess = 'ModelLess',
}

export enum ModelPrecisionType {
    float32 = 'float32',
    float16 = 'float16',
    int32 = 'int32',
    int8 = 'int8',
    uint8 = 'uint8',
}

export enum  AssetUrlType {
    gcs = 'gcs',
    s3 = 's3',
    https_signed = 'https_signed'
}

export interface DownloadResponse {
    url: string
    url_type: AssetUrlType
}

/** Experimental VLM API */

export interface InferRuntimeConfig {
    max_new_tokens?: number
    image_size?: number
    fps?: number
    max_frames?: number
    min_frames?: number
    max_aspect_ratio?: number
    context_length?: number
    roi?: Area
}

/**
 * Schema to constrain a VLM's output. Where one is set, the ability is
 * guaranteed to return a structured object matching this Open API schema, and
 * the parsed object arrives on each prediction's `details` attribute.
 */
export type ResponseSchema = OpenAPIV3_1.SchemaObject

export interface TransformInto {
    classes?: string[]
}

export interface InferRequest {
    worker_release?: string
    text_prompt?: string
    config: InferRuntimeConfig
    refresh?: boolean
    transform_into?: TransformInto
    response_schema?: ResponseSchema
    /**
     * Auto-label task. The worker derives the prompt and output schema from the task and
     * `prompts`, so `text_prompt`, `transform_into` and `response_schema` must be unset.
     * Object detection returns `objects` and image classification `classes` for one image;
     * event classification returns `classes` for one video, on `qwen3` only. Each result is
     * labeled with a prompt's label. Leave `config.max_new_tokens` unset to use the worker's
     * default, which leaves room for a detection answer.
     */
    task?: AutoAnnotateTask
    /** Labels and what each one means, for `task`; required with a task. */
    prompts?: AutoAnnotatePrompt[]
    /**
     * Optional instructions for `task`, 1 to {@link MAX_TASK_INSTRUCTIONS_LENGTH} characters, added
     * to the worker's own instructions. They refine what the model looks at, such as "focus on the
     * main booth area and ignore adjacent roads", not the shape of the answer; only with a task.
     */
    instructions?: string
}

export interface EvaluateFilter {
    partitions?: string[]
    ground_truth_classes?: string[]
}

export interface EvaluateConfig {
    dataset_uuid: string
    filter?: EvaluateFilter
    video_chunk_length_ns?: number
    video_chunk_overlap?: number
}

export interface EvaluateRequest extends EvaluateConfig {
    ability_uuid?: string
    infer?: InferRequest
}

export enum EvaluationStatus {
    success = "success",
    failed = "failed"
}

export interface EvaluateRunInfo {
    num_images: number
    num_ground_truth_images: number
    num_videos: number
    num_ground_truth_videos: number
    total_tokens: number
    visual_tokens: number
    text_tokens: number
    output_tokens: number
}

export interface EvaluateResponse {
    dataset_uuid: string
    dataset_version: number
    status: EvaluationStatus
    status_message?: string
    source: string
    metrics?: Record<string, any>
    run_info: EvaluateRunInfo
}

export interface InferRunInfo {
    fps?: number
    image_size?: number
    total_tokens?: number
    visual_tokens?: number
    text_tokens?: number
    output_tokens?: number
    aspect_ratio?: number
}

export interface AutoPromptConfig {
    num_samples: number
    task_description?: string
    infer: InferRequest
    response_schema?: ResponseSchema
    evaluate: EvaluateConfig
}

export enum TaskType {
    classification = "classification"
}

export enum TaskMode {
    image = "image",
    video = "video"
}

export interface BaseTask {
    type: TaskType
    task_description?: string
    task_mode?: TaskMode
}

export interface ClassificationTask extends BaseTask {
    classes: string[]
    dataset_uuid: string
    num_samples: number
}

export type AutoTask = ClassificationTask

export enum VlmAbilityStatus {
    in_progress = "in_progress",
    draft = "draft",
    published = "published",
}

/**
 * The model a user-defined VLM ability runs on. `qwen3` (the default when neither `model` nor
 * `worker_release` is set) runs on EyePop's GPUs; `gpt_6_astra` and `gemini_4_argon` call a remote model.
 */
export type VlmModel = 'qwen3' | 'gpt_6_astra' | 'gemini_4_argon'

/** The VLM worker release each {@link VlmModel} runs on. */
export const VLM_MODEL_WORKER_RELEASES: Readonly<Record<VlmModel, string>> = Object.freeze({
    qwen3: 'qwen3_instruct',
    gpt_6_astra: 'gpt-6-astra',
    gemini_4_argon: 'gemini-4-argon',
})

export interface AbilityAliasEntry {
    alias: string
    tag: string
}

/**
 * A VLM ability runs in one of two modes:
 * - free-form: `text_prompt`, optionally with `transform_into` and `response_schema`;
 * - task: `task` with a non-empty `prompts`. The worker derives the prompt and output schema
 *   from them, as for {@link InferRequest.task}, so `text_prompt`, `transform_into` and
 *   `response_schema` must be unset.
 *
 * `DataEndpoint.createVlmAbility` refuses a create that mixes the two or has neither.
 */
export interface VlmAbilityCreate {
    name: string
    description: string
    /**
     * @deprecated Use `model`. Still accepted when it names the release of a {@link VlmModel}
     * (`qwen3_instruct`, `gpt-6-astra` or `gemini-4-argon`, compared lowercase with `_` as `-`),
     * and it must then agree with `model` if both are set.
     */
    worker_release?: string
    /** The model the ability runs on; the Dataset API defaults to `qwen3`. */
    model?: VlmModel
    /** The prompt of a free-form ability; required unless `task` is set. */
    text_prompt?: string
    transform_into?: TransformInto
    response_schema?: ResponseSchema
    /** Auto-label task; see {@link InferRequest.task}. Excludes `text_prompt`, `transform_into` and `response_schema`. */
    task?: AutoAnnotateTask
    /** Labels and what each one means, for `task`; required and non-empty with a task. */
    prompts?: AutoAnnotatePrompt[]
    /** Optional instructions for `task`; see {@link InferRequest.instructions}. */
    instructions?: string
    config: InferRuntimeConfig
    is_public: boolean
    video_chunk_length_ns?: number
    video_chunk_overlap?: number
}

export interface VlmAbilityUpdate {
    name?: string
    description?: string
    /**
     * @deprecated Use `model`. Still accepted when it names the release of a {@link VlmModel}
     * (`qwen3_instruct`, `gpt-6-astra` or `gemini-4-argon`, compared lowercase with `_` as `-`),
     * and it must then agree with `model` if both are set.
     */
    worker_release?: string
    /** The model the ability runs on; left out, the stored model is kept. */
    model?: VlmModel
    text_prompt?: string
    transform_into?: TransformInto
    response_schema?: ResponseSchema
    task?: AutoAnnotateTask
    prompts?: AutoAnnotatePrompt[]
    instructions?: string
    config?: InferRuntimeConfig
    is_public?: boolean
    video_chunk_length_ns?: number
    video_chunk_overlap?: number
}

export interface VlmAbility {
    uuid: string
    created_at?: Date
    updated_at?: Date
    account_uuid: string
    status: VlmAbilityStatus
    is_public: boolean
    name: string
    description: string
    vlm_ability_group_uuid?: string
    /** @deprecated Use `model`. The worker release the ability runs on, as stored. */
    worker_release?: string
    /**
     * The model the ability runs on; `null` for a legacy worker release that is none of the
     * {@link VlmModel}s. `DataEndpoint` derives it from `worker_release` when the Dataset API does not
     * send it (`qwen3` when the release is unset), and reads a model this SDK does not know as `null`.
     */
    model?: VlmModel | null
    text_prompt?: string
    transform_into?: TransformInto
    response_schema?: ResponseSchema
    task?: AutoAnnotateTask
    prompts?: AutoAnnotatePrompt[]
    instructions?: string
    config?: InferRuntimeConfig
    video_chunk_length_ns?: number
    video_chunk_overlap?: number
    alias_entries?: AbilityAliasEntry[]
    auto_prompt?: AutoPromptConfig
    auto_task?: AutoTask
}

export interface VlmAbilityGroupCreate {
    name: string
    description: string
    auto_prompt?: AutoPromptConfig
    auto_task?: AutoTask
    default_alias_name?: string
    default_dataset_uuid?: string
}

export interface VlmAbilityGroupUpdate {
    name: string
    description: string
    default_alias_name?: string
    default_dataset_uuid?: string
}

export interface VlmAbilityGroup {
    uuid: string
    created_at?: Date
    updated_at?: Date
    account_uuid: string
    name: string
    description: string
    default_alias_name?: string
    default_dataset_uuid?: string
}

export interface AliasResolution {
    alias: string
    model_uuid: string | null
}
export enum AutoAnnotateJobStatus {
    queued = 'queued',
    running = 'running',
    stopping = 'stopping',
    completed = 'completed',
    stopped = 'stopped',
    failed = 'failed',
}

/** The statuses a job ends in; `resumeAutoAnnotateJob` restarts a `stopped` one. */
export const TERMINAL_AUTO_ANNOTATE_JOB_STATUSES: readonly AutoAnnotateJobStatus[] = [
    AutoAnnotateJobStatus.completed,
    AutoAnnotateJobStatus.stopped,
    AutoAnnotateJobStatus.failed,
]

export enum AutoAnnotateJobStopReason {
    user_requested = 'user_requested',
    budget_exhausted = 'budget_exhausted',
    credentials_expired = 'credentials_expired',
    annotator_unavailable = 'annotator_unavailable',
    failure_threshold = 'failure_threshold',
    dataset_deleted = 'dataset_deleted',
    internal_error = 'internal_error',
}

export enum AutoAnnotateJobItemStatus {
    pending = 'pending',
    in_flight = 'in_flight',
    succeeded = 'succeeded',
    failed = 'failed',
    skipped = 'skipped',
}

export enum AutoAnnotateJobSortField {
    review_priority = 'review_priority',
    created_at = 'created_at',
    captured_at = 'captured_at',
}

/** Which of the dataset version's accepted assets a job annotates; every given condition must hold. */
export interface AutoAnnotateJobFilter {
    asset_uuids?: string[]
    partitions?: string[]
    tags?: string[]
    stream_id?: string
    source_id?: string
    /** Inclusive lower bound. */
    captured_at_from_ns?: number
    /** Exclusive upper bound. */
    captured_at_to_ns?: number
    /** Skip assets that already have an auto annotation from the same annotator and parameters; default true. */
    skip_annotated?: boolean
    exclude_ground_truth?: boolean
    exclude_user_reviewed?: boolean
}

/** The order a job processes its assets in; ties go by the assets' creation order. */
export interface AutoAnnotateJobSort {
    field?: AutoAnnotateJobSortField
    order?: 'asc' | 'desc'
}

/** An auto-annotate job: `source_model_uuid` is required for `ep_model` and allowed for nothing else. */
export interface AutoAnnotateJobCreate {
    auto_annotate: AutoAnnotate
    auto_annotate_params?: AutoAnnotateParams
    source_model_uuid?: string
    filter?: AutoAnnotateJobFilter
    sort?: AutoAnnotateJobSort
    max_assets?: number
    max_milli_compute_units?: number
}

export interface AutoAnnotateJob {
    uuid: string
    dataset_uuid: string
    /** The version the job writes to: it moves to the new modifiable version when its version is frozen. */
    dataset_version: number
    initial_dataset_version: number
    auto_annotate: AutoAnnotate
    auto_annotate_params: AutoAnnotateParams | null
    source_model_uuid: string | null
    /**
     * The `source` of the annotations the job writes: pass it in `include_sources` to `getAsset` or `listAssets`
     * with `include_annotations` to get them.
     */
    annotation_source: string
    filter: AutoAnnotateJobFilter
    sort: AutoAnnotateJobSort
    max_assets: number
    max_milli_compute_units: number | null
    status: AutoAnnotateJobStatus
    stop_reason: AutoAnnotateJobStopReason | null
    last_error: string | null
    total_assets: number
    succeeded_assets: number
    failed_assets: number
    skipped_assets: number
    pending_assets: number
    consumed_milli_compute_units: number
    created_at: string
    updated_at: string
    started_at: string | null
    finished_at: string | null
    heartbeat_at: string | null
}

export interface AutoAnnotateJobItem {
    ordinal: number
    asset_uuid: string
    status: AutoAnnotateJobItemStatus
    attempts: number
    milli_compute_units: number
    error: string | null
    updated_at: string | null
}

/** One page of a paginated list: `total` counts every match, `offset` is where this page starts. */
export interface Page<T> {
    items: T[]
    total: number
    limit: number | null
    offset: number
}

export interface ListAutoAnnotateJobsOptions {
    status?: AutoAnnotateJobStatus
    limit?: number
    offset?: number
    sort?: 'created_at' | 'updated_at'
    order?: 'asc' | 'desc'
}

export interface ListAutoAnnotateJobItemsOptions {
    status?: AutoAnnotateJobItemStatus
    limit?: number
    offset?: number
}

export interface WaitForAutoAnnotateJobOptions {
    /** Reject with a `TimeoutError` after this many milliseconds; default: wait as long as it takes. */
    timeoutMs?: number
    /** Fetch the job at least this often, in case a change event was lost; default 30 s. */
    pollIntervalMs?: number
}
