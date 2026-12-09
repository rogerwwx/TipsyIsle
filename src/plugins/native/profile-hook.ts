import type { PluginDefinition } from '../../../packages/plugin-sdk/index.js';
import { assertPluginActive, bindPluginTask, loadPluginPackage, type InstalledPlugin } from './catalog';
import { legacyProfile } from './profile-extensions';
import { callVm } from './vm-client';
import { vmLimits } from './vm-protocol';
import { PluginApiError } from './errors';

export async function runProfileHook<Hook extends 'personaImage'|'indexReferences'|'mediaLabels'>(plugin:InstalledPlugin, hook:Hook, input:Parameters<NonNullable<PluginDefinition[Hook]>>[0], signal?:AbortSignal):Promise<unknown> {
    assertPluginActive(plugin);
    const declared = hook === 'mediaLabels'?plugin.manifest.mediaLabels:hook === 'personaImage' ? plugin.manifest.personaImage : plugin.manifest.referenceIndex;
    if (!declared) {
        if (legacyProfile(plugin)) throw Error('请更新浮光插件后再绑定参考图或重建索引；已有记录仍可查看。');
        throw Error('插件未声明此扩展');
    }
    const task = bindPluginTask(plugin,vmLimits.commandWall,signal);
    try {
        if (JSON.stringify(input).length > vmLimits.packet) throw new PluginApiError('QUOTA_EXCEEDED','扩展输入超出单次沙箱配额');
        const pkg = await loadPluginPackage(plugin);
        return await callVm({mode:hook,code:pkg.code,input},task.signal);
    } finally { task.close(); }
}
