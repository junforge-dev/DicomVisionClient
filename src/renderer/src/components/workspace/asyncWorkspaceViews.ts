import { lazyViewerPane } from '../../lazyViewerPane'

export const CompareStackView = lazyViewerPane('CompareStackView', () => import('../viewer/views/CompareStackView.vue'))
export const FourDView = lazyViewerPane('FourDView', () => import('../viewer/views/FourDView.vue'))
export const LayoutView = lazyViewerPane('LayoutView', () => import('../viewer/views/LayoutView.vue'))
export const MprView = lazyViewerPane('MprView', () => import('../viewer/views/MprView.vue'))
export const MontageView = lazyViewerPane('MontageView', () => import('../viewer/views/MontageView.vue'))
export const PetCtFusionView = lazyViewerPane('PetCtFusionView', () => import('../viewer/views/PetCtFusionView.vue'))
export const StackView = lazyViewerPane('StackView', () => import('../viewer/views/StackView.vue'))
export const DicomTagView = lazyViewerPane('DicomTagView', () => import('../viewer/views/DicomTagView.vue'))
export const VolumeView = lazyViewerPane('VolumeView', () => import('../viewer/views/VolumeView.vue'))
