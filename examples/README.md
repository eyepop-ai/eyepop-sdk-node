# Howto run the examples

## Preparation

In project root:

```shell
export EYEPOP_API_KEY=<your api key>
```

For a provisioned persistent worker session (a deprecated flow; pipeline mode is the default), also set:

```shell
export EYEPOP_PIPELINE_MODE=false
export EYEPOP_SESSION_UUID=<your session uuid>
```

## In Node

Build the local SDK before running examples that import from `src/eyepop/dist`:

```shell
npm --workspace @eyepop.ai/eyepop run build
```

For the SDK integration matrix used by CI, see the local command in `../CONTRIBUTING.md`.

```shell
npx tsx examples/node/pop_demo.ts \
  --pop person \
  --output \
  --localPath examples/example.jpg
```

To exercise a transient worker session with a prompted detection pop (the worker session flow, which is deprecated):

```shell
npm run demo:cpu-session
```

This creates a transient session with an `eyepop.grounding-dino.detect` pop, prompts for `person`, processes `examples/example.jpg`, prints the session and pipeline IDs, then deletes the transient session.

## With Webpack

```shell
cd examples/webpack
npm install
npm run dev
```

open http://localhost:8000/upload.html

or

open http://localhost:8000/ (the webcam page, `index.html`: a browser gives a page the camera only on `localhost` or https)

or

open http://localhost:8000/world-demo.html

(world coordinates from a live webcam or from a file, with a calibration panel. One control opens and closes the
camera - a selector of the cameras found while nothing is streaming, a Disconnect button while something is - and
whenever no stream holds the pipeline the preview itself takes a dropped image or video, run through the same Pop with
the same overlay and the same 3D tab. A dropped video is stepped by its own results rather than played at real time:
the preview is seeked to each prediction's timestamp and only then drawn, so the overlay always belongs to the frame
under it. The intrinsics are prefilled from whatever the source reports as its resolution and an assumed field of
view, which the page states plainly - neither a browser nor a file reports a focal length, so they are a starting point
to be replaced by a real calibration. Three features: a point cloud of the whole scene from a Pop with nothing in it
but `eyepop.depth.metric.large-landscape` asking for `toWorld`; per-person clouds from a segmenter and a component
finder with its erode exposed; and the distance in meters between each person's wrists, from 2d body points
back-projected through `eyepop.depth.metric.small-landscape`. A second tab draws the world coordinates in 3D with
three.js - skeletons, contours and point clouds - with controls for the camera's pose. Either view goes fullscreen from
a toggle overlaid on it.)

The build connects with `EYEPOP_API_KEY`, reads the endpoint's session, which is a pipeline mode session by default, and emits it as `eyepop-session.json`, so the key stays
on the build host and only the short lived session reaches the browser. Never place an EyePop API key in a
browser-delivered file.
