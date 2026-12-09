export function googleSpeakerName(name?: string, names?: { userName: string; charName: string }): string | undefined;
export function prefixGoogleText(text: string, name?: string): string;
export function mergeGoogleTurns<T extends { role: string; parts: object[] }>(contents: T[]): T[];
