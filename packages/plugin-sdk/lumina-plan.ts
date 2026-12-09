import type { ImageModelRequest, MediaRef } from './director';
import type { ContentMode } from './lumina-content';

export const ratings = ['safe', 'suggestive', 'explicit'] as const;
export type Rating = typeof ratings[number];
export function permitsRating(mode: ContentMode, rating?: Rating) {
    return mode === 'nsfw' || rating === 'safe' || (mode === 'suggestive' && rating === 'suggestive');
}
export interface LuminaFrame { index: number; anchor: string; rawShot?:string; rating?: Rating; paragraph?: number; group?: string; state: 'queued' | 'standby' | 'invalid'; reason?: string; model?: string; profile?: string; providerKind?: string; request?: ImageModelRequest; referencePlan?: {actors: {name:string; single?: MediaRef}[]} }
export interface LuminaPlan { revision: string; profile: string; providerKind?: string; model: string; style: string; warnings: string[]; frames: LuminaFrame[] }
