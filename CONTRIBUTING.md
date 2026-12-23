# Contributing

## Local verification

Build the source SDK before running tests that import `src/eyepop`, because the package entrypoint resolves to `src/eyepop/dist/eyepop.index.js`.

```shell
npm --workspace @eyepop.ai/eyepop run build
npx jest --runInBand --testPathIgnorePatterns="<rootDir>/.worktrees"
```

## Session integration

`npm run smoke:pipeline` runs the pipeline mode smoke (`scripts/pipeline-smoke.mjs`): two jobs on the pipeline API, no session created. Set `EYEPOP_API_KEY` and pick the environment with `EYEPOP_ENV` or `--environment`; `--help` lists the options. The `Node Pipeline Smoke` workflow runs it on pushes to `main` and on PRs that touch `src/eyepop`.

Run the session matrix locally before dispatching the `SDK Integration` workflow. Copy `.env.example` to `.env` and set `EYEPOP_API_KEY` to a key for the account you want to exercise; the smoke script loads `.env` when the variable is not already exported.

```shell
node scripts/session-smoke.mjs \
  --scenario all-transient \
  --sdk-module ./src/eyepop/dist/eyepop.index.js \
  --session-name "node-local-$(date +%s)" \
  --session-ready-timeout-seconds 180 \
  --gpu-image tests/test.jpg \
  --gpu-ability eyepop.person:latest \
  --gpu-expected-class person \
  --gpu-min-objects 1 \
  --gpu-min-confidence 0.5 \
  --second-image tests/test.jpg \
  --second-pop-file tests/fixtures/pops/grounding-dino-detect-person.json \
  --second-expected-class person \
  --second-min-objects 1 \
  --second-min-confidence 0.3 \
  --vlm-image tests/test.jpg \
  --vlm-ability eyepop-ai-eyepop-basic.describe.image:latest \
  --vlm-expected-class description \
  --vlm-min-objects 0 \
  --vlm-min-confidence 0 \
  --vlm-min-texts 1 \
  --summary-json /tmp/node-sdk-integration.json
```

For the VLM-only slice, change `--scenario all-transient` to `--scenario vlm-direct`. Add `--environment <name>` to target another environment instead of the default. `node scripts/session-smoke.mjs --help` lists every option.

The smoke deletes only the transient sessions its own `POST /v1/sessions` calls returned and that did not exist before each scenario connected; a session it reused stays. `--cleanup-preexisting` is different: it deletes every transient session of the user before each scenario, including sessions other clients are using at that moment. The fixture users (`basic`, `pro`) are shared with eyepop-sdk-python CI, the VLM smokes and agent runs, so use the flag only by hand, on an account nobody else uses, and never in CI. The script refuses it when `CI=true`.

Pops that depend on account-private abilities are not documented here — point the `--*-ability` and `--*-pop-file` flags at fixtures your own account owns.
