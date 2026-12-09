/** The pinned template plugin exposes the complete faker module, including its
 * locale instances (faker.fakerZH_CN), not just the default English generator. */
let modulePromise: Promise<typeof import('@faker-js/faker')> | undefined;
let loadedModule: typeof import('@faker-js/faker') | undefined;
export function loadTemplateFaker(): Promise<typeof import('@faker-js/faker')> {
    return modulePromise ??= import('@faker-js/faker').then(mod => {
        loadedModule = mod;
        return mod;
    });
}
export function peekTemplateFaker(): typeof import('@faker-js/faker') | undefined {
    return loadedModule;
}
/** 仅在模板源码中显式引用 faker 时才触发动态加载，避免无用时常驻 ~22 MB 多语料包。 */
export function templateUsesFaker(source: string): boolean {
    return /\bfaker\b/.test(source);
}
