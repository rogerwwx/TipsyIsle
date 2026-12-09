import type { CompatSnapshot } from './contracts';

const LARGE_INLINE_IMAGE_BYTES = 16 * 1024;

function isLargeInlineImage(value: unknown): value is string {
    return typeof value === 'string' && value.startsWith('data:image/') && value.length > LARGE_INLINE_IMAGE_BYTES;
}

let cachedCharsInput: CompatSnapshot['assetCatalog']['characters'] | undefined;
let cachedActiveCharId = '';
let cachedCharsOutput: CompatSnapshot['assetCatalog']['characters'] | undefined;

/** 仅保留当前活跃角色卡的大图 Base64，避免把几十上百张未打开角色卡的原图克隆进 compat iframe。 */
export function slimCharactersForCompat(
    characters: CompatSnapshot['assetCatalog']['characters'],
    activeCharacterId: string,
): CompatSnapshot['assetCatalog']['characters'] {
    if (cachedCharsInput === characters && cachedActiveCharId === activeCharacterId && cachedCharsOutput) {
        return cachedCharsOutput;
    }
    let changed = false;
    const output = characters.map(card => {
        if (card.id === activeCharacterId || !isLargeInlineImage(card.image)) return card;
        changed = true;
        return { ...card, image: '' };
    });
    cachedCharsInput = characters;
    cachedActiveCharId = activeCharacterId;
    cachedCharsOutput = changed ? output : characters;
    return cachedCharsOutput;
}

let cachedPersonasInput: CompatSnapshot['personas'] | undefined;
let cachedActivePersonaId: string | null = null;
let cachedPersonasOutput: CompatSnapshot['personas'] | undefined;

/** 仅保留当前活跃人设的大图 Base64，减少跨 iframe 克隆与常驻内存。 */
export function slimPersonasForCompat(
    personas: CompatSnapshot['personas'],
    activePersonaId: string | null,
): CompatSnapshot['personas'] {
    if (cachedPersonasInput === personas && cachedActivePersonaId === activePersonaId && cachedPersonasOutput) {
        return cachedPersonasOutput;
    }
    let changed = false;
    const output = personas.map(persona => {
        if (persona.avatar_id === activePersonaId || !isLargeInlineImage(persona.image)) return persona;
        changed = true;
        return { ...persona, image: '' };
    });
    cachedPersonasInput = personas;
    cachedActivePersonaId = activePersonaId;
    cachedPersonasOutput = changed ? output : personas;
    return cachedPersonasOutput;
}

/** Resource payloads survive a chat switch in the same document, not a page reload. */
export interface SessionResources {
    characters: CompatSnapshot['assetCatalog']['characters'];
    presets: CompatSnapshot['assetCatalog']['presets'];
    personas: CompatSnapshot['personas'];
    extensions: CompatSnapshot['extensions'];
}
export type SessionSnapshot = Omit<CompatSnapshot, 'assetCatalog' | 'personas' | 'extensions'> & {
    assetCatalog: Omit<CompatSnapshot['assetCatalog'], 'characters' | 'presets'>;
};
export function sessionResources(snapshot: CompatSnapshot): SessionResources {
    return {
        characters: slimCharactersForCompat(snapshot.assetCatalog.characters, snapshot.character.id),
        presets: snapshot.assetCatalog.presets,
        personas: slimPersonasForCompat(snapshot.personas, snapshot.activePersonaId),
        extensions: snapshot.extensions,
    };
}
export function sessionSnapshot(snapshot: CompatSnapshot): SessionSnapshot {
    const { personas, extensions, assetCatalog, ...state } = snapshot;
    const { characters, presets, ...selection } = assetCatalog;
    return { ...state, assetCatalog: selection };
}
