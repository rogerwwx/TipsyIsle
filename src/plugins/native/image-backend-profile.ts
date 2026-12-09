import type { DirectorBackendCapabilities, ModelConnection } from '../../../packages/plugin-sdk/index.js';

type Profile = NonNullable<DirectorBackendCapabilities['backendProfile']>;

function isGptImageAlias(model: string) {
    const name = model.normalize('NFKC').toLowerCase().replace(/[`\u200b]/g, '').replace(/[\s_\p{Dash_Punctuation}]+/gu, '-');
    if (/gpt-?image/.test(name)) return true;
    const alias = name.split('/').at(-1) ?? '';
    return /^(?:gpt-?2\.[56](?:-?(?:sunburst|flare))?|sunburst|flare)(?:-\d+(?:\.\d+)?k)?$/.test(alias);
}

export function profileFor(image?: ModelConnection): Profile | undefined {
    if (!image?.kinds.includes('image')) return;
    if (image.providerKind === 'comfyui' && image.workflowProfiles && !image.workflowProfiles.some(workflow => workflow.slots.includes('prompt'))) return;
    const capability = image.backendCapabilities;
    if (capability?.backendProfile) return capability.backendProfile;
    if (capability?.promptStyle) return capability.promptStyle === 'tag' ? 'workflow-tag' : 'workflow-natural';
    const model = image.model.trim();
    if (image.providerKind === 'novelai' && image.imageCapabilities?.includes('spatialActors')) {
        if (/^nai-diffusion-5-full-medium$/i.test(model)) return 'nai5-medium';
        if (!image.imageCapabilities.includes('negativePrompt')) return;
        if (/^nai-diffusion-5-(full|curated)$/i.test(model)) return 'nai5';
        if (/^nai-diffusion-4-5-(full|curated(?:-preview)?)$/i.test(model)) return 'nai45';
    }
    if (image.providerKind === 'openai' && isGptImageAlias(model)) return 'gpt-image';
    if (image.providerKind === 'gemini' && /image|banana/i.test(model)) return 'gemini-image';
    if (image.providerKind === 'openai' && /nano[-_ ]?banana|gemini.*image/i.test(model)) return 'gemini-image';
    if (image.providerKind === 'openai' && /(?:^|[/:_-])(?:flux(?:[.\d_-]|$)|seedream)/i.test(model)) return 'workflow-natural';
    if (['comfyui', 'openai'].includes(image.providerKind ?? '') && /(?:^|[/:_-])krea[-_ ]?2(?:[.\d_-]|$)|moodykrea2/i.test(model)) return 'krea2';
}
