# Face test fixtures (task T14)

Photos from Wikimedia Commons under **public domain / CC0**, downscaled to tier-2 size (512 px long side, prd 3.2.2)
with Pillow (Lanczos, JPEG q90, no EXIF). Nothing from `fixtures/private/`. Used by `test/faces.browser.test.ts`
(real MediaPipe models); the face-free cases reuse the synthetic `test/fixtures/ml/*.png`.

| File | Content | Source | Author | Licence | sha256 |
|---|---|---|---|---|---|
| `one_open.jpg` | 1 face, close-up, eyes open, slight smile | [Red Hair Woman.jpg](https://commons.wikimedia.org/wiki/File:Red_Hair_Woman.jpg) | Vanessa Teves | CC0 1.0 | `76346674017bcf93e4acc690f1140f21e587f95ed4d8836427ed0ec33e144a9d` |
| `one_smile_closed.jpg` | 1 small face, broad smile, eyes closed | [Closed eye smile in field (Unsplash).jpg](https://commons.wikimedia.org/wiki/File:Closed_eye_smile_in_field_(Unsplash).jpg) | Priscilla Du Preez (Unsplash) | CC0 1.0 | `302a3b47ea915c02f194cc39966569591fbd70589fabbe106b147bcfb6614d34` |
| `statue_closed.jpg` | 1 sculpted face, eyes closed, no smile | [Face with closed eyes, Swan Centre, Leatherhead.jpg](https://commons.wikimedia.org/wiki/File:Face_with_closed_eyes,_Swan_Centre,_Leatherhead.jpg) | Mertbiol | CC0 1.0 | `cf0693eb788602508a2f4f7d8f14fdb6df1d2398e8a1414a743244404450aea9` |
| `group6.jpg` | 6 small faces (full group shot), mostly smiling | [Expedition 49 crew portrait (2).jpg](https://commons.wikimedia.org/wiki/File:Expedition_49_crew_portrait_(2).jpg) | NASA / Robert Markowitz | Public domain (US government work) | `736bb77b14f27f09bddc85d696fe48b349eb5799bbf916151bae1a6a5569bf6b` |
| `group6_heads.jpg` | Same, cropped to the heads (box 60,100–920,420 of the 960 px rendition) | same | same | Public domain | `85718021a36a0a8b96d7af3a9aca696db1cc1e52500287974ae15d0f5dec19a2` |

Hand-labelled face centers for the box checks are in the test (`FACE_CENTERS`).
NASA images: public domain, but NASA's [media guidelines](https://www.nasa.gov/nasa-brand-center/images-and-media/)
ask not to imply endorsement; used here only as test input, never shipped.
