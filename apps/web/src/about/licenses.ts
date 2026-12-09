/**
 * Third-party notices of the "About" screen. Source of truth: `packages/assets/LICENSES.md`,
 * `packages/assets/ml/models.md`, `packages/assets/geo/ATTRIBUTION.md`,
 * `packages/assets/luts/LICENSES.md` and the runtime dependencies of the shipped packages.
 * Names, versions, licence ids and URLs are data (not translated); the descriptions are dictionary
 * keys.
 */
import gplTextUrl from '@trip-pack/assets/licenses/GPL-3.0.txt?url';
import lgplTextUrl from '@trip-pack/assets/licenses/LGPL-3.0.txt?url';
import interOflTextUrl from '@trip-pack/assets/licenses/OFL-1.1-Inter.txt?url';

import type { MessageKey } from '../app/i18n/ru';

/** A link shown with a notice. */
export type NoticeLink = {
  readonly labelKey: MessageKey;
  readonly href: string;
  /** `{name}` of the label (several sources of one notice). */
  readonly name?: string;
};

/** One third-party component (data, model, library) and its licence. */
export type LicenseNotice = {
  readonly id: string;
  readonly name: string;
  /** SPDX-style licence id as shown to the user. */
  readonly license: string;
  /** What the component does in the app. */
  readonly noteKey: MessageKey;
  readonly links: ReadonlyArray<NoticeLink>;
};

const CC_BY_4 = 'https://creativecommons.org/licenses/by/4.0/';

/** Data, models and their runtimes (prd 3.10: GeoNames attribution is mandatory, CC BY 4.0). */
export const DATA_AND_MODEL_NOTICES: ReadonlyArray<LicenseNotice> = [
  {
    id: 'geonames',
    name: 'GeoNames cities15000',
    license: 'CC BY 4.0',
    noteKey: 'about.notice.geonames',
    links: [
      { labelKey: 'about.link.source', href: 'https://www.geonames.org/' },
      { labelKey: 'about.link.license', href: CC_BY_4 },
    ],
  },
  {
    id: 'clip',
    name: 'OpenAI CLIP ViT-B/32 (ONNX int8, Xenova)',
    license: 'MIT',
    noteKey: 'about.notice.clip',
    links: [
      { labelKey: 'about.link.license', href: 'https://github.com/openai/CLIP/blob/main/LICENSE' },
    ],
  },
  {
    id: 'laion-aesthetic',
    name: 'LAION-Aesthetics Predictor V1 (ViT-B/32)',
    license: 'MIT',
    noteKey: 'about.notice.aesthetic',
    links: [
      {
        labelKey: 'about.link.license',
        href: 'https://github.com/LAION-AI/aesthetic-predictor/blob/main/LICENSE',
      },
    ],
  },
  {
    id: 'mediapipe-models',
    name: 'MediaPipe BlazeFace (full-range) · Face Landmarker',
    license: 'Apache-2.0',
    noteKey: 'about.notice.faces',
    links: [
      {
        labelKey: 'about.link.source',
        href: 'https://developers.google.com/edge/mediapipe/solutions/vision/face_landmarker#models',
      },
    ],
  },
  {
    id: 'sface',
    name: 'SFace face recognition (OpenCV Zoo, face_recognition_sface_2021dec)',
    license: 'Apache-2.0',
    noteKey: 'about.notice.sface',
    links: [
      {
        labelKey: 'about.link.license',
        href: 'https://github.com/opencv/opencv_zoo/blob/eb9f4f2d4b79b58e5513b5d25d5f0243a8357bf4/models/face_recognition_sface/LICENSE',
      },
    ],
  },
  {
    id: 'mediapipe-tasks',
    name: 'MediaPipe Tasks Vision 1.3.0',
    license: 'Apache-2.0',
    noteKey: 'about.notice.mediapipe',
    links: [
      {
        labelKey: 'about.link.notice',
        href: 'https://www.npmjs.com/package/@mediapipe/tasks-vision/v/1.3.0?activeTab=code',
      },
    ],
  },
  {
    id: 'onnxruntime-web',
    name: 'ONNX Runtime Web 1.31.1',
    license: 'MIT',
    noteKey: 'about.notice.onnx',
    links: [{ labelKey: 'about.link.source', href: 'https://github.com/microsoft/onnxruntime' }],
  },
  {
    id: 'libheif',
    name: 'libheif-js 1.23.5 (libheif 1.23.5, libde265 1.0.15)',
    license: 'LGPL-3.0',
    noteKey: 'about.notice.libheif',
    links: [
      {
        labelKey: 'about.link.sourceOf',
        name: 'libheif-js',
        href: 'https://github.com/catdad-experiments/libheif-js/tree/v1.23.5',
      },
      {
        labelKey: 'about.link.sourceOf',
        name: 'libheif',
        href: 'https://github.com/strukturag/libheif/tree/v1.23.5',
      },
      {
        labelKey: 'about.link.sourceOf',
        name: 'libde265',
        href: 'https://github.com/strukturag/libde265/tree/v1.0.15',
      },
      { labelKey: 'about.link.lgplText', href: lgplTextUrl },
      { labelKey: 'about.link.gplText', href: gplTextUrl },
    ],
  },
  {
    id: 'luts',
    name: 'LUT warm / cinematic / film',
    license: 'CC0-1.0',
    noteKey: 'about.notice.luts',
    links: [],
  },
  {
    // prd 3.22.1: self-hosted UI font, licence text shipped with the app.
    id: 'inter',
    name: 'Inter 4.1 (InterVariable)',
    license: 'OFL-1.1',
    noteKey: 'about.notice.font',
    links: [
      { labelKey: 'about.link.source', href: 'https://github.com/rsms/inter/tree/v4.1' },
      { labelKey: 'about.link.oflText', href: interOflTextUrl },
    ],
  },
];

function library(id: string, name: string, license: string, href: string): LicenseNotice {
  return {
    id,
    name,
    license,
    noteKey: 'about.notice.library',
    links: [{ labelKey: 'about.link.source', href }],
  };
}

/** Other runtime libraries shipped in the bundle. */
export const LIBRARY_NOTICES: ReadonlyArray<LicenseNotice> = [
  library('react', 'React, React DOM', 'MIT', 'https://github.com/facebook/react'),
  library('zustand', 'Zustand', 'MIT', 'https://github.com/pmndrs/zustand'),
  library('zod', 'Zod', 'MIT', 'https://github.com/colinhacks/zod'),
  library('exifr', 'exifr', 'MIT', 'https://github.com/MikeKovarik/exifr'),
  library('mediabunny', 'Mediabunny', 'MPL-2.0', 'https://github.com/Vanilagy/mediabunny'),
  library('client-zip', 'client-zip', 'MIT', 'https://github.com/Touffy/client-zip'),
  library('comlink', 'Comlink', 'Apache-2.0', 'https://github.com/GoogleChromeLabs/comlink'),
  library('idb', 'idb', 'ISC', 'https://github.com/jakearchibald/idb'),
];
