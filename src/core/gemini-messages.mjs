export function googleSpeakerName(name, names) {
    if (name === 'example_user') return names?.userName;
    if (name === 'example_assistant') return names?.charName;
    return name;
}

export function prefixGoogleText(text, name) {
    const prefix = name ? `${name}: ` : '';
    return text && prefix && !text.startsWith(prefix) ? prefix + text : text;
}

export function mergeGoogleTurns(contents) {
    const merged = [];
    for (const turn of contents) {
        const previous = merged.at(-1);
        if (previous?.role !== turn.role || !previous?.parts || !turn.parts) {
            merged.push({ ...turn, parts: turn.parts?.slice() });
            continue;
        }
        for (const part of turn.parts) {
            const last = previous.parts.at(-1);
            if (plainText(last) && plainText(part)) {
                previous.parts[previous.parts.length - 1] = { text: `${last.text}\n\n${part.text}` };
            } else {
                previous.parts.push(part);
            }
        }
    }
    return merged;
}

function plainText(part) {
    return part && Object.keys(part).length === 1 && typeof part.text === 'string' && part.text;
}
