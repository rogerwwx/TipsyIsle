// 加载插件前创建唯一的宿主通信入口。
export const prepare = `((bridge) => {
    delete globalThis.__tipsy_bridge__;
    const parse = JSON.parse, serialize = JSON.stringify, freeze = Object.freeze, values = Object.values, isFrozen = Object.isFrozen, GuestError = Error;
    const immutable = value => {
        if (value && typeof value === 'object' && !isFrozen(value)) { freeze(value); for (const child of values(value)) immutable(child); }
        return value;
    };
    const call = async (method, args) => {
        const encoded = serialize(args ?? null);
        let result;
        try { result = await bridge(method, encoded); }
        catch (reason) {
            if (typeof reason !== 'string') throw reason;
            const fault = parse(reason), error = new GuestError(fault.message);
            error.name = 'PluginApiError'; error.code = fault.code; if (fault.tdb) error.tdb = immutable(fault.tdb); throw error;
        }
        return immutable(parse(result));
    };
    const ns = (name, methods, returnsVoid = []) => Object.fromEntries(methods.map(method => [method, args => {
        const result = call(name + '.' + method, args);
        return returnsVoid.includes(method) ? result.then(() => undefined) : result;
    }]));
    return async (exports, mode, inputText, apiText) => {
        const input = immutable(parse(inputText));
        const definition = exports?.default;
        if (mode === 'tdbHook') {
            const table = definition?.tdbHooks;
            const hook = table && Object.hasOwn(table, input.name) ? table[input.name] : undefined;
            if (!hook || !Object.hasOwn(hook, input.stage) || typeof hook[input.stage] !== 'function') throw new Error('数据库检索钩子未导出');
            const result = hook[input.stage](input.value);
            if (result && typeof result.then === 'function') throw new Error('数据库检索钩子必须同步返回');
            return serialize(result ?? null);
        }
        if (mode === 'migrate' || mode === 'verify' && input.migration) {
            if (typeof definition !== 'function') throw new Error('迁移入口必须默认导出函数');
            return mode === 'verify' ? 'null' : serialize(await definition(input));
        }
        if (!definition || typeof definition !== 'object') throw new Error('插件入口必须默认导出插件定义');
        const callable = (value, name) => { if (typeof value !== 'function') throw new Error('缺少插件入口：' + name); return value; };
        if (mode === 'verify') {
            if (input.attachment) { callable(definition.prepare,'prepare'); callable(definition.compile,'compile'); return 'null'; }
            for (const hook of ['personaImage','indexReferences','mediaLabels']) if (input[hook]) callable(definition[hook], hook);
            for (const id of input.commands) callable(definition.commands?.[id], id);
            if (input.events.includes('story.replySaved')) callable(definition.onReplySaved, 'onReplySaved');
            if (input.events.includes('story.replyCheckpoint')) callable(definition.onReplyCheckpoint, 'onReplyCheckpoint');
            if (input.events.includes('story.routeChanged')) callable(definition.onRouteChanged, 'onRouteChanged');
            if (input.events.includes('story.changed')) callable(definition.onStoryChange, 'onStoryChange');
            if (input.generation) callable(definition.contribute, 'contribute');
            for (const stage of input.pipeline) callable(definition[stage], stage);
            for (const tool of input.tools) callable(definition.tools?.[tool], tool);
            for (const service of input.services) for (const method of service.methods) callable(definition.services?.[service.id]?.[method], service.id + '.' + method);
            return 'null';
        }
        if (mode === 'personaImage' || mode === 'indexReferences' || mode === 'mediaLabels') return serialize(await callable(definition[mode], mode)(input));
        if (mode === 'prepareAttachment' || mode === 'compileAttachment') return serialize(await definition[mode === 'prepareAttachment' ? 'prepare' : 'compile'](input));
        const { context, settings, hostApi, checkImageReference, referenceIndex } = parse(apiText), modern = hostApi !== '1.0.0';
        if (mode === 'memoryRecall') {
            const scoped = immutable({hostApi, settings, story: {...ns('story',['getMessage']), readMessages: (options = {}) => call('story.readMessages',options)}});
            return serialize(await callable(definition.memoryRecall,mode)(scoped,input) ?? null);
        }
        const director = hostApi === '1.2.0';
        const writes = ['command', 'replySaved', 'storyChanged', 'service', 'job', 'mediaAction', 'checkpoint'].includes(mode);
        const api = immutable({ hostApi, context: modern ? context : { story: context.story, target: context.target }, settings,
            story: { ...ns('story', ['getMessage']), readMessages: (options = {}) => call('story.readMessages', options),
                ...(modern && { memory: (options = {}) => call('story.memory', options) }),
                ...(director && ns('story', ['participants','visualSources','inlinePlan','replyAttachment','latestContinuation'])),
                ...(referenceIndex && ns('story',['referenceIndex'])),
                ...(modern && { ...ns('story', ['listRoutes', 'tree', 'version', 'readPage', 'readText', 'search', 'state', ...(writes ? ['preview', 'commit', 'undo'] : []),
                        ...(mode === 'command' ? ['open'] : [])], ['open']), listChats: (options = {}) => call('story.listChats', options),
                    changes: (options = {}) => call('story.changes', options) }) },
            storage: { ...ns('storage', ['read', ...(modern ? ['readAt', ...(writes ? ['patchAt', 'patchDevice'] : [])] : [])]), ...(writes && {
                patch: (scope, patch) => call('storage.patch', { scope, patch }).then(() => undefined) }) },
            ...(modern && { assets: ns('assets', ['list', 'get', 'entries', 'entry', ...(writes ? ['preview', 'commit', 'undo'] : [])]),
                tdb: { ...ns('tdb', ['request', 'requestRaw', 'consoleRaw', 'cancel', 'query', 'prepare', ...(writes && mode !== 'checkpoint' ? ['mutate'] : [])]),
                    executePrepared: ({ prepared, parameters, requestId, timeoutMs }) => call('tdb.query', { database: prepared.database, query: prepared.query, parameters, requestId, timeoutMs }) },
                host: ns('host', ['capabilities']), index: ns('index', writes ? ['search', 'put', 'remove'] : ['search'], ['put', 'remove']) }),
            ...(modern && writes && { models: ns('models', ['connections', 'start', ...(checkImageReference ? ['checkImageReference'] : [])]), tasks: ns('tasks', ['read', 'cancel', 'embeddings', ...(director ? ['await'] : [])], ['cancel']), network: ns('network', ['request', 'download']),
                ...(director && { jobs: ns('jobs', ['schedule', 'awaitReply']),replyMedia:ns('replyMedia',['developing'],['developing']), backgroundMedia:ns('backgroundMedia',['submit','read','list','cancel'],['cancel']) }),
                media: { ...ns('media', ['put', 'remove', 'read', ...(director ? ['stats','reclaim','imagePrompt'] : [])], ['remove']), list: (options = {}) => call('media.list', options) },
                ...(mode !== 'service' && { services: ns('services', ['list', 'call']) }) }),
            ...(mode === 'command' && { ui: { ...(director && ns('ui', ['export'], ['export'])), replaceDraft: text => call('ui.replaceDraft', text).then(() => undefined) } }),
            resources: { readText: path => call('resources.read', path) }, log: text => call('log', text).then(() => undefined),
        });
        let value;
        if (mode === 'command') value = await callable(definition.commands?.[input.id], input.id)(api, input);
        else if (mode === 'replySaved') value = await callable(definition.onReplySaved, 'onReplySaved')(api, input);
        else if (mode === 'checkpoint') value = await callable(definition.onReplyCheckpoint, 'onReplyCheckpoint')(api, input);
        else if (mode === 'job') value = await callable(definition.onJob, 'onJob')(api, input);
        else if (mode === 'mediaAction') value = await callable(definition.onMediaAction, 'onMediaAction')(api, input);
        else if (mode === 'routeChanged') value = await callable(definition.onRouteChanged, 'onRouteChanged')(api, input);
        else if (mode === 'storyChanged') value = await callable(definition.onStoryChange, 'onStoryChange')(api, input);
        else if (mode === 'service') value = await callable(definition.services?.[input.id]?.[input.method], input.method)(api, input);
        else if (mode === 'tool') value = await callable(definition.tools?.[input.id], input.id)(api, input);
        else value = await callable(definition[mode], mode)(api, input);
        return serialize(value ?? null);
    };
})(globalThis.__tipsy_bridge__)`;
