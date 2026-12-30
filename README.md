# Petal photo editor

Edit your own photos in the browser: reshape, push, smooth, heal, remove, makeup, eyes, hair, background and light.
With several people in a photo, tap a face to edit just that person (up to six).
Photos never leave the device. There is no server, account or analytics.

## Run

```
npm install   # first time only
npm start
```

| Command | What it does |
|---|---|
| `npm run build` | Type check and production build in `dist/` |
| `npm test` | Warp, brush, makeup shape, hair, cutout, export and undo maths |
| `npm run test:browser` | Tries every tool in installed Chrome; pictures go to `shots/` (build first) |

`npm run test:browser -- --wait` also waits 65 s to prove nothing is sent later on.

## On your phone

Open https://asyaafv.github.io/Faditor/ on Wi-Fi (the first visit downloads about 75 MB).

- **iPhone:** in Safari, Share, then Add to Home Screen.
- **Android:** in Chrome, the menu, then Install app or Add to Home screen.

Once the start screen says "Ready to use offline", it works without internet. Every push to `main` is tested and
published by `.github/workflows/pages.yml`. Updates appear after closing the app fully and opening it again.

## How it works

- **Order:** heal, hair, skin, makeup and eyes, light, then background. Everything is read through the warp, in one WebGL2 shader (`src/engine/shaders.ts`).
- **Reshape** (`face.ts`): sliders move MediaPipe face landmarks; a radial-basis fit turns those moves into a
  smooth 144×144 warp grid that is zero away from the face. Tests check it cannot fold at any slider mix.
- **Smile** (Reshape tab): bends the lips, lifting the corners, cheeks and lower lids together. It does not open the mouth.
- **Lip length and brow thickness** (Reshape tab): sliders beside the other face shapes. **Whiten teeth** is under Makeup, Lips.
- **Foundation colour** (Makeup, Base): your own skin tone, a ready shade or any colour; Shade then fine-tunes it.
- **Move features** (Reshape tab): eyes, brows, nose and lips can be shifted up, down, left or right through the same warp.
  Extreme mixes that would fold the picture are eased off automatically.
- **Body** (`body.ts`): each person is narrowed around their own middle from the shoulders down. The Slim brush in Push
  does the same for one spot, such as an arm.
- **Slim double chin:** draws the area under the jaw up and evens out its shading.
- **Remove** (`remove.ts`): covers a marked item with whole pieces of what is nearby, matched by colour and detail.
- **Undo** (`history.ts`): each person has their own trail. Undo reaches the chosen person's changes and shared ones
  (background, light, Push, Remove, heal), never someone else's.
- **Gallery** (`store.ts`): every saved photo is also kept in the browser's IndexedDB on the device, never sent anywhere.
- **People** (`owner.ts`): hair and skin are assigned to the face they belong to by growing outwards from each
  face and stopping at colour edges. Reshaping one person pins the faces around them.
- **Cutout** (`matte.ts`): MODNet separates people from the background at 512 px, then the edge is snapped to
  the photo. Keep and Remove brushes correct it by hand.
- **Makeup and eyes** (`makeup.ts`): each product is a mask drawn from the landmarks, coloured in the shader so
  the skin's own light and texture show through.
- **Hair** (`hair.ts`): colour keeps the original light and dark, Smooth frizz averages along the strands,
  Tidy flyaways fills in backdrop just outside the hair, Volume lifts the crown.
- **Brushes** keep their size on screen, so zooming in gives finer control.
- **Push** (`field.ts`): the brush edits its own warp grid, so Restore and undo are exact.
- **Still background:** only the person moves. The gap left behind is filled from the backdrop beside it.
- **Smoothing** (`imaging.ts`): a guided filter evens tone, then fine detail is added back.
- **Export** (`tiles.ts`): the same shader redraws the full-size photo in tiles. An untouched PNG export is
  pixel-identical. Camera and location data are not copied into saved files.
- **Offline** (`pwa/sw.js`): keeps every built file on the device, checked by SHA-256. It is not used by `npm start`.

## Privacy

MediaPipe Tasks sends usage metrics to Google by default (its README, "Privacy Notice"). This app stops that twice:
`vite.config.ts` removes the address at build time, and fails the build if a new version moves it; and a content
security policy stops the page contacting any other site. Re-check both when upgrading `@mediapipe/tasks-vision`.

## Known limits

- Strong side views may not be detected.
- Hair tools change colour, shine, frizz and volume. They cannot give a new cut or turn straight hair curly.
- Light hair colours on dark hair can miss thin ends and leave a faint glow at the outline.
- Slimming next to straight lines, such as door frames or tiles, can leave small breaks in them.
- Remove copies what is nearby. Large items, or people in front of busy backgrounds, leave visible joins.
- The gallery is lost if the browser's data is cleared or the app is removed.
- Makeup follows the face, not what is in front of it: it can show over glasses or a hand.
- Tidy flyaways blurs a thin strip of patterned background around the hair.
- On small faces, eye and lash detail is limited by the photo.
- Large pushes next to a patterned background leave a visible break in the pattern.
- Cut-outs are soft on fine loose hair, and small bits of old background can remain at clothing edges.
- Smoothing softens blemishes but does not remove them; use Spot heal.
- Colours are saved as sRGB, so very vivid wide-gamut phone colours are slightly reduced.
- If a device cannot hold a photo at full size, it is edited and saved at a smaller size, and the app says so.
- HEIC photos are not supported; use JPG or PNG.

## Third-party parts

| Part | Licence |
|---|---|
| `@mediapipe/tasks-vision` 1.5.0 | Apache 2.0 |
| `face_landmarker.task` (BlazeFace short range, Face Mesh V2, Blendshape V2) | Apache 2.0, stated in each Google model card |
| `selfie_multiclass_256x256.tflite` | Apache 2.0, stated in the Google model card |
| `modnet.onnx` (MODNet, ONNX version from `Xenova/modnet` on Hugging Face) | Apache 2.0 |
| `onnxruntime-web` | MIT |
| React, Vite, Vitest | MIT |
| Nunito font | SIL Open Font License 1.1 |

The first two models come from `https://storage.googleapis.com/mediapipe-models/`. SHA-256:

```
64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff  face_landmarker.task
c6748b1253a99067ef71f7e26ca71096cd449baefa8f101900ea23016507e0e0  selfie_multiclass_256x256.tflite
07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9  modnet.onnx
```

TypeScript is pinned to 6.0.3 because the native 7.x compiler could not find its own files in this deep Windows folder.
