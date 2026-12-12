import { link as biliLink } from '../../bilibili/src/video.js'
export const link = (v: Parameters<typeof biliLink>[0] & { url?: string }) => v.url || biliLink(v)
export * from '../../bilibili/src/video.js'
