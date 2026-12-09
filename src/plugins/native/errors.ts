import type { PluginErrorCode, TriviumFailure } from '../../../packages/plugin-sdk/index.js';

export class PluginApiError extends Error {
    override readonly name = 'PluginApiError';
    constructor(readonly code: PluginErrorCode, message: string, readonly tdb?: TriviumFailure) { super(message); }
}
