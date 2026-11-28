import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { parse } from 'yaml';
import semver from 'semver';

const root = fileURLToPath(new URL('../', import.meta.url));
const workflow = parse(await readFile(join(root, '.github/workflows/build-apk.yml'), 'utf8'));
const packages = JSON.parse(await readFile(join(root, 'package-lock.json'), 'utf8')).packages;
const steps = workflow.jobs.apk.steps;

async function temporary(t) {
    const directory = await mkdtemp(join(tmpdir(), 'tipsy-android-workflow-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    return directory;
}

test('锁文件完整记录 Tauri、esbuild、Rollup 的平台可选包，且不混用版本', () => {
    for (const name of ['@tauri-apps/cli', 'esbuild', 'rollup']) {
        const parent = packages[`node_modules/${name}`];
        for (const [optional, version] of Object.entries(parent.optionalDependencies)) {
            const entry = packages[`node_modules/${optional}`];
            assert.ok(entry, `${name} 缺少 ${optional}`);
            assert.ok(semver.satisfies(entry.version, version), `${optional} 版本不匹配`);
            assert.equal(entry.optional, true);
            assert.match(entry.resolved, /^https:\/\/registry\.npmjs\.org\//);
            assert.match(entry.integrity, /^sha512-/);
        }
    }
});

test('自动与手动默认构建 release，并在 Android 编译前检查原生依赖和测试', () => {
    assert.equal(workflow.on.workflow_dispatch.inputs.build_type.default, 'release');
    assert.equal(workflow.jobs.apk.env.BUILD_TYPE, "${{ inputs.build_type || 'release' }}");
    assert.ok(steps.some(step => step.run?.includes('npm ci --include=optional')));
    const buildIndex = steps.findIndex(step => step.run?.includes('android build'));
    for (const command of ['npm run tauri -- --version', 'npm run typecheck', 'node --test tests/android-workflow.test.mjs tests/android-signing.test.mjs tests/baibai-import.test.mjs']) {
        const index = steps.findIndex(step => step.run?.includes(command));
        assert.ok(index >= 0 && index < buildIndex, `${command} 应在编译前执行`);
    }
    assert.ok(steps.some(step => step.run?.includes('prepare-android-signing.mjs')));
    assert.ok(steps.some(step => step.run?.includes('apksigner') && step.run.includes('verify')));
});

test('workflow 的所有内嵌 Bash 均可通过语法检查', () => {
    for (const step of steps.filter(step => step.run)) {
        const result = spawnSync('bash', ['-n'], { input: step.run, encoding: 'utf8', cwd: root });
        assert.ifError(result.error);
        assert.equal(result.status, 0, `${step.name}: ${result.stderr}`);
    }
});

test('debug、release、both 只执行对应的 Tauri 构建命令', async t => {
    const directory = await temporary(t);
    const log = join(directory, 'commands.log');
    const build = steps.find(step => step.run?.includes('android build')).run;
    for (const [type, debugFlags] of [['debug', [true]], ['release', [false]], ['both', [true, false]]]) {
        await writeFile(log, '', 'utf8');
        const result = spawnSync('bash', ['--noprofile', '--norc', '-e', '-o', 'pipefail', '-s'], {
            input: `npm() { printf '%s\\n' "$*" >> "$COMMAND_LOG"; }\n${build}`,
            encoding: 'utf8', cwd: root,
            env: { ...process.env, BUILD_TYPE: type, COMMAND_LOG: log.replaceAll('\\', '/') },
        });
        assert.ifError(result.error);
        assert.equal(result.status, 0, result.stderr);
        const commands = (await readFile(log, 'utf8')).trim().split('\n');
        assert.deepEqual(commands.map(command => command.includes('--debug')), debugFlags);
        for (const command of commands) {
            assert.match(command, /android build --ci --target aarch64 --apk/);
            assert.match(command, /"autoIncrementVersionCode":false/);
        }
    }
});
