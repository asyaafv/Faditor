# Petal photo editor

Edit your own photos in the browser: reshape, push, smooth, heal, change the background, adjust light.
Photos never leave the device. There is no server, account or analytics.

## Run

```
npm install   # first time only
npm start
```

| Command | What it does |
|---|---|
| `npm run build` | Type check and production build in `dist/` |
| `npm test` | Warp, brush, export and undo maths |
| `npm run test:browser` | Tries every tool in installed Chrome; pictures go to `shots/` (build first) |

`npm run test:browser -- --wait` also waits 65 s to prove nothing is sent later on.

## How it works

- **Order:** heal, smooth, light, then warp and background. All in one WebGL2 shader (`src/engine/shaders.ts`).
- **Reshape** (`face.ts`): sliders move MediaPipe face landmarks; a radial-basis fit turns those moves into a
  smooth 144×144 warp grid that is zero away from the face. Tests check it cannot fold at any slider mix.
- **Push** (`field.ts`): the brush edits its own warp grid, so Restore and undo are exact.
- **Still background:** only the person moves. The gap left behind is filled from the backdrop beside it.
- **Smoothing** (`imaging.ts`): a guided filter evens tone, then fine detail is added back.
- **Export** (`tiles.ts`): the same shader redraws the full-size photo in tiles. An untouched PNG export is
  pixel-identical. Camera and location data are not copied into saved files.

## Privacy

MediaPipe Tasks sends usage metrics to Google by default (its README, "Privacy Notice"). This app stops that twice:
`vite.config.ts` removes the address at build time, and fails the build if a new version moves it; and a content
security policy stops the page contacting any other site. Re-check both when upgrading `@mediapipe/tasks-vision`.

## Known limits

- Reshape uses one face, the largest. Strong side views may not be detected.
- Large pushes next to a patterned background leave a visible break in the pattern.
- Cut-outs are soft on fine loose hair, and small bits of old background can remain at clothing edges.
- Smoothing softens blemishes but does not remove them; use Spot heal.
- Colours are saved as sRGB, so very vivid wide-gamut phone colours are slightly reduced.
- HEIC photos are not supported; use JPG or PNG.

## Third-party parts

| Part | Licence |
|---|---|
| `@mediapipe/tasks-vision` 1.5.0 | Apache 2.0 |
| `face_landmarker.task` (BlazeFace short range, Face Mesh V2, Blendshape V2) | Apache 2.0, stated in each Google model card |
| `selfie_multiclass_256x256.tflite` | Apache 2.0, stated in the Google model card |
| React, Vite, Vitest | MIT |
| Nunito font | SIL Open Font License 1.1 |

Models come from `https://storage.googleapis.com/mediapipe-models/`. SHA-256:

```
64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff  face_landmarker.task
c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0  selfie_multiclass_256x256.tflite
```

TypeScript is pinned to 6.0.3 because the native 7.x compiler could not find its own files in this deep Windows folder.
